// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// kit render (task 5.3), pure: the start path's refusals through
// run(argv, io), the worker's runRender with a stub render and ffprobe, and
// status's render lines. The project is the task 5.1 pure fixture
// (tests/fixtures/check/) on disk at <temp>/demo, with a passed check result
// whose hash is projectHash of that project. The stub render copies an MP4
// made here by ffmpeg (testsrc at 64×36, 30 fps, totalFrames frames,
// libx264 yuv420p, an AAC sine track); its variants are mpeg4, yuv444p, no
// audio, one frame short and audio 0.5 s short. Expected messages come from
// the task 5.3 fixture. render.mjs and status.mjs are imported inside the
// tests, so a missing module fails each test on its own.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCustomIndex } from "../bin/custom-index.mjs";
import { run } from "../bin/kit.mjs";
import { projectHash } from "../bin/project-hash.mjs";
import { validateScript } from "../bin/script-schema.mjs";
import { blockStems } from "../bin/voice-stem.mjs";
import { checkFiles, checkScript, checkTimeline } from "./fixtures/check/fixture.mjs";
import { REPORT, REQUEST_TEXT, TABLES, reportFiles, reportScript, tableFileBytes, writeFiles } from "./fixtures/report/fixture.mjs";
import { makeLibrary } from "./fixtures/music/library.mjs";

const TEMPLATE = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const rendering = () => import("../bin/render.mjs");

const NO_PASS = "no passing check; run node bin/kit.mjs check";
const CHANGED_SINCE = "the project changed since the last passing check; run node bin/kit.mjs check, then render";
const CHANGED_DURING = "the project changed while the render ran; run node bin/kit.mjs check, then render";
const LOCK_HELD = (pid) => `another kit command is starting a job (pid ${pid}); try again, or remove .kit/start.lock if none is`;
const STARTED = /^kit render: started \(pid (\d+)\); run node bin\/kit\.mjs status\n$/;
const TOKEN = "c3".repeat(16);
const PREVIOUS = Buffer.from("the previous complete render");

const SCRIPT = checkScript();
const TOTAL = checkTimeline(SCRIPT).totalFrames;
const STEMS = blockStems(SCRIPT).map((entry) => entry.stem);
const seconds = (frames) => (frames / 30).toFixed(6);

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// --- the stub videos ---------------------------------------------------------

const videos = mkdtempSync(join(tmpdir(), "render-job-videos-"));
const VARIANTS = {
  good: { frames: TOTAL, audio: TOTAL / 30, args: ["-c:v", "libx264", "-pix_fmt", "yuv420p"] },
  mpeg4: { frames: TOTAL, audio: TOTAL / 30, args: ["-c:v", "mpeg4", "-pix_fmt", "yuv420p"] },
  yuv444p: { frames: TOTAL, audio: TOTAL / 30, args: ["-c:v", "libx264", "-pix_fmt", "yuv444p"] },
  silent: { frames: TOTAL, audio: null, args: ["-c:v", "libx264", "-pix_fmt", "yuv420p"] },
  short: { frames: TOTAL - 1, audio: TOTAL / 30, args: ["-c:v", "libx264", "-pix_fmt", "yuv420p"] },
  quiet: { frames: TOTAL, audio: TOTAL / 30 - 0.5, args: ["-c:v", "libx264", "-pix_fmt", "yuv420p"] },
  // The report fixture's timeline totals 1964 frames (tests/fixtures/report/).
  report: { frames: 1964, audio: 1964 / 30, args: ["-c:v", "libx264", "-pix_fmt", "yuv420p"] },
};
const video = (name) => join(videos, `${name}.mp4`);

before(() => {
  for (const [name, { frames, audio, args }] of Object.entries(VARIANTS)) {
    const sine = audio === null ? [] : ["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${audio}`];
    const maps = audio === null ? ["-map", "0:v"] : ["-map", "0:v", "-map", "1:a", "-c:a", "aac"];
    // testsrc emits the frames whose time is below its duration: exactly
    // `frames` of them. Each input ends on its own, so neither stream is cut
    // to the other's length.
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error",
      "-f", "lavfi", "-i", `testsrc=size=64x36:rate=30:duration=${(frames - 0.5) / 30}`,
      ...sine,
      ...maps,
      ...args,
      "-y", video(name),
    ]);
  }
});

after(() => rmSync(videos, { recursive: true, force: true }));

// --- the project ---------------------------------------------------------------

// The pure fixture project at <temp>/<name>, with src/custom/index.ts
// written and a passed check result whose hash is projectHash's. With
// `worker`, it also holds bin/ and a node_modules that links only zod, so a
// real worker starts and then fails to load Remotion.
async function fixtureProject(t, { name = "demo", worker = false, music = "none", musicDir } = {}) {
  const base = mkdtempSync(join(tmpdir(), "render-job-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, name);
  const script = checkScript((raw) => (raw.music = music));
  for (const [path, bytes] of checkFiles(script, checkTimeline(script))) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
  if (worker) {
    execFileSync("cp", ["-R", join(TEMPLATE, "bin"), join(root, "bin")]);
    writeFileSync(join(root, "package.json"), readFileSync(join(TEMPLATE, "package.json")));
    // A project's node_modules is a link, as kit new makes it.
    mkdirSync(join(base, "modules"));
    symlinkSync(realpathSync(join(TEMPLATE, "node_modules", "zod")), join(base, "modules", "zod"));
    symlinkSync(join(base, "modules"), join(root, "node_modules"));
  }
  const files = join(base, "files");
  mkdirSync(files);
  const p = { base, root, files, videos: join(base, "videos"), target: join(files, `${name}.mp4`) };
  p.hash = await currentHash(root, musicDir);
  plantCheck(root, { outcome: "passed", reasons: [], count: 0, hash: p.hash, sheet: ".kit/check/contact.png", tiles: [] });
  return p;
}

async function currentHash(root, musicDir) {
  const scriptText = readFileSync(join(root, "script.json"), "utf8");
  const timelineText = readFileSync(join(root, "timeline.json"), "utf8");
  const { script } = validateScript(scriptText);
  await writeCustomIndex(root, script);
  const taken = await projectHash(root, { script, timeline: JSON.parse(timelineText), scriptText, timelineText, ...(musicDir ? { musicDir } : {}) });
  assert.ok(taken.hash, JSON.stringify(taken));
  return taken.hash;
}

// .kit/<name>/job.json and, when given, result.json, written by hand.
function plantJob(root, name, job, result) {
  const dir = join(root, ".kit", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "job.json"), JSON.stringify({ version: 1, name, ...job }));
  if (result) writeFileSync(join(dir, "result.json"), JSON.stringify({ version: 1, finishedAt: 0, ...result }));
  else rmSync(join(dir, "result.json"), { force: true });
}

function plantCheck(root, result, startedAt = 1000) {
  const token = "a7".repeat(16);
  plantJob(root, "check", { token, pid: null, startedAt }, result && { token, ...result });
}

// A live process whose arguments hold the token: a running job.
function liveJob(t, token) {
  const live = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", token], { stdio: "ignore" });
  t.after(() => live.kill("SIGKILL"));
  return live.pid;
}

async function kit(argv, p, root = p.root, extra = {}) {
  let out = "";
  let err = "";
  const code = await run(argv, {
    ...extra,
    root,
    videosRoot: p.videos,
    filesRoot: p.files,
    stdout: { write: (text) => (out += text) },
    stderr: { write: (text) => (err += text) },
  });
  return { code, out, err };
}

const refused = (message, code = 1) => ({ code, out: "", err: `kit render: ${message}\n` });
const checkResult = (root) => readFileSync(join(root, ".kit", "check", "result.json"), "utf8");

// A refusal changes nothing: no render directory, no lock, the same pass.
function unchanged(p, pass) {
  assert.equal(existsSync(join(p.root, ".kit", "render")), false, "a refusal created .kit/render");
  assert.equal(existsSync(join(p.root, ".kit", "start.lock")), false, "a refusal left the start lock");
  if (pass !== undefined) assert.equal(checkResult(p.root), pass);
}

// --- the start path's refusals ----------------------------------------------------

test("render refuses without a passing check: none, a failed one, and a 5.1 pass without hash", async (t) => {
  const p = await fixtureProject(t);
  rmSync(join(p.root, ".kit"), { recursive: true });
  assert.deepEqual(await kit(["render"], p), refused(NO_PASS));
  unchanged(p);
  plantCheck(p.root, { outcome: "failed", reasons: ["hook: one"], count: 1 });
  assert.deepEqual(await kit(["render"], p), refused(NO_PASS));
  unchanged(p);
  plantCheck(p.root, { outcome: "passed", reasons: [] });
  assert.deepEqual(await kit(["render"], p), refused(NO_PASS));
  unchanged(p);
});

test("render refuses a project changed since the pass: src/, a voice WAV, an invalid script, a missing custom file", async (t) => {
  const edits = [
    ["an edited src/ file", (root) => appendFileSync(join(root, "src", "custom", "Orbit.tsx"), "// edited\n")],
    ["an edited public/voice/<stems[0]>.wav", (root) => appendFileSync(join(root, "public", "voice", `${STEMS[0]}.wav`), "x")],
    ["a script.json that no longer validates", (root) => writeFileSync(join(root, "script.json"), JSON.stringify({ version: 1 }))],
    ["a missing custom file", (root) => rmSync(join(root, "src", "custom", "Orbit.tsx"))],
    ["a timeline.json that is not JSON", (root) => writeFileSync(join(root, "timeline.json"), "{")],
    ["a missing timeline.json", (root) => rmSync(join(root, "timeline.json"))],
  ];
  for (const [name, edit] of edits) {
    const p = await fixtureProject(t);
    const pass = checkResult(p.root);
    edit(p.root);
    assert.deepEqual(await kit(["render"], p), refused(CHANGED_SINCE), name);
    unchanged(p, pass);
  }
});

test("render refuses while a check or a render runs", async (t) => {
  const p = await fixtureProject(t);
  const pass = checkResult(p.root);
  const renderToken = "d4".repeat(16);
  const renderPid = liveJob(t, renderToken);
  plantJob(p.root, "render", { token: renderToken, pid: renderPid, startedAt: Date.now() });
  const job = readFileSync(join(p.root, ".kit", "render", "job.json"), "utf8");
  assert.deepEqual(await kit(["render"], p), refused(`a render is already running (pid ${renderPid}); run node bin/kit.mjs status`));
  assert.equal(readFileSync(join(p.root, ".kit", "render", "job.json"), "utf8"), job);
  assert.equal(checkResult(p.root), pass);

  const q = await fixtureProject(t);
  const checkToken = "e5".repeat(16);
  const checkPid = liveJob(t, checkToken);
  plantJob(q.root, "check", { token: checkToken, pid: checkPid, startedAt: Date.now() });
  assert.deepEqual(await kit(["render"], q), refused(`a check is already running (pid ${checkPid}); run node bin/kit.mjs status`));
  unchanged(q);
});

test("render refuses a project whose name is outside PROJECT_NAME", async (t) => {
  const p = await fixtureProject(t, { name: "My_Video" });
  const pass = checkResult(p.root);
  assert.deepEqual(await kit(["render"], p), refused(`${p.root}: not a kit project; run kit new`));
  unchanged(p, pass);
});

test("render refuses a symlinked .kit and a symlinked .kit/render", async (t) => {
  const p = await fixtureProject(t);
  renameSync(join(p.root, ".kit"), join(p.base, "kit-real"));
  symlinkSync(join(p.base, "kit-real"), join(p.root, ".kit"));
  assert.deepEqual(await kit(["render"], p), refused(".kit: is a symlink"));
  assert.deepEqual(readdirSync(join(p.base, "kit-real")), ["check"]);

  const q = await fixtureProject(t);
  mkdirSync(join(q.base, "render-real"));
  symlinkSync(join(q.base, "render-real"), join(q.root, ".kit", "render"));
  assert.deepEqual(await kit(["render"], q), refused(".kit/render: is a symlink"));
  assert.equal(readlinkSync(join(q.root, ".kit", "render")), join(q.base, "render-real"));
  assert.deepEqual(readdirSync(join(q.base, "render-real")), []);
});

test("render refuses while the start lock is held by a live pid", async (t) => {
  const p = await fixtureProject(t);
  const pass = checkResult(p.root);
  const lock = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
  writeFileSync(join(p.root, ".kit", "start.lock"), lock);
  assert.deepEqual(await kit(["render"], p), refused(LOCK_HELD(process.pid)));
  assert.equal(readFileSync(join(p.root, ".kit", "start.lock"), "utf8"), lock);
  assert.equal(existsSync(join(p.root, ".kit", "render")), false);
  assert.equal(checkResult(p.root), pass);
});

test("render at the template root and with an extra argument are usage errors, exit 2", async (t) => {
  const p = await fixtureProject(t);
  const template = join(p.base, "remotion-template");
  mkdirSync(join(template, "node_modules"), { recursive: true });
  assert.deepEqual(
    await kit(["render"], p, template),
    refused(`run it inside a project: cd ${p.videos}/<name> && node bin/kit.mjs render`, 2),
  );
  assert.equal(existsSync(join(template, ".kit")), false);
  assert.deepEqual(await kit(["render", "x"], p), refused("usage: node bin/kit.mjs render", 2));
  unchanged(p);
});

test("render takes over a dead pid's lock, returns at once, and a worker that cannot load Remotion ends failed", async (t) => {
  const p = await fixtureProject(t, { worker: true });
  const pass = checkResult(p.root);
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  writeFileSync(join(p.root, ".kit", "start.lock"), JSON.stringify({ pid: Number(gone.stdout), startedAt: Date.now() }));
  const started = Date.now();
  const result = await kit(["render"], p);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "");
  const pid = Number(STARTED.exec(result.err)?.[1]);
  assert.ok(pid > 0, result.err);
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ESRCH: the worker has already exited.
    }
  });
  assert.equal(existsSync(join(p.root, ".kit", "start.lock")), false, "the start left its lock");
  let status;
  for (const begun = Date.now(); Date.now() - begun < 30000; await pause(50)) {
    status = await kit(["status"], p);
    if (status.code !== 3) break;
  }
  assert.equal(status.code, 1, status.out);
  assert.match(status.out, /^kit status: render failed with exit 1 \(1 reasons\)\n {2}render: Cannot find (package|module) '[^']+'/);
  assert.equal(status.out.split("\n").filter(Boolean).length, 2);
  const log = readFileSync(join(p.root, ".kit", "render", "log"), "utf8");
  assert.equal(log, "render: start\nrender: done failed\n");
  // A relaunch reuses the pass: render never touches .kit/check/.
  assert.equal(checkResult(p.root), pass);
});

// --- task 5.5: the start path's partial sweep -------------------------------------

const PARTIAL = (name, hex) => `.${name}.mp4.${hex.repeat(16)}.partial`;

// kit render on p with ctx.filesRoot at filesRoot; the started worker
// (which has no bin/ to run in a non-worker project) is killed at the end.
async function started(t, p, filesRoot = p.files) {
  const result = await kit(["render"], { ...p, files: filesRoot });
  const pid = Number(STARTED.exec(result.err)?.[1]);
  assert.ok(result.code === 0 && pid > 0, JSON.stringify(result));
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ESRCH: the worker has already exited.
    }
  });
}

test("a passing render start removes a stopped render's partial copy", async (t) => {
  const p = await fixtureProject(t);
  const partial = join(p.files, PARTIAL("demo", "9f"));
  writeFileSync(partial, "half a video");
  await started(t, p);
  assert.equal(existsSync(partial), false, "the start left the partial");
});

test("the start's sweep leaves a symlink, a directory, another project's partial and the target", async (t) => {
  const p = await fixtureProject(t);
  const kept = join(p.base, "kept");
  writeFileSync(kept, "not a partial");
  symlinkSync(kept, join(p.files, PARTIAL("demo", "1a")));
  mkdirSync(join(p.files, PARTIAL("demo", "2b")));
  writeFileSync(join(p.files, PARTIAL("other", "3c")), "another project's partial");
  writeFileSync(p.target, PREVIOUS);
  await started(t, p);
  assert.equal(readlinkSync(join(p.files, PARTIAL("demo", "1a"))), kept);
  assert.ok(lstatSync(join(p.files, PARTIAL("demo", "2b"))).isDirectory());
  assert.equal(readFileSync(join(p.files, PARTIAL("other", "3c")), "utf8"), "another project's partial");
  assert.deepEqual(readFileSync(p.target), PREVIOUS);
  assert.equal(readFileSync(kept, "utf8"), "not a partial");
});

test("a render start refused for no passing check leaves the partial", async (t) => {
  const p = await fixtureProject(t);
  plantCheck(p.root, { outcome: "failed", reasons: ["hook: one"], count: 1 });
  const partial = join(p.files, PARTIAL("demo", "9f"));
  writeFileSync(partial, "half a video");
  assert.deepEqual(await kit(["render"], p), refused(NO_PASS));
  assert.equal(readFileSync(partial, "utf8"), "half a video");
});

test("a render start whose files directory does not exist starts as before", async (t) => {
  const p = await fixtureProject(t);
  await started(t, p, join(p.base, "no-files"));
  assert.equal(existsSync(join(p.base, "no-files")), false);
  assert.equal(existsSync(join(p.root, ".kit", "start.lock")), false, "the start left its lock");
});

// --- runRender with the stub render ---------------------------------------------

// The worker's inputs over a fixture project; .kit/render/ exists as
// startJob leaves it. stub: the variant the stub render copies.
async function worker(t, { stub = "good", edit = null, music = "none", ...options } = {}) {
  const p = await fixtureProject(t, { music, musicDir: options.musicDir });
  mkdirSync(join(p.root, ".kit", "render", "tmp"), { recursive: true });
  const lines = [];
  const calls = [];
  const render = async (args) => {
    calls.push({ ...args, stemAtCall: existsSync(join(p.root, "public", "music.wav")) });
    copyFileSync(video(stub), args.output);
    if (edit !== null) edit(p.root);
  };
  const { runRender } = await rendering();
  const go = () => runRender(p.root, { token: TOKEN, filesRoot: p.files, render, log: (line) => lines.push(line), ...options });
  return { p, lines, calls, go, source: join(p.root, ".kit", "render", `${TOKEN}.mp4`) };
}

const resultOf = (root) => readJson(join(root, ".kit", "render", "result.json"));
const partials = (files) => readdirSync(files).filter((name) => name.endsWith(".partial"));

function expectFailed(w, reasons) {
  const result = resultOf(w.p.root);
  assert.deepEqual({ ...result, finishedAt: 0 }, { version: 1, token: TOKEN, outcome: "failed", reasons, finishedAt: 0, count: reasons.length, exitCode: 1 });
}

test("success: the target holds the render, no partial, the source is gone, and the result is succeeded", async (t) => {
  const w = await worker(t);
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), 0);
  assert.deepEqual(readFileSync(w.p.target), readFileSync(video("good")));
  assert.deepEqual(partials(w.p.files), []);
  assert.equal(existsSync(w.source), false);
  const result = resultOf(w.p.root);
  assert.deepEqual(
    { ...result, finishedAt: 0 },
    { version: 1, token: TOKEN, outcome: "succeeded", reasons: [], finishedAt: 0, count: 0, exitCode: 0, target: w.p.target, frames: TOTAL },
  );
  assert.deepEqual(w.lines, ["render: start", "render: verify", "render: publish", "render: done succeeded"]);
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0].root, w.p.root);
  assert.equal(w.calls[0].output, w.source);
});

test("the stub's input props are JSON.parse of the hashed texts, not validateScript's output", async (t) => {
  const w = await worker(t);
  // A raw script.json without the end card's narration and the voice, which
  // validateScript fills in; checked again, so the pass covers this text.
  const raw = JSON.parse(readFileSync(join(w.p.root, "script.json"), "utf8"));
  delete raw.endCard.narration;
  delete raw.voice;
  const text = JSON.stringify(raw);
  writeFileSync(join(w.p.root, "script.json"), text);
  plantCheck(w.p.root, { outcome: "passed", reasons: [], count: 0, hash: await currentHash(w.p.root), sheet: ".kit/check/contact.png", tiles: [] });
  assert.equal(await w.go(), 0);
  const { script, timeline } = w.calls[0];
  assert.deepEqual(script, JSON.parse(text));
  assert.notDeepEqual(script, validateScript(text).script);
  assert.deepEqual(timeline, JSON.parse(readFileSync(join(w.p.root, "timeline.json"), "utf8")));
});

test("the partial is .<name>.mp4.<token>.partial in the files directory, written with the copy", async (t) => {
  const seen = [];
  const w = await worker(t, {
    copy: async (from, to) => {
      seen.push(to);
      copyFileSync(from, to);
    },
  });
  assert.equal(await w.go(), 0);
  assert.deepEqual(seen, [join(w.p.files, `.demo.mp4.${TOKEN}.partial`)]);
  assert.ok(seen[0].endsWith(".partial"));
});

test("each verify variant gives its reason and leaves the previous target byte-identical", async (t) => {
  const needs = seconds(TOTAL);
  const cases = [
    ["mpeg4", ["verify: video codec is mpeg4, expected h264"]],
    ["yuv444p", ["verify: pixel format is yuv444p, expected yuv420p"]],
    ["silent", ["verify: no AAC audio stream"]],
    [
      "short",
      [`verify: ${TOTAL - 1} video frames, the timeline has ${TOTAL}`, `verify: the video stream lasts ${seconds(TOTAL - 1)} s, the timeline needs ${needs} s`],
    ],
  ];
  for (const [stub, reasons] of cases) {
    const w = await worker(t, { stub });
    writeFileSync(w.p.target, PREVIOUS);
    assert.equal(await w.go(), 1, stub);
    expectFailed(w, reasons);
    assert.deepEqual(readFileSync(w.p.target), PREVIOUS, stub);
    assert.deepEqual(partials(w.p.files), [], stub);
    assert.deepEqual(w.lines, ["render: start", "render: verify", "render: done failed"], stub);
  }
});

test("audio 0.5 s short gives the audio reason", async (t) => {
  const w = await worker(t, { stub: "quiet" });
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), 1);
  const { reasons } = resultOf(w.p.root);
  assert.equal(reasons.length, 1, JSON.stringify(reasons));
  const match = /^verify: the audio lasts (\d+\.\d+) s, the timeline needs (\d+\.\d+) s$/.exec(reasons[0]);
  assert.ok(match, reasons[0]);
  assert.equal(match[2], seconds(TOTAL));
  assert.ok(Number(match[1]) < TOTAL / 30 - 1 / 30, match[1]);
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);
});

test("a stub that edits a src/ file, or deletes script.json, gives the changed-during reason with the target unchanged", async (t) => {
  const edits = [
    ["src/ edited", (root) => appendFileSync(join(root, "src", "custom", "Orbit.tsx"), "// edited while rendering\n")],
    ["script.json deleted", (root) => rmSync(join(root, "script.json"))],
  ];
  for (const [name, edit] of edits) {
    const w = await worker(t, { edit });
    writeFileSync(w.p.target, PREVIOUS);
    assert.equal(await w.go(), 1, name);
    expectFailed(w, [CHANGED_DURING]);
    assert.deepEqual(readFileSync(w.p.target), PREVIOUS, name);
    assert.deepEqual(partials(w.p.files), [], name);
  }
});

test("the worker re-reads the pass and the project: no pass, or a changed project, is its reason", async (t) => {
  const w = await worker(t);
  rmSync(join(w.p.root, ".kit", "check"), { recursive: true });
  assert.equal(await w.go(), 1);
  expectFailed(w, [NO_PASS]);
  assert.equal(w.calls.length, 0);
  const v = await worker(t);
  appendFileSync(join(v.p.root, "public", "voice", `${STEMS[0]}.wav`), "x");
  assert.equal(await v.go(), 1);
  expectFailed(v, [CHANGED_SINCE]);
  assert.equal(v.calls.length, 0);
});

test("a render that throws is render: <message>", async (t) => {
  const w = await worker(t, {
    render: async () => {
      throw new Error("the browser closed");
    },
  });
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), 1);
  expectFailed(w, ["render: the browser closed"]);
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);
});

test("a stale .<name>.mp4.<32 hex>.partial is removed; .<name>.mp4.notes.partial is not", async (t) => {
  const w = await worker(t);
  const stale = join(w.p.files, `.demo.mp4.${"0f".repeat(16)}.partial`);
  const notes = join(w.p.files, ".demo.mp4.notes.partial");
  const other = join(w.p.files, `.other.mp4.${"0f".repeat(16)}.partial`);
  for (const path of [stale, notes, other]) writeFileSync(path, "left over");
  assert.equal(await w.go(), 0);
  assert.equal(existsSync(stale), false);
  assert.equal(readFileSync(notes, "utf8"), "left over");
  assert.equal(readFileSync(other, "utf8"), "left over");
});

test("a symlink or a directory at the target gives its reason and is left as it was", async (t) => {
  const w = await worker(t);
  writeFileSync(join(w.p.files, "elsewhere.mp4"), PREVIOUS);
  symlinkSync(join(w.p.files, "elsewhere.mp4"), w.p.target);
  assert.equal(await w.go(), 1);
  expectFailed(w, [`publish: ${w.p.target} is a symlink; not replaced`]);
  assert.equal(readlinkSync(w.p.target), join(w.p.files, "elsewhere.mp4"));
  assert.deepEqual(readFileSync(join(w.p.files, "elsewhere.mp4")), PREVIOUS);
  assert.deepEqual(partials(w.p.files), []);

  const v = await worker(t);
  mkdirSync(v.p.target);
  writeFileSync(join(v.p.target, "inside"), "kept");
  assert.equal(await v.go(), 1);
  expectFailed(v, [`publish: ${v.p.target} is not a regular file; not replaced`]);
  assert.equal(readFileSync(join(v.p.target, "inside"), "utf8"), "kept");
  assert.deepEqual(partials(v.p.files), []);
});

test("a copy that writes half and throws is publish: <message>, with the target byte-identical and no partial", async (t) => {
  const w = await worker(t, {
    copy: async (from, to) => {
      const bytes = readFileSync(from);
      writeFileSync(to, bytes.subarray(0, bytes.length >> 1));
      throw new Error("ENOSPC: no space left on device, write");
    },
  });
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), 1);
  expectFailed(w, ["publish: ENOSPC: no space left on device, write"]);
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);
  assert.deepEqual(partials(w.p.files), []);
});

test("a stop that arrives during the copy publishes nothing and writes no result", async (t) => {
  let stop = false;
  let asked = 0;
  const w = await worker(t, {
    stopRequested: () => {
      asked++;
      return stop;
    },
    copy: async (from, to) => {
      copyFileSync(from, to);
      stop = true;
    },
  });
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), null);
  assert.equal(asked, 2, "asked before publishing and again before the rename");
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);
  assert.deepEqual(partials(w.p.files), []);
  assert.equal(existsSync(join(w.p.root, ".kit", "render", "result.json")), false);
});

test("a stop before publishing returns without copying or writing a result", async (t) => {
  let copied = false;
  const w = await worker(t, {
    stopRequested: () => true,
    copy: async () => {
      copied = true;
    },
  });
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), null);
  assert.equal(copied, false);
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);
  assert.equal(existsSync(join(w.p.root, ".kit", "render", "result.json")), false);
});

test("a source removal that throws after the rename still ends succeeded, with the log line", async (t) => {
  const w = await worker(t, {
    copy: async (from, to) => {
      copyFileSync(from, to);
      // The source becomes a non-empty directory, which unlink refuses.
      rmSync(from);
      mkdirSync(join(from, "kept"), { recursive: true });
    },
  });
  assert.equal(await w.go(), 0);
  assert.deepEqual(readFileSync(w.p.target), readFileSync(video("good")));
  assert.equal(resultOf(w.p.root).outcome, "succeeded");
  const removal = w.lines.find((line) => line.startsWith("render: could not remove "));
  assert.ok(removal?.startsWith(`render: could not remove ${w.source}: `), w.lines.join("\n"));
  assert.ok(lstatSync(w.source).isDirectory());
});

// --- status's render lines ---------------------------------------------------------

const renderToken = "b8".repeat(16);

test("status reports a render: running, succeeded, failed with its exit, died", async (t) => {
  const p = await fixtureProject(t);
  const live = liveJob(t, renderToken);
  plantJob(p.root, "render", { token: renderToken, pid: live, startedAt: Date.now() - 5500 });
  assert.deepEqual(await kit(["status"], p), { code: 3, out: `kit status: render running (pid ${live}, 5 s)\n`, err: "" });

  const target = "/mnt/user-data/files/demo.mp4";
  const done = { token: renderToken, reasons: [], count: 0 };
  plantJob(p.root, "render", { token: renderToken, pid: 4242, startedAt: 5000 }, { ...done, outcome: "succeeded", exitCode: 0, target, frames: TOTAL });
  assert.deepEqual(await kit(["status"], p), { code: 0, out: `kit status: render succeeded: ${target}\n`, err: "" });

  const shown = [...Array.from({ length: 40 }, (_, i) => `verify: reason ${i + 1}`), "… and 3 more"];
  plantJob(p.root, "render", { token: renderToken, pid: 4242, startedAt: 5000 }, { token: renderToken, outcome: "failed", reasons: shown, count: 43, exitCode: 1 });
  assert.deepEqual(await kit(["status"], p), {
    code: 1,
    out: `kit status: render failed with exit 1 (43 reasons)\n${shown.map((reason) => `  ${reason}\n`).join("")}`,
    err: "",
  });

  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  plantJob(p.root, "render", { token: renderToken, pid: Number(gone.stdout), startedAt: 5000 });
  assert.deepEqual(await kit(["status"], p), {
    code: 1,
    out: `kit status: render died without an exit (pid ${gone.stdout}); see .kit/render/log\n`,
    err: "",
  });
});

test("status reports the job started last: a render after a check, then a check after a render", async (t) => {
  const p = await fixtureProject(t);
  plantCheck(p.root, { outcome: "failed", reasons: ["hook: one"], count: 1 }, 1000);
  plantJob(p.root, "render", { token: renderToken, pid: 4242, startedAt: 2000 }, { token: renderToken, outcome: "succeeded", reasons: [], count: 0, exitCode: 0, target: "/t/demo.mp4", frames: 1 });
  assert.deepEqual(await kit(["status"], p), { code: 0, out: "kit status: render succeeded: /t/demo.mp4\n", err: "" });
  plantCheck(p.root, { outcome: "failed", reasons: ["hook: one"], count: 1 }, 3000);
  assert.deepEqual(await kit(["status"], p), { code: 1, out: "kit status: check failed (1 reasons)\n  hook: one\n", err: "" });
});

test("status with only a render reports it; with neither job, the none line", async (t) => {
  const p = await fixtureProject(t);
  rmSync(join(p.root, ".kit"), { recursive: true });
  assert.deepEqual(await kit(["status"], p), { code: 4, out: "kit status: no check has run; run node bin/kit.mjs check\n", err: "" });
  plantJob(p.root, "render", { token: renderToken, pid: 4242, startedAt: 2000 }, { token: renderToken, outcome: "failed", reasons: ["render: x"], count: 1, exitCode: 1 });
  assert.deepEqual(await kit(["status"], p), { code: 1, out: "kit status: render failed with exit 1 (1 reasons)\n  render: x\n", err: "" });
});

test("the usage list holds render", async (t) => {
  const p = await fixtureProject(t);
  const none = await kit([], p);
  assert.equal(none.code, 2);
  assert.ok(none.err.split("\n").includes("kit: usage: node bin/kit.mjs render"), none.err);
});

// --- task 6.5: the music step --------------------------------------------------------

const MUSIC_WAV = (root) => join(root, "public", "music.wav");
let generated = null;

// The fixture library, generated once, copied per test so a test may edit it.
function musicLibrary(t) {
  if (generated === null) {
    generated = mkdtempSync(join(tmpdir(), "render-job-music-"));
    makeLibrary(generated);
  }
  const copy = mkdtempSync(join(tmpdir(), "render-job-library-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const name of readdirSync(generated)) copyFileSync(join(generated, name), join(copy, name));
  return copy;
}

after(() => {
  if (generated !== null) rmSync(generated, { recursive: true, force: true });
});

test("a music project writes public/music.wav before the stub runs, and the stub's arguments carry music: true", async (t) => {
  const musicDir = musicLibrary(t);
  const w = await worker(t, { music: "fixture-loop", musicDir });
  assert.equal(await w.go(), 0);
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0].stemAtCall, true);
  assert.equal(w.calls[0].music, true);
  assert.deepEqual(Object.keys(w.calls[0]).filter((key) => key !== "stemAtCall").sort(), ["log", "music", "output", "root", "script", "timeline"]);
  const stem = readFileSync(MUSIC_WAV(w.p.root));
  assert.equal(stem.readUInt32LE(40), TOTAL * 1600 * 4);
  assert.deepEqual(w.lines, ["render: start", "render: music", "render: verify", "render: publish", "render: done succeeded"]);
  assert.deepEqual(readdirSync(join(w.p.root, "public")).filter((name) => name.endsWith(".partial")), []);
});

test("a none project's stub arguments have exactly root, script, timeline, output and log; music.wav is neither written nor removed", async (t) => {
  const w = await worker(t);
  assert.equal(await w.go(), 0);
  assert.deepEqual(Object.keys(w.calls[0]).filter((key) => key !== "stemAtCall").sort(), ["log", "output", "root", "script", "timeline"]);
  assert.equal(existsSync(MUSIC_WAV(w.p.root)), false);
  const v = await worker(t);
  writeFileSync(MUSIC_WAV(v.p.root), "a stem left from an earlier render");
  assert.equal(await v.go(), 0);
  assert.equal(readFileSync(MUSIC_WAV(v.p.root), "utf8"), "a stem left from an earlier render");
  assert.deepEqual(v.lines, ["render: start", "render: verify", "render: publish", "render: done succeeded"]);
});

test("a symlink or a directory at public/music.wav gives its reason and is left as it was", async (t) => {
  const musicDir = musicLibrary(t);
  const w = await worker(t, { music: "fixture-loop", musicDir });
  writeFileSync(join(w.p.base, "elsewhere.wav"), "kept");
  symlinkSync(join(w.p.base, "elsewhere.wav"), MUSIC_WAV(w.p.root));
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), 1);
  expectFailed(w, ["music: public/music.wav is a symlink; not replaced"]);
  assert.equal(readlinkSync(MUSIC_WAV(w.p.root)), join(w.p.base, "elsewhere.wav"));
  assert.equal(readFileSync(join(w.p.base, "elsewhere.wav"), "utf8"), "kept");
  assert.equal(w.calls.length, 0);
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);

  const v = await worker(t, { music: "fixture-loop", musicDir });
  mkdirSync(MUSIC_WAV(v.p.root));
  assert.equal(await v.go(), 1);
  expectFailed(v, ["music: public/music.wav is not a regular file; not replaced"]);
  assert.ok(lstatSync(MUSIC_WAV(v.p.root)).isDirectory());
  assert.equal(v.calls.length, 0);
});

test("an unknown id at render time gives its reason, the stub never runs, and the target is unchanged", async (t) => {
  // The pass's hash is taken against this musicDir, where the id is absent
  // and its pair null, so step 2 passes and the music step refuses.
  const musicDir = musicLibrary(t);
  const w = await worker(t, { music: "fixture-gone", musicDir });
  writeFileSync(w.p.target, PREVIOUS);
  assert.equal(await w.go(), 1);
  expectFailed(w, ['music: unknown track "fixture-gone"; choose "none" or one of: fixture-loop, fixture-short, fixture-long']);
  assert.equal(w.calls.length, 0);
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);
  assert.equal(existsSync(MUSIC_WAV(w.p.root)), false);
  assert.deepEqual(w.lines, ["render: start", "render: music", "render: done failed"]);
});

test("a library file changed by one byte after the check refuses at step 2, and the stub never runs", async (t) => {
  const musicDir = musicLibrary(t);
  const w = await worker(t, { music: "fixture-loop", musicDir });
  const file = join(musicDir, "fixture-loop.wav");
  const bytes = readFileSync(file);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(file, bytes);
  assert.equal(await w.go(), 1);
  expectFailed(w, [CHANGED_SINCE]);
  assert.equal(w.calls.length, 0);
  assert.equal(existsSync(MUSIC_WAV(w.p.root)), false);
});

test("the music step removes stale .music.wav.<12 hex>.partial files, never .music.wav.notes.partial or a matching symlink", async (t) => {
  const musicDir = musicLibrary(t);
  let listing = null;
  const w = await worker(t, { music: "fixture-loop", musicDir, edit: (root) => (listing = readdirSync(join(root, "public"))) });
  const pub = join(w.p.root, "public");
  const stale = [`.music.wav.${"0123456789ab"}.partial`, `.music.wav.${"f".repeat(12)}.partial`];
  for (const name of stale) writeFileSync(join(pub, name), "a stem left by a stopped render");
  writeFileSync(join(pub, ".music.wav.notes.partial"), "notes");
  writeFileSync(join(w.p.base, "linked.bin"), "kept");
  const link = `.music.wav.${"a".repeat(12)}.partial`;
  symlinkSync(join(w.p.base, "linked.bin"), join(pub, link));
  assert.equal(await w.go(), 0);
  assert.equal(w.calls.length, 1);
  const leftovers = (names) => names.filter((name) => name.startsWith(".music.wav.")).sort();
  assert.deepEqual(leftovers(listing), [".music.wav.notes.partial", link].sort());
  assert.deepEqual(leftovers(readdirSync(pub)), [".music.wav.notes.partial", link].sort());
  assert.equal(readFileSync(join(pub, ".music.wav.notes.partial"), "utf8"), "notes");
  assert.equal(readlinkSync(join(pub, link)), join(w.p.base, "linked.bin"));
  assert.equal(readFileSync(join(w.p.base, "linked.bin"), "utf8"), "kept");
});

test("a stem that ffmpeg cannot build is music: <message>", async (t) => {
  const musicDir = mkdtempSync(join(tmpdir(), "render-job-broken-"));
  t.after(() => rmSync(musicDir, { recursive: true, force: true }));
  writeFileSync(join(musicDir, "manifest.json"), JSON.stringify({ version: 1, tracks: [{ id: "fixture-broken", loop: true, file: "broken.wav", duration_seconds: 1 }] }));
  writeFileSync(join(musicDir, "broken.wav"), "not audio at all");
  const w = await worker(t, { music: "fixture-broken", musicDir });
  assert.equal(await w.go(), 1);
  const { reasons } = resultOf(w.p.root);
  assert.equal(reasons.length, 1, JSON.stringify(reasons));
  assert.match(reasons[0], /^music: ffmpeg exited with \d+: \S/);
  assert.equal(w.calls.length, 0);
  assert.equal(existsSync(MUSIC_WAV(w.p.root)), false);
});

// --- task 3.3: a report render (issue #964) -----------------------------------------------

const CANDIDATE_IO = { reportKinds: REPORT.reportKinds };
const NOT_JSON = "data/monthly.json: is not valid JSON; run node bin/kit.mjs data on its source again";

// The report fixture project at <temp>/demo, with a passed check whose hash
// is projectHash's over the tables on disk, and the worker's inputs; the
// stub render copies the 1964-frame video. go(options) runs the worker
// with the candidate kind set unless options replace it. request is
// request.txt's text; the pass is planted whatever it holds.
async function reportWorker(t, raw = reportScript(), request = REQUEST_TEXT) {
  const { readTables } = await import("../bin/kit-io.mjs");
  const base = mkdtempSync(join(tmpdir(), "render-job-report-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "demo");
  writeFiles(root, reportFiles(raw, TABLES, request));
  const files = join(base, "files");
  mkdirSync(files);
  mkdirSync(join(root, ".kit", "render", "tmp"), { recursive: true });
  const p = { base, root, files, videos: join(base, "videos"), target: join(files, "demo.mp4") };
  const scriptText = readFileSync(join(root, "script.json"), "utf8");
  const timelineText = readFileSync(join(root, "timeline.json"), "utf8");
  const validated = validateScript(scriptText, (await readTables(root)).tables, REPORT);
  await writeCustomIndex(root, validated.playback);
  const taken = await projectHash(root, { script: validated.playback, timeline: JSON.parse(timelineText), scriptText, timelineText });
  assert.ok(taken.hash, JSON.stringify(taken));
  plantCheck(root, { outcome: "passed", reasons: [], count: 0, hash: taken.hash, sheet: ".kit/check/contact.png", tiles: [] });
  const calls = [];
  const lines = [];
  const render = async (args) => {
    calls.push(args);
    copyFileSync(video("report"), args.output);
  };
  const { runRender } = await rendering();
  const go = (options = CANDIDATE_IO) => runRender(root, { token: TOKEN, filesRoot: files, render, log: (line) => lines.push(line), ...options });
  return { p, calls, lines, go, readTables, scriptText, timelineText };
}

const editCell = (table, row, column, text) => {
  const edited = structuredClone(table);
  edited.rows[row].cells[column] = { value: Number(text), text, unit: "" };
  return tableFileBytes(edited);
};

test("a checked report renders, and the stub's arguments carry the parsed texts and the tables", async (t) => {
  const w = await reportWorker(t);
  assert.equal(await w.go(), 0, JSON.stringify(resultOf(w.p.root)));
  assert.equal(w.calls.length, 1);
  assert.deepEqual(Object.keys(w.calls[0]).sort(), ["log", "output", "root", "script", "tables", "timeline"]);
  assert.deepEqual(w.calls[0].script, JSON.parse(w.scriptText));
  assert.deepEqual(w.calls[0].timeline, JSON.parse(w.timelineText));
  assert.deepEqual(w.calls[0].tables, (await w.readTables(w.p.root)).tables);
  assert.equal(resultOf(w.p.root).frames, 1964);
});

test("a referenced table replaced after the pass refuses the render, the trend-only table included", async (t) => {
  for (const [file, bytes] of [
    ["q3-销售.json", editCell(TABLES["q3-销售"], 0, 0, "631")],
    ["monthly.json", editCell(TABLES.monthly, 0, 0, "401")],
  ]) {
    const w = await reportWorker(t);
    writeFileSync(join(w.p.root, "data", file), bytes);
    // Still a valid table: readTables accepts it.
    await w.readTables(w.p.root);
    assert.deepEqual(await kit(["render"], w.p, w.p.root, CANDIDATE_IO), refused(CHANGED_SINCE), file);
    assert.equal(await w.go(), 1, file);
    expectFailed(w, [CHANGED_SINCE]);
    assert.equal(w.calls.length, 0);
  }
});

test("an unreferenced table replaced after the pass leaves the render's success", async (t) => {
  const w = await reportWorker(t);
  writeFileSync(join(w.p.root, "data", "other.json"), editCell(TABLES.other, 0, 0, "2"));
  assert.equal(await w.go(), 0, JSON.stringify(resultOf(w.p.root)));
  assert.equal(w.calls.length, 1);
});

test("a deleted referenced table no longer validates and refuses the render at the start and in the worker", async (t) => {
  const w = await reportWorker(t);
  rmSync(join(w.p.root, "data", "monthly.json"));
  const { tables } = await w.readTables(w.p.root);
  assert.deepEqual(
    validateScript(w.scriptText, tables, REPORT).errors.map((error) => error.message),
    ["chapter 1 业绩, scene 2 (trend): content.series.table table monthly is not imported (imported: other, q3-销售)"],
  );
  assert.deepEqual(await kit(["render"], w.p, w.p.root, CANDIDATE_IO), refused(CHANGED_SINCE));
  assert.equal(await w.go(), 1);
  expectFailed(w, [CHANGED_SINCE]);
});

test("a table that is not JSON is the render's refusal at the start and the worker's reason", async (t) => {
  const w = await reportWorker(t);
  writeFileSync(join(w.p.root, "data", "monthly.json"), "{");
  assert.deepEqual(await kit(["render"], w.p, w.p.root, CANDIDATE_IO), refused(NOT_JSON));
  assert.equal(await w.go(), 1);
  expectFailed(w, [NOT_JSON]);
});

// --- issue #1022: request.txt -----------------------------------------------------------

const REQUEST = "request.txt";

test("a request.txt edited after the pass refuses the render at the start and in the worker, every quote still in it", async (t) => {
  const w = await reportWorker(t);
  appendFileSync(join(w.p.root, REQUEST), "华东区表现最好。\n");
  assert.deepEqual(await kit(["render"], w.p, w.p.root, CANDIDATE_IO), refused(CHANGED_SINCE));
  assert.equal(await w.go(), 1);
  expectFailed(w, [CHANGED_SINCE]);
  assert.equal(w.calls.length, 0);
});

test("a report whose request.txt lacks a quote does not validate, so the render refuses even though the hash matches", async (t) => {
  const w = await reportWorker(t, reportScript(), REQUEST_TEXT.replace("去年同期1068万元", "去年同期略低"));
  const { readRequest } = await import("../bin/kit-io.mjs");
  const { tables } = await w.readTables(w.p.root);
  const { text: request } = await readRequest(w.p.root);
  assert.deepEqual(
    validateScript(w.scriptText, tables, { ...REPORT, request }).errors.map((error) => error.message),
    ["script: data item sales_ly: quote does not occur in request.txt"],
  );
  assert.deepEqual(await kit(["render"], w.p, w.p.root, CANDIDATE_IO), refused(CHANGED_SINCE));
  assert.equal(await w.go(), 1);
  expectFailed(w, [CHANGED_SINCE]);
  assert.equal(w.calls.length, 0);
});

test("a request.txt removed after the pass refuses the render; one turned into a symlink is the refusal", async (t) => {
  const removed = await reportWorker(t);
  rmSync(join(removed.p.root, REQUEST));
  assert.deepEqual(await kit(["render"], removed.p, removed.p.root, CANDIDATE_IO), refused(CHANGED_SINCE));
  assert.equal(await removed.go(), 1);
  expectFailed(removed, [CHANGED_SINCE]);
  const linked = await reportWorker(t);
  renameSync(join(linked.p.root, REQUEST), join(linked.p.root, "saved.txt"));
  symlinkSync(join(linked.p.root, "saved.txt"), join(linked.p.root, REQUEST));
  assert.deepEqual(await kit(["render"], linked.p, linked.p.root, CANDIDATE_IO), refused("request.txt: is a symlink"));
  assert.equal(await linked.go(), 1);
  expectFailed(linked, ["request.txt: is a symlink"]);
});

test("a request.txt edited or replaced by a directory while the render runs fails the render as changed", async (t) => {
  for (const change of [
    (root) => appendFileSync(join(root, REQUEST), " "),
    (root) => {
      rmSync(join(root, REQUEST));
      mkdirSync(join(root, REQUEST));
    },
  ]) {
    const w = await reportWorker(t);
    const render = async (args) => {
      copyFileSync(video("report"), args.output);
      change(w.p.root);
    };
    assert.equal(await w.go({ ...CANDIDATE_IO, render }), 1);
    expectFailed(w, [CHANGED_DURING]);
  }
});

// The fixture with a concept-card, checked under the candidate kind set.
// Task 4.6 approves concept-card, so no candidate kind lies outside
// REPORT_KINDS and the production default equals the candidate set: the
// refusal of a kind outside the set is proven through the render seam
// (CANDIDATE_IO's form), with a kind set that lacks concept-card.
const WITHOUT_CONCEPT_CARD = { reportKinds: REPORT.reportKinds.filter((kind) => kind !== "concept-card") };
test("a report rendered with a kind set lacking concept-card no longer validates, and the stub never runs", async (t) => {
  const raw = reportScript((r) => r.chapters[1].scenes.push({ kind: "concept-card", narration: [["下季重点"]], content: { title: "下季重点", points: ["推进华南市场"] } }));
  const w = await reportWorker(t, raw);
  assert.deepEqual(await kit(["render"], w.p, w.p.root, WITHOUT_CONCEPT_CARD), refused(CHANGED_SINCE));
  assert.equal(await w.go(WITHOUT_CONCEPT_CARD), 1);
  expectFailed(w, [CHANGED_SINCE]);
  assert.equal(w.calls.length, 0);
});

// Runs body with node:fs/promises' readFile replaced: the nth read
// (0-based) of data/monthly.json gives replace(n) when it returns bytes,
// every other read is the real one. readHashed opens a handle, so the
// hash's own reads never pass through it. Restored when body settles.
async function withMonthlyReads(replace, body) {
  const fs = createRequire(import.meta.url)("node:fs/promises");
  const real = fs.readFile;
  let reads = 0;
  fs.readFile = async (path, ...rest) => {
    if (!String(path).endsWith(join("data", "monthly.json"))) return real(path, ...rest);
    return replace(reads++) ?? real(path, ...rest);
  };
  syncBuiltinESMExports();
  try {
    return await body();
  } finally {
    fs.readFile = real;
    syncBuiltinESMExports();
  }
}

test("the worker hashes the table bytes it validated, not a later read of the disk", async (t) => {
  const w = await reportWorker(t);
  const judged = editCell(TABLES.monthly, 0, 0, "401");
  // Every table read sees an edited monthly.json while the disk keeps the
  // checked one: the bytes the worker judged no longer hash as checked.
  assert.equal(await withMonthlyReads(() => judged, () => w.go()), 1);
  expectFailed(w, [CHANGED_SINCE]);
  assert.equal(w.calls.length, 0);
});

test("the render's tables are the ones the worker read and hashed, never a second read", async (t) => {
  const w = await reportWorker(t);
  const later = editCell(TABLES.monthly, 0, 0, "401");
  assert.equal(await withMonthlyReads((n) => (n === 0 ? undefined : later), () => w.go()), 0, JSON.stringify(resultOf(w.p.root)));
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.calls[0].tables.monthly, TABLES.monthly);
});

test("an explainer project with a malformed data/x.json starts and renders as before", async (t) => {
  const plantBroken = (root) => {
    mkdirSync(join(root, "data"));
    writeFileSync(join(root, "data", "x.json"), "{");
  };
  const p = await fixtureProject(t);
  plantBroken(p.root);
  await started(t, p);
  const w = await worker(t);
  plantBroken(w.p.root);
  assert.equal(await w.go(), 0, JSON.stringify(resultOf(w.p.root)));
  assert.deepEqual(Object.keys(w.calls[0]).filter((key) => key !== "stemAtCall").sort(), ["log", "output", "root", "script", "timeline"]);
});

// --- task 5.3: the figures file (issue #973) ------------------------------------------

const FIGURES = "demo.figures.json";
const FIGURES_PARTIAL = `.demo.figures.json.${TOKEN}.partial`;
const PREVIOUS_FIGURES = Buffer.from(`${JSON.stringify({ version: 1, video: "demo.mp4", sha256: "00".repeat(32) }, null, 2)}\n`);
const sha256Of = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const published = (files) => readdirSync(files).sort();

// The figures file text a report worker's project should publish: the
// stub video's sha256, over the script and tables on disk.
async function expectedFigures(w) {
  const { figuresText } = await import("../bin/figures.mjs");
  const { tables } = await w.readTables(w.p.root);
  return figuresText(validateScript(w.scriptText, tables, REPORT), tables, "demo.mp4", sha256Of(video("report")));
}

// A copy seam that records whether the figures partial existed when the
// video's copy began, then copies.
function recordingCopy(seen, files) {
  return async (from, to) => {
    seen.push(existsSync(join(files, FIGURES_PARTIAL)));
    copyFileSync(from, to);
  };
}

test("a report render publishes the MP4 and its figures file, which is figuresText with the stub video's sha256", async (t) => {
  const w = await reportWorker(t);
  assert.equal(await w.go(), 0, JSON.stringify(resultOf(w.p.root)));
  assert.deepEqual(published(w.p.files), [FIGURES, "demo.mp4"]);
  assert.deepEqual(readFileSync(w.p.target), readFileSync(video("report")));
  const text = readFileSync(join(w.p.files, FIGURES), "utf8");
  assert.equal(text, await expectedFigures(w));
  const file = JSON.parse(text);
  assert.equal(file.video, "demo.mp4");
  assert.equal(file.sha256, sha256Of(w.p.target));
  assert.deepEqual(file.items.find((item) => item.id === "sales_growth"), {
    id: "sales_growth",
    label: "销售额同比增长",
    text: "18",
    unit: "%",
    display: "18%",
    source: { op: "growth", of: ["sales", "sales_ly"], operands: ["1260万元", "1068万元"] },
  });
  assert.equal(file.scenes.length, 6);
  // The result keys are unchanged: the target is the MP4.
  assert.equal(resultOf(w.p.root).target, w.p.target);
});

// Characterization: neither file is published before the render verifies.
test("a failed report render publishes neither file: the renderer throws, and separately the verify fails", async (t) => {
  const cases = [
    ["render throws", async () => {
      throw new Error("the browser closed");
    }, ["render: the browser closed"]],
    ["verify fails", async (args) => copyFileSync(video("silent"), args.output), null],
  ];
  for (const [name, render, reasons] of cases) {
    const w = await reportWorker(t);
    assert.equal(await w.go({ ...CANDIDATE_IO, render }), 1, name);
    if (reasons !== null) expectFailed(w, reasons);
    else assert.ok(resultOf(w.p.root).reasons.every((reason) => reason.startsWith("verify: ")), name);
    assert.deepEqual(published(w.p.files), [], name);
  }
});

// Characterization: an explainer's publish is unchanged.
test("an explainer render publishes no figures file and leaves an existing one untouched", async (t) => {
  const w = await worker(t);
  assert.equal(await w.go(), 0);
  assert.deepEqual(published(w.p.files), ["demo.mp4"]);
  const v = await worker(t);
  writeFileSync(join(v.p.files, FIGURES), PREVIOUS_FIGURES);
  assert.equal(await v.go(), 0);
  assert.deepEqual(published(v.p.files), [FIGURES, "demo.mp4"]);
  assert.deepEqual(readFileSync(join(v.p.files, FIGURES)), PREVIOUS_FIGURES);
});

test("a report stop after the copy publishes neither file and leaves no partial", async (t) => {
  const w = await reportWorker(t);
  let stop = false;
  const seen = [];
  const copy = recordingCopy(seen, w.p.files);
  const stopping = async (from, to) => {
    await copy(from, to);
    stop = true;
  };
  assert.equal(await w.go({ ...CANDIDATE_IO, copy: stopping, stopRequested: () => stop }), null);
  assert.deepEqual(seen, [true], "the figures partial is written before the video's copy");
  assert.deepEqual(published(w.p.files), []);
  assert.equal(existsSync(join(w.p.root, ".kit", "render", "result.json")), false);
});

test("a symlinked figures target is refused with its message, and neither file is published", async (t) => {
  const w = await reportWorker(t);
  const elsewhere = join(w.p.base, "elsewhere.json");
  writeFileSync(elsewhere, PREVIOUS_FIGURES);
  const figures = join(w.p.files, FIGURES);
  symlinkSync(elsewhere, figures);
  assert.equal(await w.go(), 1);
  expectFailed(w, [`publish: ${figures} is a symlink; not replaced`]);
  assert.deepEqual(published(w.p.files), [FIGURES]);
  assert.equal(readlinkSync(figures), elsewhere);
  assert.deepEqual(readFileSync(elsewhere), PREVIOUS_FIGURES);
});

test("a report render replaces a previous MP4 and a figures file that names another sha256", async (t) => {
  const w = await reportWorker(t);
  writeFileSync(w.p.target, PREVIOUS);
  writeFileSync(join(w.p.files, FIGURES), PREVIOUS_FIGURES);
  assert.equal(await w.go(), 0, JSON.stringify(resultOf(w.p.root)));
  assert.deepEqual(published(w.p.files), [FIGURES, "demo.mp4"]);
  assert.deepEqual(readFileSync(w.p.target), readFileSync(video("report")));
  assert.equal(readFileSync(join(w.p.files, FIGURES), "utf8"), await expectedFigures(w));
});

test("a stale figures partial is removed at the start, for a report and an explainer, and in a report's publish", async (t) => {
  const stale = `.demo.figures.json.${"0f".repeat(16)}.partial`;
  const notes = ".demo.figures.json.notes.partial";
  const p = await fixtureProject(t);
  writeFileSync(join(p.files, stale), "half a figures file");
  await started(t, p);
  assert.equal(existsSync(join(p.files, stale)), false, "the explainer start left the figures partial");

  const r = await reportWorker(t);
  writeFileSync(join(r.p.files, stale), "half a figures file");
  await started(t, r.p);
  assert.equal(existsSync(join(r.p.files, stale)), false, "the report start left the figures partial");

  const w = await reportWorker(t);
  writeFileSync(join(w.p.files, stale), "half a figures file");
  writeFileSync(join(w.p.files, notes), "left over");
  assert.equal(await w.go(), 0, JSON.stringify(resultOf(w.p.root)));
  assert.equal(existsSync(join(w.p.files, stale)), false, "the publish left the figures partial");
  assert.equal(readFileSync(join(w.p.files, notes), "utf8"), "left over");
});

test("a report whose MP4 copy fails leaves no figures partial, and the previous files stay byte-identical", async (t) => {
  const w = await reportWorker(t);
  writeFileSync(w.p.target, PREVIOUS);
  writeFileSync(join(w.p.files, FIGURES), PREVIOUS_FIGURES);
  const seen = [];
  const copy = async (from, to) => {
    seen.push(existsSync(join(w.p.files, FIGURES_PARTIAL)));
    const bytes = readFileSync(from);
    writeFileSync(to, bytes.subarray(0, bytes.length >> 1));
    throw new Error("ENOSPC: no space left on device, write");
  };
  assert.equal(await w.go({ ...CANDIDATE_IO, copy }), 1);
  assert.deepEqual(seen, [true], "the figures partial is written before the video's copy");
  expectFailed(w, ["publish: ENOSPC: no space left on device, write"]);
  assert.deepEqual(published(w.p.files), [FIGURES, "demo.mp4"]);
  assert.deepEqual(readFileSync(w.p.target), PREVIOUS);
  assert.deepEqual(readFileSync(join(w.p.files, FIGURES)), PREVIOUS_FIGURES);
});

test("when the figures rename fails, the result is publish: <message>, the MP4 is replaced and no partial is left", async (t) => {
  const w = await reportWorker(t);
  writeFileSync(w.p.target, PREVIOUS);
  const figures = join(w.p.files, FIGURES);
  // After step 2's check: a directory at the figures target, which the
  // rename cannot replace.
  const copy = async (from, to) => {
    copyFileSync(from, to);
    mkdirSync(figures);
    writeFileSync(join(figures, "inside"), "kept");
  };
  assert.equal(await w.go({ ...CANDIDATE_IO, copy }), 1);
  const { reasons } = resultOf(w.p.root);
  assert.equal(reasons.length, 1, JSON.stringify(reasons));
  // The bounded reason names the figures partial; the target may be cut.
  assert.match(reasons[0], /^publish: E[A-Z]+: /);
  assert.ok(reasons[0].includes(FIGURES_PARTIAL), reasons[0]);
  assert.deepEqual(readFileSync(w.p.target), readFileSync(video("report")));
  assert.deepEqual(partials(w.p.files), []);
  assert.equal(readFileSync(join(figures, "inside"), "utf8"), "kept");
});

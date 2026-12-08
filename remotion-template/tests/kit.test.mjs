// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The kit command entry: `new`, `voice`, `voice-import`, `image`, and the
// `check` and `status` entries of task 5.1 (with task 5.2's passed output and reason count), driven through run(argv, io) with temporary directories for videosRoot, filesRoot
// and a copy of the template. Expected exit codes, stream contents and file
// names come from the task 3.5 fixture; the first hook block's stem
// (s1-0-0-4a7b077a) was computed outside the module with shasum.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  chmodSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadApprovals } from "../bin/gallery-approvals.mjs";
import { readTables } from "../bin/kit-io.mjs";
import { IMAGE_NAME, validateScript } from "../bin/script-schema.mjs";
import { blockStems } from "../bin/voice-stem.mjs";
import { run } from "../bin/kit.mjs";
import { schemaScenes } from "./schema-scenes.mjs";

const TEMPLATE = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const HOOK_STEM = "s1-0-0-4a7b077a";

// --- fixtures -------------------------------------------------------------

function minimal() {
  const chapter = (name, question, narration) => ({
    name,
    scenes: [{ kind: "question", narration, content: { question } }],
  });
  return {
    version: 1,
    title: "光的折射",
    music: "none",
    hook: { kind: "hook", narration: [["插进水里的筷子"]], content: { title: "筷子为什么弯了" } },
    chapters: [
      chapter("现象", "筷子真的弯了吗", [["为什么筷子", "在水里会弯"]]),
      chapter("原理", "光为什么会拐弯", [["光会拐弯"]]),
      chapter("应用", "眼镜如何矫正", [["眼镜"]]),
    ],
    summary: { kind: "summary", narration: [["光在介质间会拐弯"]], content: { points: ["折射改变光路"] } },
    endCard: { kind: "end-card", content: { title: "谢谢观看" } },
  };
}

// A template copy without node_modules, plus a real node_modules holding only
// a link to zod (so a spawned project can import the schema), and the tests/
// and out/ directories `new` must leave behind.
function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "kit-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const template = join(base, "template");
  cpSync(TEMPLATE, template, {
    recursive: true,
    filter: (src) => relative(TEMPLATE, src).split(sep)[0] !== "node_modules",
  });
  mkdirSync(join(template, "node_modules"));
  symlinkSync(join(TEMPLATE, "node_modules", "zod"), join(template, "node_modules", "zod"));
  mkdirSync(join(template, "out"), { recursive: true });
  writeFileSync(join(template, "out", "old.mp4"), "x");
  const files = join(base, "files");
  mkdirSync(files);
  return { base, template, videos: join(base, "videos"), files };
}

async function kit(argv, root, box) {
  let out = "";
  let err = "";
  const code = await run(argv, {
    root,
    videosRoot: box.videos,
    filesRoot: box.files,
    stdout: { write: (text) => (out += text) },
    stderr: { write: (text) => (err += text) },
  });
  return { code, out, err };
}

// A project made by `new`, with the given script.json (null keeps the example).
async function project(t, script = minimal()) {
  const box = sandbox(t);
  const made = await kit(["new", "demo"], box.template, box);
  assert.equal(made.code, 0, made.err);
  const root = join(box.videos, "demo");
  if (script !== null) writeFileSync(join(root, "script.json"), JSON.stringify(script));
  return { ...box, root };
}

// Every entry under dir: relative path, type, and content or link target.
function tree(dir) {
  if (!existsSync(dir) && !isLink(dir)) return null;
  const entries = [];
  const visit = (path) => {
    const stat = lstatSync(path);
    const rel = relative(dir, path);
    if (stat.isSymbolicLink()) entries.push([rel, "link", readlinkSync(path)]);
    else if (stat.isDirectory()) {
      entries.push([rel, "dir"]);
      for (const name of readdirSync(path).sort()) visit(join(path, name));
    } else entries.push([rel, "file", readFileSync(path).toString("base64")]);
  };
  visit(dir);
  return entries;
}

function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

const lines = (text) => text.split("\n").filter(Boolean);

// --- the entry --------------------------------------------------------------

test("no subcommand and an unknown subcommand are usage errors", async (t) => {
  const box = sandbox(t);
  const none = await kit([], box.template, box);
  assert.equal(none.code, 2);
  assert.equal(none.out, "");
  for (const line of lines(none.err)) assert.match(line, /^kit: /);
  // 5.3: render is a subcommand now, so publish stands in as unknown.
  const unknown = await kit(["publish"], box.template, box);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /^kit: unknown subcommand "publish"\n/);
});

test("executed directly, kit.mjs sets the exit code and uses its own directory as root", async (t) => {
  const usage = spawnSync(process.execPath, [join(TEMPLATE, "bin", "kit.mjs")], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /^kit: /);
  const box = await project(t);
  const voice = spawnSync(process.execPath, [join(box.root, "bin", "kit.mjs"), "voice"], {
    cwd: box.base,
    encoding: "utf8",
  });
  assert.equal(voice.status, 0, voice.stderr);
  assert.equal(lines(voice.stdout).length, 6);
  assert.equal(voice.stderr, "kit voice: 6 of 6 blocks need speech\n");
});

// --- new --------------------------------------------------------------------

test("new creates the project from the template sources with a node_modules link", async (t) => {
  const box = sandbox(t);
  chmodSync(join(box.template, "script.json"), 0o444);
  const result = await kit(["new", "water-cycle"], box.template, box);
  const target = join(box.videos, "water-cycle");
  assert.deepEqual(result, { code: 0, out: `${target}\n`, err: "" });
  assert.deepEqual(readdirSync(box.videos), ["water-cycle"]);
  const expected = readdirSync(box.template)
    .filter((name) => !["node_modules", "tests", "out", "gallery", "examples"].includes(name))
    .sort();
  assert.deepEqual(readdirSync(target).sort(), [...expected, "node_modules"].sort());
  for (const name of expected) assert.deepEqual(tree(join(target, name)), tree(join(box.template, name)), name);
  assert.equal(readlinkSync(join(target, "node_modules")), join(box.template, "node_modules"));
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (path === join(target, "node_modules")) continue;
      assert.ok(stat.isFile() || stat.isDirectory(), path);
      assert.equal(stat.mode & 0o200, 0o200, `${path} is not u+w`);
      assert.equal(stat.uid, process.getuid(), path);
      if (stat.isDirectory()) walk(path);
    }
  };
  walk(target);
  assert.equal(lstatSync(target).mode & 0o777, 0o755);
  const script = validateScript(readFileSync(join(target, "script.json"), "utf8"));
  assert.equal(script.ok, true, JSON.stringify(script.errors));
});

test("new leaves out the gallery: the template has gallery/approvals.json, the project no gallery/", async (t) => {
  const box = sandbox(t);
  assert.ok(lstatSync(join(box.template, "gallery", "approvals.json")).isFile());
  const result = await kit(["new", "no-gallery"], box.template, box);
  assert.equal(result.code, 0, result.err);
  const target = join(box.videos, "no-gallery");
  assert.ok(existsSync(join(target, "script.json")));
  assert.equal(existsSync(join(target, "gallery")), false);
});

// --- new --preset (task 4.2) -------------------------------------------------

// The template's files a project copies: all but node_modules, tests, out,
// gallery and examples.
const copiedNames = (template) =>
  readdirSync(template)
    .filter((name) => !["node_modules", "tests", "out", "gallery", "examples", ".kit"].includes(name))
    .sort();

test("new --preset report copies the template as without it, then writes the example's script.json and data/; examples/ and request.txt are not copied", async (t) => {
  const box = sandbox(t);
  const example = join(box.template, "examples", "report");
  assert.ok(lstatSync(join(example, "script.json")).isFile(), "the template has examples/report/script.json");
  assert.ok(lstatSync(join(example, "data")).isDirectory(), "the template has examples/report/data/");
  for (const [name, argv] of [["q3-report", ["new", "q3-report", "--preset", "report"]], ["first", ["new", "--preset", "report", "first"]]]) {
    const result = await kit(argv, box.template, box);
    const target = join(box.videos, name);
    assert.deepEqual(result, { code: 0, out: `${target}\n`, err: "" }, argv.join(" "));
    assert.deepEqual(readdirSync(target).sort(), [...copiedNames(box.template), "data", "node_modules"].sort(), name);
    assert.equal(existsSync(join(target, "examples")), false, name);
    // Issue #1022: the example's request.txt is not copied; the model saves the user's.
    assert.ok(lstatSync(join(example, "request.txt")).isFile(), "the template has examples/report/request.txt");
    assert.equal(existsSync(join(target, "request.txt")), false, name);
    assert.deepEqual(readFileSync(join(target, "script.json")), readFileSync(join(example, "script.json")), name);
    assert.deepEqual(tree(join(target, "data")), tree(join(example, "data")), name);
    for (const file of copiedNames(box.template).filter((file) => file !== "script.json")) {
      assert.deepEqual(tree(join(target, file)), tree(join(box.template, file)), `${name}: ${file}`);
    }
    assert.equal(JSON.parse(readFileSync(join(target, "script.json"), "utf8")).preset, "report", name);
  }
});

test("new --preset with any other value exits 2 with one stderr line naming it and report, and creates nothing", async (t) => {
  const box = sandbox(t);
  for (const [argv, value] of [
    [["new", "demo", "--preset", "course"], "course"],
    [["new", "--preset", "course", "demo"], "course"],
    [["new", "demo", "--preset", "Report"], "Report"],
    [["new", "demo", "--preset", ""], ""],
  ]) {
    const result = await kit(argv, box.template, box);
    assert.deepEqual(result, { code: 2, out: "", err: `kit new: unknown preset ${JSON.stringify(value)}; use --preset report\n` }, argv.join(" "));
  }
  assert.equal(existsSync(box.videos), false);
});

// Characterization (green before task 4.2 too): no option gives the
// template's example script and no data/.
test("new without --preset gives today's explainer project: the template's script.json, no data/ and no examples/", async (t) => {
  const box = sandbox(t);
  const result = await kit(["new", "plain"], box.template, box);
  assert.equal(result.code, 0, result.err);
  const target = join(box.videos, "plain");
  assert.deepEqual(readFileSync(join(target, "script.json")), readFileSync(join(box.template, "script.json")));
  assert.equal(existsSync(join(target, "data")), false);
  assert.equal(existsSync(join(target, "examples")), false);
});

test("new --preset explainer gives the same project as no option, byte for byte", async (t) => {
  const box = sandbox(t);
  const plain = await kit(["new", "plain"], box.template, box);
  assert.equal(plain.code, 0, plain.err);
  const named = await kit(["new", "named", "--preset", "explainer"], box.template, box);
  assert.deepEqual(named, { code: 0, out: `${join(box.videos, "named")}\n`, err: "" });
  assert.deepEqual(tree(join(box.videos, "named")), tree(join(box.videos, "plain")));
});

// The report example after the user's report approvals (task 4.2, stage 2;
// task 4.3, stage 2; task 4.4, stage 2; task 4.5, stage 2; task 4.6, stage
// 2): it validates under the production kind set, with the tables `new`
// wrote, and uses each approved report kind whose report.schema.json scene
// object does not require image: cover, key-number, summary, end-card,
// kpi-grid, target-progress, share, trend, ranking, chart, table,
// comparison, concept-card, process-steps and timeline.
test("new --preset report: the project's script.json validates unchanged with its data/ and uses every approved image-free report kind", async (t) => {
  const box = sandbox(t);
  const made = await kit(["new", "r", "--preset", "report"], box.template, box);
  assert.equal(made.code, 0, made.err);
  const target = join(box.videos, "r");
  const text = readFileSync(join(target, "script.json"), "utf8");
  assert.equal(text, readFileSync(join(box.template, "examples", "report", "script.json"), "utf8"));
  const result = validateScript(text, (await readTables(target)).tables);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const script = JSON.parse(text);
  const kinds = new Set([script.hook, ...script.chapters.flatMap((chapter) => chapter.scenes), script.summary, script.endCard].map(({ kind }) => kind));
  const scenes = schemaScenes(JSON.parse(readFileSync(join(target, "report.schema.json"), "utf8")));
  const withImage = new Set(scenes.filter(({ required }) => required.includes("image")).map(({ kind }) => kind));
  const approved = [...loadApprovals(TEMPLATE).presets.report.decisions].filter(([, decision]) => decision === "approve").map(([kind]) => kind);
  const imageFree = approved.filter((kind) => !withImage.has(kind));
  assert.deepEqual(imageFree, [
    "cover",
    "key-number",
    "summary",
    "end-card",
    "kpi-grid",
    "target-progress",
    "share",
    "trend",
    "ranking",
    "chart",
    "table",
    "comparison",
    "concept-card",
    "process-steps",
    "timeline",
  ]);
  assert.deepEqual([...kinds].sort(), [...imageFree].sort());
});

test("new accepts an existing empty target directory", async (t) => {
  const box = sandbox(t);
  mkdirSync(join(box.videos, "demo"), { recursive: true });
  const result = await kit(["new", "demo"], box.template, box);
  assert.equal(result.code, 0, result.err);
  assert.ok(existsSync(join(box.videos, "demo", "script.json")));
  assert.deepEqual(readdirSync(box.videos), ["demo"]);
});

test("new refuses a non-empty target, a file and a symlink, naming it and changing nothing", async (t) => {
  const box = sandbox(t);
  mkdirSync(join(box.videos, "old", "src"), { recursive: true });
  writeFileSync(join(box.videos, "old", "src", "Root.tsx"), "export {};\n");
  writeFileSync(join(box.videos, "file"), "x");
  mkdirSync(join(box.base, "empty"));
  symlinkSync(join(box.base, "empty"), join(box.videos, "link"));
  for (const name of ["old", "file", "link"]) {
    const before = tree(box.base);
    const result = await kit(["new", name], box.template, box);
    assert.equal(result.code, 1, name);
    assert.equal(result.out, "");
    assert.equal(result.err, `kit new: ${join(box.videos, name)}: exists and is not an empty directory\n`);
    assert.deepEqual(tree(box.base), before, name);
  }
});

test("new refuses bad names, a missing name and an extra argument with exit 2", async (t) => {
  const box = sandbox(t);
  for (const argv of [["Water"], ["-x"], ["a/b"], ["a".repeat(41)], [], ["demo", "extra"]]) {
    const result = await kit(["new", ...argv], box.template, box);
    assert.equal(result.code, 2, argv.join(" "));
    assert.equal(result.out, "");
    for (const line of lines(result.err)) assert.match(line, /^kit new: /);
  }
  assert.equal(existsSync(box.videos), false);
  assert.equal((await kit(["new", "a".repeat(40)], box.template, box)).code, 0);
});

test("new run from a project is a usage error", async (t) => {
  const box = await project(t);
  const result = await kit(["new", "other"], box.root, box);
  assert.equal(result.code, 2);
  assert.match(result.err, /^kit new: /);
  assert.equal(existsSync(join(box.videos, "other")), false);
});

test("the other subcommands refuse at the template root with the hint", async (t) => {
  const box = sandbox(t);
  for (const argv of [["voice"], ["voice-import"], ["image", "x.png"]]) {
    const before = tree(box.base);
    const result = await kit(argv, box.template, box);
    assert.equal(result.code, 2);
    assert.equal(result.out, "");
    assert.match(result.err, new RegExp(`^kit ${argv[0]}: `));
    assert.ok(result.err.includes(`cd ${box.videos}/<name> && node bin/kit.mjs ${argv[0]}`), result.err);
    assert.deepEqual(tree(box.base), before);
  }
});

test("a copy failing partway leaves no target and no temporary directory", async (t) => {
  const box = sandbox(t);
  symlinkSync(join(box.template, "package.json"), join(box.template, "zz-link"));
  const result = await kit(["new", "demo"], box.template, box);
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  assert.equal(result.err, `kit new: ${join(box.template, "zz-link")}: is a symlink; refusing to copy it\n`);
  assert.deepEqual(readdirSync(box.videos), []);
});

test("the example script passes unchanged: 3 chapters, no music, image, custom scene or voice", () => {
  const text = readFileSync(join(TEMPLATE, "script.json"), "utf8");
  const raw = JSON.parse(text);
  assert.equal(validateScript(text).ok, true);
  assert.equal(raw.chapters.length, 3);
  assert.equal(raw.music, "none");
  assert.equal(Object.hasOwn(raw, "voice"), false);
  const scenes = [raw.hook, ...raw.chapters.flatMap((chapter) => chapter.scenes), raw.summary, raw.endCard];
  for (const scene of scenes) {
    assert.equal(Object.hasOwn(scene, "image"), false);
    assert.notEqual(scene.kind, "custom");
  }
  const blocks = scenes.flatMap((scene) => (scene.narration ?? []).flat());
  for (const block of blocks) assert.match(block, /\p{Script=Han}/u);
});

// --- voice ------------------------------------------------------------------

test("voice prints one generate_speech call per missing block", async (t) => {
  const script = { ...minimal(), voice: { id: "alloy", instructions: "语速放慢" } };
  const box = await project(t, script);
  const stems = blockStems(validateScript(JSON.stringify(script)).script);
  const first = await kit(["voice"], box.root, box);
  assert.equal(first.code, 0);
  assert.equal(first.err, "kit voice: 6 of 6 blocks need speech\n");
  const calls = lines(first.out).map((line) => JSON.parse(line));
  assert.deepEqual(
    calls,
    stems.map(({ text, stem }) => ({ text, filename: `${stem}.wav`, voice: "alloy", instructions: "语速放慢" })),
  );
  for (const line of lines(first.out)) {
    assert.deepEqual(Object.keys(JSON.parse(line)), ["text", "filename", "voice", "instructions"]);
  }

  const unvoiced = await project(t);
  const plain = await kit(["voice"], unvoiced.root, unvoiced);
  assert.deepEqual(JSON.parse(lines(plain.out)[0]), {
    text: "插进水里的筷子",
    filename: `${HOOK_STEM}.wav`,
    voice: "",
    instructions: "",
  });
  mkdirSync(join(unvoiced.root, "public", "voice"), { recursive: true });
  writeFileSync(join(unvoiced.root, "public", "voice", `${HOOK_STEM}.wav`), "RIFF");
  const before = tree(unvoiced.root);
  const second = await kit(["voice"], unvoiced.root, unvoiced);
  assert.equal(second.err, "kit voice: 5 of 6 blocks need speech\n");
  assert.equal(lines(second.out).length, 5);
  assert.ok(!second.out.includes(HOOK_STEM));
  assert.deepEqual(tree(unvoiced.root), before);
  assert.equal((await kit(["voice", "extra"], unvoiced.root, unvoiced)).code, 2);
});

test("voice on an invalid script exits 1 with the located message and writes nothing", async (t) => {
  const script = minimal();
  script.chapters[1].scenes[0].narration[0][0] = "一二三四五六七八九十一二三四五六七";
  const box = await project(t, script);
  const before = tree(box.base);
  const result = await kit(["voice"], box.root, box);
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  assert.equal(
    result.err,
    "kit voice: script.json is invalid\n" +
      "  chapter 2 原理, scene 1 (question): narration[0][0] is too long (limit 16 characters)\n",
  );
  assert.deepEqual(tree(box.base), before);
});

test("an invalid script prints at most 20 messages and the remaining count", async (t) => {
  const script = minimal();
  for (let i = 0; i < 25; i++) script[`extra${String(i).padStart(2, "0")}`] = i;
  const box = await project(t, script);
  const result = await kit(["voice"], box.root, box);
  assert.equal(result.code, 1);
  const errLines = result.err.split("\n").slice(0, -1);
  assert.equal(errLines.length, 22);
  assert.equal(errLines[0], "kit voice: script.json is invalid");
  assert.equal(errLines[1], "  script: extra00 is not allowed (limit unknown key)");
  assert.equal(errLines[20], "  script: extra19 is not allowed (limit unknown key)");
  assert.equal(errLines[21], "  … and 5 more");
});

test("a script that is not JSON prints the header and one indented line", async (t) => {
  const box = await project(t, null);
  writeFileSync(join(box.root, "script.json"), '{"a": [1,\n]}');
  const result = await kit(["voice"], box.root, box);
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  const errLines = result.err.split("\n");
  assert.equal(errLines.length, 3, JSON.stringify(result.err));
  assert.equal(errLines[0], "kit voice: script.json is invalid");
  assert.match(errLines[1], /^ {2}script: script\.json is not valid JSON \(.+\) \(limit JSON\)$/);
  assert.ok(!errLines[1].includes("…"), errLines[1]);
  assert.equal(errLines[2], "");
});

test("a missing script.json exits 1 with not found", async (t) => {
  const box = await project(t, null);
  unlinkSync(join(box.root, "script.json"));
  for (const sub of ["voice", "voice-import"]) {
    const result = await kit([sub], box.root, box);
    assert.equal(result.code, 1);
    assert.equal(result.err, `kit ${sub}: ${join(box.root, "script.json")}: not found\n`);
  }
});

// --- voice-import -----------------------------------------------------------

async function voiceProject(t) {
  const box = await project(t);
  const stems = blockStems(validateScript(JSON.stringify(minimal())).script).map((entry) => entry.stem);
  assert.equal(stems[0], HOOK_STEM);
  const put = (name, content = name) => writeFileSync(join(box.files, name), content);
  const imported = (stem) => readFileSync(join(box.root, "public", "voice", `${stem}.wav`), "utf8");
  return { ...box, stems, put, imported };
}

test("voice-import places a suffixed file under its stem", async (t) => {
  const box = await voiceProject(t);
  box.put(`${HOOK_STEM} (2).wav`);
  for (const stem of box.stems.slice(1)) box.put(`${stem}.wav`);
  const result = await kit(["voice-import"], box.root, box);
  assert.deepEqual(result, { code: 0, out: "", err: "kit voice-import: imported 6 of 6\n" });
  assert.equal(box.imported(HOOK_STEM), `${HOOK_STEM} (2).wav`);
  assert.deepEqual(readdirSync(join(box.root, "public", "voice")).sort(), box.stems.map((s) => `${s}.wav`).sort());
});

test("voice-import prefers the exact name, then the lowest suffix", async (t) => {
  const box = await voiceProject(t);
  const [a, b, c, d] = box.stems;
  box.put(`${a} (2).wav`);
  box.put(`${a}.wav`);
  box.put(`${b} (3).wav`);
  box.put(`${b} (2).wav`);
  box.put(`${c} (10).wav`);
  box.put(`${c} (9).wav`);
  box.put(`${d} (02).wav`);
  box.put(`${d} (1).wav`);
  box.put(`${d} (11).wav`);
  for (const stem of box.stems.slice(4)) box.put(`${stem}.wav`);
  const result = await kit(["voice-import"], box.root, box);
  assert.equal(result.code, 0, result.err);
  assert.equal(box.imported(a), `${a}.wav`);
  assert.equal(box.imported(b), `${b} (2).wav`);
  assert.equal(box.imported(c), `${c} (9).wav`);
  assert.equal(box.imported(d), `${d} (11).wav`);
});

test("voice-import skips a symlink or directory with a stem's name, warning", async (t) => {
  const box = await voiceProject(t);
  const [a, b] = box.stems;
  writeFileSync(join(box.base, "outside.wav"), "outside");
  symlinkSync(join(box.base, "outside.wav"), join(box.files, `${a}.wav`));
  box.put(`${a} (2).wav`);
  mkdirSync(join(box.files, `${b}.wav`));
  box.put(`${b} (4).wav`);
  for (const stem of box.stems.slice(2)) box.put(`${stem}.wav`);
  const result = await kit(["voice-import"], box.root, box);
  assert.equal(result.code, 0, result.err);
  assert.equal(box.imported(a), `${a} (2).wav`);
  assert.equal(box.imported(b), `${b} (4).wav`);
  assert.equal(
    result.err,
    `kit voice-import: ${join(box.files, `${a}.wav`)}: is a symlink; skipped\n` +
      `kit voice-import: ${join(box.files, `${b}.wav`)}: is not a regular file; skipped\n` +
      "kit voice-import: imported 6 of 6\n",
  );
});

test("voice-import imports what it finds, lists what is missing, and exits 1", async (t) => {
  const box = await voiceProject(t);
  const missing = [box.stems[2], box.stems[5]];
  for (const stem of box.stems) if (!missing.includes(stem)) box.put(`${stem}.wav`);
  box.put(`${box.stems[2]} (1).wav`);
  const result = await kit(["voice-import"], box.root, box);
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  assert.equal(
    result.err,
    "kit voice-import: imported 4 of 6\n" +
      `kit voice-import: missing ${missing[0]}.wav\n` +
      `kit voice-import: missing ${missing[1]}.wav\n`,
  );
  for (const stem of box.stems) {
    assert.equal(existsSync(join(box.root, "public", "voice", `${stem}.wav`)), !missing.includes(stem), stem);
  }
});

test("a second voice-import after the sources are deleted succeeds and deletes nothing", async (t) => {
  const box = await voiceProject(t);
  for (const stem of box.stems) box.put(`${stem}.wav`);
  assert.equal((await kit(["voice-import"], box.root, box)).code, 0);
  writeFileSync(join(box.root, "public", "voice", "stale.wav"), "old");
  for (const name of readdirSync(box.files)) unlinkSync(join(box.files, name));
  const before = tree(box.root);
  const result = await kit(["voice-import"], box.root, box);
  assert.deepEqual(result, { code: 0, out: "", err: "kit voice-import: imported 6 of 6\n" });
  assert.deepEqual(tree(box.root), before);
});

test("a directory at public/voice/<stem>.wav is not satisfied: voice asks for it, voice-import counts it missing", async (t) => {
  const box = await voiceProject(t);
  for (const stem of box.stems) box.put(`${stem}.wav`);
  const [a] = box.stems;
  mkdirSync(join(box.root, "public", "voice", `${a}.wav`), { recursive: true });
  const asked = await kit(["voice"], box.root, box);
  assert.equal(asked.code, 0);
  assert.equal(asked.err, "kit voice: 6 of 6 blocks need speech\n");
  assert.ok(lines(asked.out)[0].includes(`"${a}.wav"`), asked.out);
  const result = await kit(["voice-import"], box.root, box);
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  assert.equal(
    result.err,
    `kit voice-import: public/voice/${a}.wav is not a regular file; counted missing\n` +
      "kit voice-import: imported 5 of 6\n" +
      `kit voice-import: missing ${a}.wav\n`,
  );
  assert.ok(lstatSync(join(box.root, "public", "voice", `${a}.wav`)).isDirectory());
  for (const stem of box.stems.slice(1)) assert.equal(box.imported(stem), `${stem}.wav`);
});

test("an injected EACCES is a failed step with exit 1", async (t) => {
  const box = await voiceProject(t);
  const denied = Object.assign(new Error("EACCES: permission denied, write"), { code: "EACCES" });
  let err = "";
  const code = await run(["voice"], {
    root: box.root,
    videosRoot: box.videos,
    filesRoot: box.files,
    stdout: {
      write: () => {
        throw denied;
      },
    },
    stderr: { write: (text) => (err += text) },
  });
  assert.equal(code, 1);
  assert.equal(err, "kit voice: EACCES: permission denied, write\n");
});

test("voice-import refuses a public or public/voice that is a symlink or not a directory", async (t) => {
  const box = await voiceProject(t);
  for (const stem of box.stems) box.put(`${stem}.wav`);
  const elsewhere = join(box.base, "elsewhere");
  mkdirSync(elsewhere);
  mkdirSync(join(box.root, "public"));
  symlinkSync(elsewhere, join(box.root, "public", "voice"));
  const linked = await kit(["voice-import"], box.root, box);
  assert.equal(linked.code, 1);
  assert.equal(linked.err, `kit voice-import: ${join(box.root, "public", "voice")}: is a symlink\n`);
  assert.deepEqual(readdirSync(elsewhere), []);
  rmSync(join(box.root, "public"), { recursive: true });
  writeFileSync(join(box.root, "public"), "x");
  const file = await kit(["voice-import"], box.root, box);
  assert.equal(file.code, 1);
  assert.equal(file.err, `kit voice-import: ${join(box.root, "public")}: is not a directory\n`);
});

test("voice-import validates the script before creating anything", async (t) => {
  const box = await voiceProject(t);
  writeFileSync(join(box.root, "script.json"), "{");
  const before = tree(box.root);
  const result = await kit(["voice-import"], box.root, box);
  assert.equal(result.code, 1);
  assert.match(result.err, /^kit voice-import: script\.json is invalid\n {2}script: script\.json is not valid JSON/);
  assert.deepEqual(tree(box.root), before);
  assert.equal((await kit(["voice-import", "x"], box.root, box)).code, 2);
});

// --- image ------------------------------------------------------------------

async function imageProject(t) {
  const box = await project(t);
  const put = (name, content = name) => writeFileSync(join(box.files, name), content);
  const image = (arg) => kit(["image", arg], box.root, box);
  const images = join(box.root, "public", "images");
  return { ...box, put, image, images };
}

test("image sanitizes names", async (t) => {
  const box = await imageProject(t);
  const cases = [
    ["generated-image (2).png", "generated-image-2.png"],
    ["水循环示意图.png", "image.png"],
    ["A..B.PNG", "A.B.png"],
    [`${"a".repeat(59)}.b.png`, `${"a".repeat(59)}.png`],
    ["  -_.photo  (final).JPEG", "photo-final.jpeg"],
    ["x.webp", "x.webp"],
  ];
  for (const [source, expected] of cases) {
    box.put(source);
    const result = await box.image(source);
    assert.deepEqual(result, { code: 0, out: `${expected}\n`, err: "" }, source);
    assert.equal(readFileSync(join(box.images, expected), "utf8"), source);
  }
  box.put("abs (1).jpg");
  assert.equal((await box.image(join(box.files, "abs (1).jpg"))).out, "abs-1.jpg\n");
});

test("image sanitizing cuts after collapsing dots and trims both ends of the cut", async (t) => {
  const box = await imageProject(t);
  const cases = [
    [`---${"a".repeat(60)}.png`, `${"a".repeat(57)}.png`],
    [`a${"..b".repeat(30)}.png`, `a${".b".repeat(29)}.png`],
    [`${"a".repeat(61)}.png`, `${"a".repeat(60)}.png`],
    ["a_.png", "a_.png"],
  ];
  for (const [source, expected] of cases) {
    box.put(source);
    const result = await box.image(source);
    assert.deepEqual(result, { code: 0, out: `${expected}\n`, err: "" }, source);
  }
});

test("image refuses a sibling directory whose name extends the files root", async (t) => {
  const box = await imageProject(t);
  const sibling = `${box.files}2`;
  mkdirSync(sibling);
  writeFileSync(join(sibling, "x.png"), "sibling");
  for (const arg of [join(sibling, "x.png"), "../files2/x.png"]) {
    const result = await box.image(arg);
    assert.equal(result.code, 1, arg);
    assert.equal(result.out, "");
    assert.equal(result.err, `kit image: ${arg}: is outside ${box.files}\n`);
  }
  assert.equal(existsSync(join(box.root, "public")), false);
});

test("a different file with the same name gets -2; an identical file reuses the name", async (t) => {
  const box = await imageProject(t);
  box.put("a b.png", "first");
  box.put("a(b).png", "second");
  box.put("a  b.png", "first");
  box.put("a+b.png", "third");
  assert.equal((await box.image("a b.png")).out, "a-b.png\n");
  assert.equal((await box.image("a(b).png")).out, "a-b-2.png\n");
  assert.equal((await box.image("a  b.png")).out, "a-b.png\n");
  assert.equal((await box.image("a(b).png")).out, "a-b-2.png\n");
  assert.equal((await box.image("a+b.png")).out, "a-b-3.png\n");
  assert.deepEqual(readdirSync(box.images).sort(), ["a-b-2.png", "a-b-3.png", "a-b.png"]);
  assert.equal(readFileSync(join(box.images, "a-b-2.png"), "utf8"), "second");
});

test("image refuses paths outside the files root, directories, symlinks out and other extensions", async (t) => {
  const box = await imageProject(t);
  writeFileSync(join(box.base, "x.png"), "outside");
  symlinkSync(join(box.base, "x.png"), join(box.files, "link.png"));
  mkdirSync(join(box.files, "dir.png"));
  box.put("x.gif");
  for (const arg of ["../x.png", join(box.base, "x.png"), "link.png", "dir.png", "x.gif", "absent.png"]) {
    const result = await box.image(arg);
    assert.equal(result.code, 1, arg);
    assert.equal(result.out, "");
    assert.match(result.err, /^kit image: .+\n$/);
    assert.ok(result.err.includes(arg), result.err);
  }
  assert.equal(existsSync(join(box.root, "public")), false);
});

test("image follows a symlink that stays inside the files root", async (t) => {
  const box = await imageProject(t);
  box.put("real.png", "inside");
  symlinkSync(join(box.files, "real.png"), join(box.files, "alias (2).png"));
  assert.equal((await box.image("alias (2).png")).out, "alias-2.png\n");
  assert.equal(readFileSync(join(box.images, "alias-2.png"), "utf8"), "inside");
});

test("image refuses a public/images that is a symlink, and usage errors exit 2", async (t) => {
  const box = await imageProject(t);
  box.put("a.png");
  mkdirSync(join(box.root, "public"));
  mkdirSync(join(box.base, "elsewhere"));
  symlinkSync(join(box.base, "elsewhere"), box.images);
  const result = await box.image("a.png");
  assert.equal(result.code, 1);
  assert.equal(result.err, `kit image: ${box.images}: is a symlink\n`);
  assert.equal((await kit(["image"], box.root, box)).code, 2);
  assert.equal((await kit(["image", "a.png", "b.png"], box.root, box)).code, 2);
});

// Seeded so a failure reproduces.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

test("1,000 random names always sanitize to a name matching IMAGE_NAME", async (t) => {
  const box = await imageProject(t);
  const next = random(827);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const pieces = [..."abcXYZ019", " ", "(", ")", ".", "..", "-", "_", "水", "雲", "\t", "\n", "\u0001", "\u007f", "😀", " ", "'", "#"];
  const extensions = ["png", "PNG", "jpg", "Jpeg", "webp"];
  const piece = () => pick(pieces);
  let seenLongDot = 0;
  let ran = 0;
  for (let i = 0; ran < 1000; i++) {
    let stem;
    if (i % 4 === 0) {
      stem = `${Array.from({ length: 59 }, () => pick([..."abc019-_"])).join("")}.${Array.from({ length: 1 + Math.floor(next() * 10) }, piece).join("")}`;
    } else {
      stem = Array.from({ length: 1 + Math.floor(next() * 70) }, piece).join("");
    }
    const name = `${stem}.${pick(extensions)}`;
    if (Buffer.byteLength(name) > 250) continue;
    ran++;
    writeFileSync(join(box.files, name), "same bytes");
    const result = await box.image(name);
    assert.equal(result.code, 0, `${JSON.stringify(name)}: ${result.err}`);
    const out = result.out.slice(0, -1);
    assert.equal(result.out, `${out}\n`);
    assert.match(out, IMAGE_NAME, JSON.stringify(name));
    assert.ok(existsSync(join(box.images, out)));
    unlinkSync(join(box.files, name));
    if (i % 4 === 0) seenLongDot++;
  }
  assert.equal(ran, 1000);
  assert.ok(seenLongDot >= 200);
});

// --- check and status (task 5.1) ---------------------------------------------

test("the usage list holds check, render and status, and package.json is an ES module package", async (t) => {
  const box = sandbox(t);
  const none = await kit([], box.template, box);
  assert.equal(none.code, 2);
  assert.ok(lines(none.err).includes("kit: usage: node bin/kit.mjs check"), none.err);
  // 5.3: render joins the list.
  assert.ok(lines(none.err).includes("kit: usage: node bin/kit.mjs render"), none.err);
  assert.ok(lines(none.err).includes("kit: usage: node bin/kit.mjs status"), none.err);
  assert.equal(JSON.parse(readFileSync(join(TEMPLATE, "package.json"), "utf8")).type, "module");
});

test("new leaves out .kit: a template with .kit/check/ gives a project without .kit", async (t) => {
  const box = sandbox(t);
  mkdirSync(join(box.template, ".kit", "check"), { recursive: true });
  writeFileSync(join(box.template, ".kit", "check", "job.json"), "{}");
  const result = await kit(["new", "no-kit"], box.template, box);
  assert.equal(result.code, 0, result.err);
  const target = join(box.videos, "no-kit");
  assert.ok(existsSync(join(target, "script.json")));
  assert.equal(existsSync(join(target, ".kit")), false);
});

test("check, render and status refuse at the template root and take no argument", async (t) => {
  const box = sandbox(t);
  for (const name of ["check", "render", "status"]) {
    const atTemplate = await kit([name], box.template, box);
    assert.equal(atTemplate.code, 2);
    assert.ok(atTemplate.err.includes(`cd ${box.videos}/<name> && node bin/kit.mjs ${name}`), atTemplate.err);
    assert.equal(existsSync(join(box.template, ".kit")), false);
  }
  const p = await project(t);
  for (const name of ["check", "render", "status"]) {
    const extra = await kit([name, "x"], p.root, p);
    assert.deepEqual(extra, { code: 2, out: "", err: `kit ${name}: usage: node bin/kit.mjs ${name}\n` });
  }
  assert.equal(existsSync(join(p.root, ".kit")), false);
});

// A passed result's fields of task 5.2, and the output status prints for it
// at root, both from the task 5.2 fixture.
const PASS = {
  hash: "a1".repeat(32),
  sheet: ".kit/check/contact.png",
  tiles: [
    { where: "hook", frame: 703 },
    { where: "chapter 1 现象, scene 1 (question)", frame: 958 },
    { where: "chapter 3 应用, scene 1 (concept-card)", frame: 1655 },
    { where: "summary", frame: 1885 },
  ],
};

const passedOutput = (root) =>
  [
    "kit status: check passed",
    `contact sheet: ${join(root, ".kit", "check", "contact.png")}`,
    "  tile 1 (top left): hook, frame 703",
    "  tile 2 (top right): chapter 1 现象, scene 1 (question), frame 958",
    "  tile 3 (bottom left): chapter 3 应用, scene 1 (concept-card), frame 1655",
    "  tile 4 (bottom right): summary, frame 1885",
    "view the contact sheet and answer each question yes or no; on any no, fix the project and run node bin/kit.mjs check again:",
    "  1. Does each tile have one main subject that the eye goes to first? (Q5)",
    "  2. Is all text meant to be read complete and easy to read at this size, with nothing cut off, overlapping or too small? (Q11)",
    "  3. Is any small decorative text clearly decorative, so that no tile has text a viewer would try and fail to read? (Q11)",
    "  4. Does each tile show what its scene's narration in script.json says? (C1)",
    "  5. Does each tile add something new, with no two tiles showing the same picture or making the same point? (P4)",
    "  6. Does every element sit in its place in the layout, with nothing floating over or covering another element by accident? (Q9)",
    "  7. Are glows and highlights, if any, on the main subject only, at most one per tile, and kept inside its edges? (Q4)",
    "  8. Do the illustrations and any mock content look finished and credible, with no placeholder, watermark or stray text? (Q1, Q10)",
    "  9. Is the text in every tile seen straight on, not tilted at an angle that makes it hard to read? (Q6)",
    "  10. Is every tile free of blank, black or unfinished-looking areas? (P1)",
  ]
    .map((line) => `${line}\n`)
    .join("");

// Writes .kit/check/job.json (and result.json when given) by hand.
function jobFiles(root, job, result) {
  mkdirSync(join(root, ".kit", "check"), { recursive: true });
  writeFileSync(join(root, ".kit", "check", "job.json"), JSON.stringify({ version: 1, name: "check", ...job }));
  if (result) writeFileSync(join(root, ".kit", "check", "result.json"), JSON.stringify({ version: 1, finishedAt: 0, ...result }));
}

test("status reports none, passed, failed and died on stdout with their exit codes", async (t) => {
  const box = await project(t);
  const token = "9f".repeat(16);
  assert.deepEqual(await kit(["status"], box.root, box), {
    code: 4,
    out: "kit status: no check has run; run node bin/kit.mjs check\n",
    err: "",
  });
  jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "passed", reasons: [], count: 0, ...PASS });
  assert.deepEqual(await kit(["status"], box.root, box), { code: 0, out: passedOutput(box.root), err: "" });
  jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "failed", reasons: ["hook: one", "summary: two"] });
  assert.deepEqual(await kit(["status"], box.root, box), {
    code: 1,
    out: "kit status: check failed (2 reasons)\n  hook: one\n  summary: two\n",
    err: "",
  });
  // A process that has exited, so its pid names no live job.
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  jobFiles(box.root, { token, pid: Number(gone.stdout), startedAt: 0 });
  rmSync(join(box.root, ".kit", "check", "result.json"));
  assert.deepEqual(await kit(["status"], box.root, box), {
    code: 1,
    out: `kit status: check died without an exit (pid ${gone.stdout}); see .kit/check/log\n`,
    err: "",
  });
});

test("status prints the passed output: the sheet's absolute path, the four tiles and the ten questions", async (t) => {
  const box = await project(t);
  const token = "8d".repeat(16);
  jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "passed", reasons: [], count: 0, ...PASS });
  const shown = await kit(["status"], box.root, box);
  assert.deepEqual(shown, { code: 0, out: passedOutput(box.root), err: "" });
  assert.equal(lines(shown.out).length, 17);
});

// --- the report questions and the derived listing (report kit task 5.2, issue #972) ---

// The lines a report's pass adds after the image output, from the task 5.2
// fixture; the questions are literal, as passedOutput's are.
const reportBlock = (derived) =>
  [
    "answer each report question yes or no against the user's message and attachments; on any no, fix the project and run node bin/kit.mjs check again:",
    "  1. Does every figure carry its unit?",
    "  2. Do compared figures share their scope?",
    "  3. Is every statement backed by the material?",
    ...derived,
  ]
    .map((line) => `${line}\n`)
    .join("");

test("status after a report's pass prints the image output, the three report questions and each derived line", async (t) => {
  const box = await project(t);
  const token = "4e".repeat(16);
  const derived = ["sales_growth = growth(1260万元, 1068万元) = 18%", "sales_diff = diff(1260万元, 1068万元) = 192万元"];
  jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "passed", reasons: [], count: 0, ...PASS, report: { derived } });
  const shown = await kit(["status"], box.root, box);
  const listing = ["derived items (id = operation(operands' display) = display):", ...derived.map((line) => `  ${line}`)];
  assert.deepEqual(shown, { code: 0, out: `${passedOutput(box.root)}${reportBlock(listing)}`, err: "" });
  assert.equal(lines(shown.out).length, 24);
  assert.equal(shown.out.includes("\n\n"), false);
});

test("status after a report's pass with no derived item prints derived items: none", async (t) => {
  const box = await project(t);
  const token = "3d".repeat(16);
  jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "passed", reasons: [], count: 0, ...PASS, report: { derived: [] } });
  assert.deepEqual(await kit(["status"], box.root, box), {
    code: 0,
    out: `${passedOutput(box.root)}${reportBlock(["derived items: none"])}`,
    err: "",
  });
});

test("status on a passed result whose report is not exactly {derived: [string, …]} asks for a new check and exits 1", async (t) => {
  const box = await project(t);
  const token = "2c".repeat(16);
  for (const report of [{}, { derived: "x" }, { derived: [1] }, { derived: [], x: 1 }, null]) {
    jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "passed", reasons: [], count: 0, ...PASS, report });
    assert.deepEqual(
      await kit(["status"], box.root, box),
      { code: 1, out: "kit status: check passed\nno report listing from this run; run node bin/kit.mjs check again\n", err: "" },
      JSON.stringify(report),
    );
  }
});

// Imported here, so the file still loads where checklist.mjs has no
// REPORT_CHECKLIST.
test("REPORT_CHECKLIST is the spec's three report questions, frozen", async () => {
  const { REPORT_CHECKLIST } = await import("../bin/checklist.mjs");
  assert.deepEqual(REPORT_CHECKLIST, ["Does every figure carry its unit?", "Do compared figures share their scope?", "Is every statement backed by the material?"]);
  assert.equal(Object.isFrozen(REPORT_CHECKLIST), true);
});

test("status on a passed result without a sheet or tiles (a 5.1 result) asks for a new check and exits 1", async (t) => {
  const box = await project(t);
  const token = "6c".repeat(16);
  jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "passed", reasons: [] });
  assert.deepEqual(await kit(["status"], box.root, box), {
    code: 1,
    out: "kit status: check passed\nno contact sheet from this run; run node bin/kit.mjs check again\n",
    err: "",
  });
});

test("status on a failed result counts the reasons from count, not from the lines", async (t) => {
  const box = await project(t);
  const token = "5b".repeat(16);
  const shown = [...Array.from({ length: 40 }, (_, i) => `reason ${i + 1}`), "… and 5 more"];
  jobFiles(box.root, { token, pid: 4242, startedAt: 0 }, { token, outcome: "failed", reasons: shown, count: 45 });
  assert.deepEqual(await kit(["status"], box.root, box), {
    code: 1,
    out: `kit status: check failed (45 reasons)\n${shown.map((reason) => `  ${reason}\n`).join("")}`,
    err: "",
  });
});

test("status reports a live job as running with its whole seconds", async (t) => {
  const box = await project(t);
  const token = "7e".repeat(16);
  const live = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", token], { stdio: "ignore" });
  t.after(() => live.kill("SIGKILL"));
  jobFiles(box.root, { token, pid: live.pid, startedAt: Date.now() - 5500 });
  assert.deepEqual(await kit(["status"], box.root, box), {
    code: 3,
    out: `kit status: check running (pid ${live.pid}, 5 s)\n`,
    err: "",
  });
});

test("check returns at once; a worker that cannot load the probe ends failed with a check: reason", async (t) => {
  const box = await project(t);
  const started = Date.now();
  const result = await kit(["check"], box.root, box);
  assert.ok(Date.now() - started < 5000);
  assert.equal(result.code, 0);
  assert.equal(result.out, "");
  const pid = Number(/^kit check: started \(pid (\d+)\); run node bin\/kit\.mjs status\n$/.exec(result.err)?.[1]);
  assert.ok(pid > 0, result.err);
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ESRCH: the worker has already exited.
    }
  });
  // The project links only zod, so the worker's dynamic import of the
  // probe's Remotion packages fails: a system error, reported as one reason.
  let status;
  for (const begun = Date.now(); Date.now() - begun < 30000; await new Promise((done) => setTimeout(done, 50))) {
    status = await kit(["status"], box.root, box);
    if (status.code !== 3) break;
  }
  assert.equal(status.code, 1, status.out);
  assert.match(status.out, /^kit status: check failed \(1 reasons\)\n {2}check: Cannot find (package|module) '[^']+'/);
  assert.equal(lines(status.out).length, 2);
});

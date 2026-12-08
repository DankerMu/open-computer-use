// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// `kit render`: publishes the checked project as /mnt/user-data/files/
// <name>.mp4. The start path refuses unless the last check passed and the
// project still hashes as it did (bin/project-hash.mjs), removes the
// partial copies a stopped render left, then starts the render as a
// background job (bin/job.mjs) and returns at once. Run as
// `node bin/render.mjs --worker <token>` from the project root, this file is
// the job's worker: it checks the pass again, renders to
// .kit/render/<token>.mp4 (after writing public/music.wav, the music stem
// of bin/music.mjs, for a project that names a track), verifies the video
// with ffprobe, hashes the
// project again, and only then copies the video beside the target as
// .<name>.mp4.<token>.partial and renames it over the target, so the
// target is complete or untouched. The files directory is another
// filesystem in production, so the video is copied, never renamed, across.
// A report also publishes <name>.figures.json (bin/figures.mjs, task 5.3),
// written as .<name>.figures.json.<token>.partial and renamed after the
// video, so it is published only with the video it names by sha256.
// Imports only node: built-ins and the kit's Remotion-free modules; the
// worker loads the real render (bin/render-video.mjs), and through it
// Remotion, by dynamic import.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFile, lstat, open, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { writeCustomIndex } from "./custom-index.mjs";
import { explainerScenes } from "./explainer-scenes.mjs";
import { figuresText } from "./figures.mjs";
import { handleStopSignals, jobState, startJob, stopRequested as jobStopRequested, writeResult } from "./job.mjs";
import { PROJECT_NAME, Refusal, explainerInputProps, lstatOrNull, notFound, requestFor, tablesFor } from "./kit-io.mjs";
import { MUSIC_DIR, buildStem, musicReasons, readLibrary } from "./music.mjs";
import { projectHash } from "./project-hash.mjs";
import { REPORT_KINDS, VIDEO, playbackOf, validateScript } from "./script-schema.mjs";

const NAME = "render";
const FILES_ROOT = "/mnt/user-data/files";
const STATUS_HINT = "run node bin/kit.mjs status";
const NO_PASS = "no passing check; run node bin/kit.mjs check";
const CHANGED_SINCE = "the project changed since the last passing check; run node bin/kit.mjs check, then render";
const CHANGED_DURING = "the project changed while the render ran; run node bin/kit.mjs check, then render";
// writeAtomic's temporary for public/music.wav.
const STALE_STEM = /^\.music\.wav\.[0-9a-f]{12}\.partial$/;

const messageOf = (thrown) => (thrown instanceof Error ? thrown.message : String(thrown));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A project file's text, following symlinks as the check's reader does;
// null when it is absent.
async function readText(root, path) {
  try {
    return await readFile(join(root, path), "utf8");
  } catch (thrown) {
    if (notFound(thrown)) return null;
    throw thrown;
  }
}

// script.json, timeline.json and a report's tables and request.txt as the
// check judged them, with validateScript's result: both texts parse and
// validate with the tables, the request text and reportKinds, and
// src/custom/index.ts is written again for the playback copy. Null when
// either does not, or when the custom index is refused; a table or request
// refusal propagates.
async function readProject(root, reportKinds) {
  const scriptText = await readText(root, "script.json");
  const timelineText = await readText(root, "timeline.json");
  if (scriptText === null || timelineText === null) return null;
  const { tables, bytes: tableBytes } = await tablesFor(root, scriptText);
  const { text: request, bytes: requestBytes } = await requestFor(root, scriptText);
  const validated = validateScript(scriptText, tables, { reportKinds, request });
  if (!validated.ok) return null;
  const script = playbackOf(validated);
  let timeline;
  try {
    timeline = JSON.parse(timelineText);
    explainerScenes(script, timeline);
  } catch (thrown) {
    if (typeof thrown?.code === "string") throw thrown;
    return null;
  }
  try {
    await writeCustomIndex(root, script);
  } catch (thrown) {
    if (thrown instanceof Refusal) return null;
    throw thrown;
  }
  return { script, timeline, scriptText, timelineText, tables, tableBytes, requestBytes, validated };
}

// The project the last passing check vouched for, with its hash, taken
// over the table and request bytes it validated. Refuses without a pass
// carrying a hash, and when the project no longer hashes as it did against
// musicDir. A table or request refusal is the refusal. A system error
// propagates.
async function checkedProject(root, musicDir, reportKinds) {
  const check = await jobState(root, "check");
  if (check.state !== "passed" || typeof check.result.hash !== "string") throw new Refusal(NO_PASS);
  const project = await readProject(root, reportKinds);
  if (project === null) throw new Refusal(CHANGED_SINCE);
  const taken = await projectHash(root, { ...project, musicDir });
  if (taken.hash !== check.result.hash) throw new Refusal(CHANGED_SINCE);
  return { ...project, hash: taken.hash };
}

// True when the project still hashes as checked, with the texts as they
// are now; projectHash reads the tables and request.txt again.
async function stillChecked(root, project, musicDir) {
  const scriptText = await readText(root, "script.json");
  const timelineText = await readText(root, "timeline.json");
  if (scriptText === null || timelineText === null) return false;
  const again = await projectHash(root, { script: project.script, timeline: project.timeline, scriptText, timelineText, musicDir });
  return again.hash === project.hash;
}

// The published files' suffixes: the video, and a report's figures file.
const VIDEO_FILE = "mp4";
const FIGURES_FILE = "figures.json";

// The hidden partial copies that publish() leaves while it writes name's
// files with these suffixes: .<name>.<suffix>.<token>.partial.
const stalePartial = (name, suffixes) =>
  new RegExp(`^\\.${escapeRegExp(name)}\\.(?:${suffixes.map(escapeRegExp).join("|")})\\.[0-9a-f]{32}\\.partial$`);

// Under the start lock, once the check's pass still holds: the partials a
// stopped render left in filesRoot go, as publish() sweeps them, a figures
// partial for every preset. An absent filesRoot is skipped; the worker's
// publish reports it.
async function startPrecondition(root, filesRoot, reportKinds) {
  await checkedProject(root, MUSIC_DIR, reportKinds);
  try {
    await removeStale(filesRoot, stalePartial(basename(root), [VIDEO_FILE, FIGURES_FILE]));
  } catch (thrown) {
    if (!notFound(thrown)) throw thrown;
  }
}

// ctx.reportKinds is a test seam; production passes none.
export async function render(ctx) {
  if (!PROJECT_NAME.test(basename(ctx.root))) throw new Refusal(`${ctx.root}: not a kit project; run kit new`);
  const precondition = () => startPrecondition(ctx.root, ctx.filesRoot, ctx.reportKinds ?? REPORT_KINDS);
  const pid = await startJob(ctx.root, NAME, ["bin/render.mjs", "--worker"], { precondition });
  ctx.say(`started (pid ${pid}); ${STATUS_HINT}`);
  return 0;
}

// --- the worker ------------------------------------------------------------------

// Runs ffprobe with an argument array, never a shell, and resolves to its
// stdout. Rejects naming how it failed, as the contact sheet's ffmpeg does.
function ffprobe(args) {
  return new Promise((resolve, reject) => {
    execFile("ffprobe", args, { encoding: "utf8", maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) resolve(stdout);
      else if (error.code === "ENOENT") reject(new Error("ffprobe: not found on PATH"));
      else if (typeof error.code === "string") reject(error);
      else {
        const first = stderr.split("\n").find((line) => line.trim() !== "");
        reject(new Error(`ffprobe exited with ${error.signal ?? error.code}${first === undefined ? "" : `: ${first.trim()}`}`));
      }
    });
  });
}

// The video's failed rules, in the fixture's order, and its frame count.
async function verify(path, totalFrames) {
  let streams;
  try {
    const probed = await ffprobe(["-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt,nb_frames,duration", "-of", "json", path]);
    streams = JSON.parse(probed).streams ?? [];
  } catch (thrown) {
    return { reasons: [`verify: ${messageOf(thrown)}`] };
  }
  const video = streams.find((stream) => stream.codec_type === "video");
  if (video === undefined) return { reasons: ["verify: no video stream"] };
  const audio = streams.find((stream) => stream.codec_type === "audio" && stream.codec_name === "aac");
  const needs = totalFrames / VIDEO.fps;
  const shownNeeds = needs.toFixed(6);
  const frames = Number(video.nb_frames);
  const reasons = [];
  if (video.codec_name !== "h264") reasons.push(`verify: video codec is ${video.codec_name}, expected h264`);
  if (video.pix_fmt !== "yuv420p") reasons.push(`verify: pixel format is ${video.pix_fmt}, expected yuv420p`);
  if (audio === undefined) reasons.push("verify: no AAC audio stream");
  if (frames !== totalFrames) reasons.push(`verify: ${video.nb_frames ?? "unknown"} video frames, the timeline has ${totalFrames}`);
  // Half a frame either way.
  if (!(Math.abs(Number(video.duration) - needs) <= 1 / (2 * VIDEO.fps))) {
    reasons.push(`verify: the video stream lasts ${video.duration} s, the timeline needs ${shownNeeds} s`);
  }
  // AAC padding makes the audio slightly longer, never a frame shorter.
  if (audio !== undefined && !(Number(audio.duration) >= needs - 1 / VIDEO.fps)) {
    reasons.push(`verify: the audio lasts ${audio.duration} s, the timeline needs ${shownNeeds} s`);
  }
  return { reasons, frames };
}

// Removes every entry of dir whose name matches stale and that lstat shows
// to be a regular file: a symlink, a directory or any other name is left.
async function removeStale(dir, stale) {
  for (const entry of await readdir(dir)) {
    if (stale.test(entry) && (await lstatOrNull(join(dir, entry)))?.isFile()) await rm(join(dir, entry), { force: true });
  }
}

// The step 7.3 copy: an exclusive copy, flushed to disk.
async function copyPartial(source, partial) {
  await copyFile(source, partial, constants.COPYFILE_EXCL);
  const handle = await open(partial, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// A report's figures partial: created exclusively, as the video's copy
// is, written and flushed to disk.
async function writePartial(partial, text) {
  const handle = await open(partial, "wx");
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// The hex sha256 of a file's bytes, read a mebibyte at a time.
async function fileSha256(path) {
  const hash = createHash("sha256");
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (let read; (read = (await handle.read(buffer, 0, buffer.length, null)).bytesRead) > 0; ) hash.update(buffer.subarray(0, read));
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

// Refuses a target that is a symlink or not a regular file.
async function refuseTarget(target) {
  const existing = await lstatOrNull(target);
  if (existing?.isSymbolicLink()) throw new Error(`${target} is a symlink; not replaced`);
  if (existing !== null && !existing.isFile()) throw new Error(`${target} is not a regular file; not replaced`);
}

// Steps 7.1–7.5: resolves to true once the partial is renamed over the
// target, false when a stop arrived before the rename. Before the rename
// any error removes the partial and propagates. figures is a report's
// figures file text, or null for an explainer: it is written as its own
// partial before the video's copy, goes with the video's partial on a
// failure or a stop, and is renamed over its target after the video. A
// failure of that last rename removes its partial and propagates; the
// video is already published.
async function publish({ source, filesRoot, name, token, copy, stopRequested, figures }) {
  const suffixes = figures === null ? [VIDEO_FILE] : [VIDEO_FILE, FIGURES_FILE];
  await removeStale(filesRoot, stalePartial(name, suffixes));
  const targets = suffixes.map((suffix) => join(filesRoot, `${name}.${suffix}`));
  for (const target of targets) await refuseTarget(target);
  const partials = suffixes.map((suffix) => join(filesRoot, `.${name}.${suffix}.${token}.partial`));
  const removePartials = () => Promise.all(partials.map((partial) => rm(partial, { force: true })));
  const [target, figuresTarget] = targets;
  const [partial, figuresPartial] = partials;
  const size = (await lstat(source)).size;
  try {
    if (figures !== null) await writePartial(figuresPartial, figures);
    await copy(source, partial);
    const copied = (await lstat(partial)).size;
    if (copied !== size) throw new Error(`copied ${copied} of ${size} bytes`);
    if (stopRequested()) {
      await removePartials();
      return false;
    }
    await rename(partial, target);
  } catch (thrown) {
    await removePartials();
    throw thrown;
  }
  if (figures === null) return true;
  try {
    await rename(figuresPartial, figuresTarget);
  } catch (thrown) {
    await rm(figuresPartial, { force: true });
    throw thrown;
  }
  return true;
}

// The music step, for a project that names a track: the check's music
// rules again, then the stem written as public/music.wav, never through a
// symlink or over anything but a regular file, after removing the stale
// stem partials a stopped or killed worker left. Resolves to the reasons.
async function musicStep(root, project, musicDir, log) {
  log("render: music");
  const reasons = await musicReasons(project.script, project.timeline, musicDir);
  if (reasons.length) return reasons;
  const output = join(root, "public", "music.wav");
  const existing = await lstatOrNull(output);
  if (existing?.isSymbolicLink()) return ["music: public/music.wav is a symlink; not replaced"];
  if (existing !== null && !existing.isFile()) return ["music: public/music.wav is not a regular file; not replaced"];
  try {
    await removeStale(join(root, "public"), STALE_STEM);
    const track = (await readLibrary(musicDir)).tracks.find((entry) => entry.id === project.script.music);
    await buildStem({ dir: musicDir, track, timeline: project.timeline, output });
  } catch (thrown) {
    return [`music: ${messageOf(thrown)}`];
  }
  return [];
}

// Steps 2–7: resolves to {reasons}, {reasons: [], target, frames}, or null
// when a stop arrived before publishing.
async function attempt(root, { token, filesRoot, render: renderVideo, log, copy, stopRequested, musicDir, reportKinds }) {
  let project;
  try {
    project = await checkedProject(root, musicDir, reportKinds);
  } catch (thrown) {
    if (thrown instanceof Refusal) return { reasons: [thrown.message] };
    throw thrown;
  }
  const music = project.script.music !== "none";
  if (music) {
    const reasons = await musicStep(root, project, musicDir, log);
    if (reasons.length) return { reasons };
  }
  const source = join(root, ".kit", NAME, `${token}.mp4`);
  try {
    // The parsed files, never validateScript's output, as the check's sheet.
    const args = { root, ...explainerInputProps(project.scriptText, project.timelineText, project.tables), output: source, log };
    await renderVideo(music ? { ...args, music: true } : args);
  } catch (thrown) {
    return { reasons: [`render: ${messageOf(thrown)}`] };
  }
  log("render: verify");
  const { reasons, frames } = await verify(source, project.timeline.totalFrames);
  if (reasons.length) return { reasons };
  if (!(await stillChecked(root, project, musicDir))) return { reasons: [CHANGED_DURING] };
  if (stopRequested()) return null;
  log("render: publish");
  const name = basename(root);
  try {
    // A report's figures file names the video by the sha256 of the bytes
    // rendered here, taken before the copy.
    const figures = project.script.preset === "report" ? figuresText(project.validated, project.tables, `${name}.mp4`, await fileSha256(source)) : null;
    if (!(await publish({ source, filesRoot, name, token, copy, stopRequested, figures }))) return null;
  } catch (thrown) {
    return { reasons: [`publish: ${messageOf(thrown)}`] };
  }
  try {
    await unlink(source);
  } catch (thrown) {
    // The video is published; the next start removes .kit/render/ anyway.
    log(`render: could not remove ${source}: ${messageOf(thrown)}`);
  }
  return { reasons: [], target: join(filesRoot, `${name}.mp4`), frames };
}

const loadRender = async (args) => (await import("./render-video.mjs")).renderVideo(args);

// The worker's run over the project at root. Resolves to the exit code
// written with the result (0 succeeded, 1 failed), or null when a stop
// arrived and nothing was written. A system error outside the render and
// the publish is the reason `render: <message>`; anything else is a bug,
// which ends the worker without a result. musicDir is the music library.
// reportKinds is the report kind set (a test seam; the worker passes none).
export async function runRender(
  root,
  { token, filesRoot = FILES_ROOT, render: renderVideo = loadRender, log, copy = copyPartial, stopRequested = jobStopRequested, musicDir = MUSIC_DIR, reportKinds = REPORT_KINDS },
) {
  log("render: start");
  let outcome;
  try {
    outcome = await attempt(root, { token, filesRoot, render: renderVideo, log, copy, stopRequested, musicDir, reportKinds });
  } catch (thrown) {
    if (typeof thrown?.code !== "string") throw thrown;
    outcome = { reasons: [`render: ${thrown.message}`] };
  }
  if (outcome === null) return null;
  const succeeded = outcome.reasons.length === 0;
  const extra = succeeded ? { exitCode: 0, target: outcome.target, frames: outcome.frames } : { exitCode: 1 };
  if (!(await writeResult(root, NAME, token, succeeded ? "succeeded" : "failed", outcome.reasons, extra))) return null;
  log(`render: done ${succeeded ? "succeeded" : "failed"}`);
  return extra.exitCode;
}

async function worker(token) {
  handleStopSignals();
  const log = (text) => process.stdout.write(`${text}\n`);
  const code = await runRender(process.cwd(), { token, log });
  // After a stop signal nothing is written, and the stop timer ends the
  // worker with 143.
  if (code !== null) process.exit(code);
}

if (import.meta.main && process.argv[2] === "--worker") await worker(process.argv[3]);

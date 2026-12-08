// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The report wiring (task 3.3, issue #964): reading data/*.json, the tables
// a script references, the one expanded playback copy that voice, timeline,
// scenes and the composition props read, the stems a changed value changes,
// the explainer's unchanged stems, and the reportKinds test seam. Projects
// are temporary directories written from tests/fixtures/report/; `kit`
// runs through run(argv, io). Expected stems are worked out here from the
// stem rule (the first 8 hex digits of sha256(JSON.stringify([text, voice
// id, instructions]))), never read from the module. New exports are reached
// through namespaces, so a missing one fails its tests, not the file.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runChecks } from "../bin/check-rules.mjs";
import { explainerScenes } from "../bin/explainer-scenes.mjs";
import { run } from "../bin/kit.mjs";
import * as io from "../bin/kit-io.mjs";
import * as data from "../bin/report-data.mjs";
import { layout } from "../bin/scene-timing.mjs";
import * as schema from "../bin/script-schema.mjs";
import { blockStems } from "../bin/voice-stem.mjs";
import { REPORT, REPORT_BLOCK_SAMPLES, REQUEST_TEXT, TABLES, reportPlayback, reportScript, reportSources, reportTimeline, tableFileBytes, writeFiles } from "./fixtures/report/fixture.mjs";
import { rawScript } from "./render/fixtures/explainer/fixture.mjs";
import { project as dataProject, kit as harnessKit } from "./kit-data-harness.mjs";

const { REPORT_CANDIDATES, validateScript } = schema;
const TEMPLATE = fileURLToPath(new URL("..", import.meta.url));
const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/explainer-baseline.json", import.meta.url), "utf8"));
const EXAMPLE = readFileSync(new URL("../script.json", import.meta.url), "utf8");
const CANDIDATE_IO = { reportKinds: REPORT_CANDIDATES };
const RERUN = "run node bin/kit.mjs data on its source again";
const NOT_TABLE_FILE = "is not a table file; kit data writes data/<table>.json";
const NOT_APPROVED_LIMIT = "approved report:cover, report:summary, report:end-card and one report body kind";
const CH1 = "chapter 1 业绩, scene 1 (key-number)";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const stemOf = (scene, sentence, block, text) => `s${scene}-${sentence}-${block}-${sha256(JSON.stringify([text, "", ""])).slice(0, 8)}`;
const textOf = (raw) => JSON.stringify(raw);

function tempRoot(t, prefix = "report-wiring-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// A project directory holding the report's sources (script.json and data/).
function reportProject(t, raw = reportScript(), tables = TABLES) {
  const root = tempRoot(t);
  writeFiles(root, reportSources(raw, tables));
  return root;
}

const kit = (argv, root, extra = {}) => harnessKit(argv, root, { videos: join(root, "videos"), files: join(root, "files") }, run, extra);

// A decodable 1 s tone at 48 kHz, made once and copied to every stem.
const TONE_DIR = mkdtempSync(join(tmpdir(), "report-wiring-tone-"));
after(() => rmSync(TONE_DIR, { recursive: true, force: true }));
const TONE = join(TONE_DIR, "tone.wav");
function toneFile() {
  if (!existsSync(TONE)) {
    const made = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=1", "-c:a", "pcm_s16le", TONE]);
    assert.equal(made.error?.code, undefined, "ffmpeg: not found on PATH; these tests need it");
    assert.equal(made.status, 0, String(made.stderr));
  }
  return TONE;
}

function voiceFiles(root, stems) {
  mkdirSync(join(root, "public", "voice"), { recursive: true });
  for (const stem of stems) copyFileSync(toneFile(), join(root, "public", "voice", `${stem}.wav`));
}

async function rejectsWith(promise, message) {
  await assert.rejects(promise, (thrown) => {
    assert.ok(thrown instanceof io.Refusal, String(thrown));
    assert.equal(thrown.message, message);
    return true;
  });
}

// --- table reading -------------------------------------------------------------

test("readTables gives every data/*.json in code-unit order, each rebuilt as its file, with the parsed bytes", async (t) => {
  const root = reportProject(t);
  const { tables, bytes } = await io.readTables(root);
  assert.deepEqual(Object.keys(tables), ["monthly", "other", "q3-销售"]);
  for (const name of Object.keys(tables)) assert.deepEqual(tables[name], JSON.parse(readFileSync(join(root, "data", `${name}.json`), "utf8")), name);
  assert.deepEqual(Object.keys(bytes), ["data/monthly.json", "data/other.json", "data/q3-销售.json"]);
  for (const [path, value] of Object.entries(bytes)) assert.deepEqual(value, readFileSync(join(root, path)), path);
});

test("every table tableFrom accepts passes tableMapProblem, and an undefined xlsx accepts either kind of sheet", async (t) => {
  const box = await dataProject(t);
  box.put("q3 销售.csv", readFileSync(join(TEMPLATE, "tests", "fixtures", "data", "q3 销售.csv")));
  assert.equal((await box.data("q3 销售.csv")).code, 0);
  const written = JSON.parse(readFileSync(join(box.dataDir, "q3-销售.json"), "utf8"));
  const sheet = { ...structuredClone(written), source: { ...written.source, sheet: "Sheet1" } };
  for (const [table, xlsx] of [
    [written, false],
    [written, undefined],
    [TABLES.monthly, undefined],
    [TABLES.other, undefined],
    [sheet, true],
    [sheet, undefined],
  ]) {
    const rebuilt = data.tableFrom(table, xlsx);
    assert.deepEqual(rebuilt, table);
    assert.equal(data.tableMapProblem({ x: rebuilt }), undefined);
  }
  assert.equal(data.tableFrom(sheet, false), null);
  assert.equal(data.tableFrom(written, true), null);
});

test("TABLE_KEY matches the names kit data's tableName produces, up to its 40 code points", () => {
  for (const name of ["q3-销售", "sales-q3", `abcde${"𠀀".repeat(35)}`, "upper"]) assert.ok(data.TABLE_KEY.test(name), name);
  assert.equal(data.TABLE_KEY.test(`abcde${"𠀀".repeat(36)}`), false);
});

test("an absent data directory gives no tables", async (t) => {
  assert.deepEqual(await io.readTables(tempRoot(t)), { tables: {}, bytes: {} });
});

test("readTables refuses each broken data/ entry with its message", async (t) => {
  const table = structuredClone(TABLES.monthly);
  const short = structuredClone(table);
  short.rows[1].cells.pop();
  const yuan = structuredClone(table);
  yuan.rows[0].cells[0].unit = "元";
  const cases = [
    ["data as a symlink", (root) => symlinkSync(join(root, "elsewhere"), join(root, "data")), "data: is a symlink"],
    ["data as a file", (root) => writeFileSync(join(root, "data"), ""), "data: is not a directory"],
    ["Q3.json", (root) => writeFileSync(join(root, "data", "Q3.json"), tableFileBytes(table)), `data/Q3.json: ${NOT_TABLE_FILE}`],
    ["notes.txt", (root) => writeFileSync(join(root, "data", "notes.txt"), "notes"), `data/notes.txt: ${NOT_TABLE_FILE}`],
    ["x.json as a symlink", (root) => symlinkSync(join(root, "data", "monthly.json"), join(root, "data", "x.json")), "data/x.json: is a symlink"],
    ["x.json as a directory", (root) => mkdirSync(join(root, "data", "x.json")), "data/x.json: is not a regular file"],
    ["not JSON", (root) => writeFileSync(join(root, "data", "x.json"), "{"), `data/x.json: is not valid JSON; ${RERUN}`],
    ["version 2", (root) => writeFileSync(join(root, "data", "x.json"), '{"version": 2}'), `data/x.json: is not a version 1 table; ${RERUN}`],
    ["a short row", (root) => writeFileSync(join(root, "data", "x.json"), tableFileBytes(short)), `data/x.json: is not a version 1 table; ${RERUN}`],
    ["a 元 cell", (root) => writeFileSync(join(root, "data", "x.json"), tableFileBytes(yuan)), `data/x.json: is not a version 1 table; ${RERUN}`],
  ];
  for (const [name, plant, message] of cases) {
    const root = tempRoot(t);
    mkdirSync(join(root, "elsewhere"));
    if (name.startsWith("data as")) plant(root);
    else {
      writeFiles(root, [["data/monthly.json", tableFileBytes(table)]]);
      plant(root);
    }
    await rejectsWith(io.readTables(root), message);
  }
});

test("a writeAtomic partial under data/ is skipped", async (t) => {
  const root = reportProject(t);
  const before = await io.readTables(root);
  writeFileSync(join(root, "data", ".x.json.0123456789ab.partial"), "{");
  assert.deepEqual(await io.readTables(root), before);
});

test("the check, voice, voice-import and timeline read a report's tables from disk, and refuse a broken one", async (t) => {
  const root = reportProject(t);
  const checked = (options = {}) => runChecks(root, { reportKinds: REPORT_CANDIDATES, probe: async () => assert.fail("the probe must not run"), ...options });
  // The report has its pick (task 4.2); an empty pick table reaches the no-theme reason.
  assert.deepEqual((await checked({ picks: {} })).reasons, ["script: preset has no approved theme for report (limit report:theme approval)"]);
  writeFileSync(join(root, "data", "x.json"), "{");
  const broken = `data/x.json: is not valid JSON; ${RERUN}`;
  assert.deepEqual((await checked()).reasons, [broken]);
  for (const command of ["voice", "voice-import", "timeline"]) {
    assert.deepEqual(await kit([command], root, CANDIDATE_IO), { code: 1, out: "", err: `kit ${command}: ${broken}\n` }, command);
  }
});

test("tablesFor reads data/ only for a report text", async (t) => {
  const root = reportProject(t);
  writeFileSync(join(root, "data", "x.json"), "{");
  for (const text of [textOf(rawScript()), "{", '{"preset": "course"}']) assert.deepEqual(await io.tablesFor(root, text), { tables: {}, bytes: {} }, text);
  rmSync(join(root, "data", "x.json"));
  assert.deepEqual(await io.tablesFor(root, textOf(reportScript())), await io.readTables(root));
});

// --- referenced tables ---------------------------------------------------------------

// The fixture without the east item, its scene and the trend: a report
// that names no table.
const tableless = (edit = () => {}) =>
  reportScript((raw) => {
    raw.data.pop();
    raw.chapters[0].scenes.pop();
    raw.chapters[1].scenes[0] = { kind: "key-number", narration: [["去年{sales_ly}"]], content: { figure: "sales_ly", label: "去年同期" } };
    edit(raw);
  });
const addScene = (scene, edit = () => {}) =>
  tableless((raw) => {
    raw.chapters[1].scenes.push(scene);
    edit(raw);
  });

test("referencedTables names the tables the script names, sorted, without an unreferenced import", () => {
  assert.deepEqual(schema.referencedTables(reportScript()), ["monthly", "q3-销售"]);
  assert.deepEqual(schema.referencedTables(reportPlayback()), ["monthly", "q3-销售"]);
  assert.deepEqual(schema.referencedTables(reportPlayback(tableless())), []);
  const cases = [
    [{ kind: "table", narration: [["数量表"]], content: { table: "other", columns: ["数量"], rows: ["甲"], title: "数量" } }, ["other"]],
    [{ kind: "ranking", narration: [["地区排名"]], content: { series: { table: "q3-销售", column: "销售额" }, title: "排名" } }, ["q3-销售"]],
    [{ kind: "chart", narration: [["月度对比"]], content: { type: "bar", title: "对比", points: { table: "monthly", column: "销售额" } } }, ["monthly"]],
    // A series point's label is at most 6 code points (task 4.4), so
    // sales_ly is relabelled 去年同期.
    [{ kind: "trend", narration: [["两年对比"]], content: { type: "bar", series: ["sales", "sales_ly"], title: "对比" } }, [], (raw) => (raw.data[1].label = "去年同期")],
  ];
  for (const [scene, expected, relabel] of cases) assert.deepEqual(schema.referencedTables(reportPlayback(addScene(scene, relabel))), expected, scene.kind);
});

test("referencedTables gives [] for the explainer example and the check fixture", () => {
  assert.deepEqual(schema.referencedTables(validateScript(EXAMPLE).script), []);
  assert.deepEqual(schema.referencedTables(validateScript(textOf(rawScript())).script), []);
});

// --- expansion at the playback places ---------------------------------------------------

test("validateScript gives a report one expanded playback copy, equal to the script but for the report strings", () => {
  const result = validateScript(textOf(reportScript()), TABLES, REPORT);
  const expected = structuredClone(result.script);
  expected.chapters[0].scenes[0].narration[0] = ["销售额1260万元", "同比增长18%"];
  expected.chapters[1].scenes[0].narration[0] = ["华东630万元", "去年1068万元"];
  expected.summary.narration[0] = ["销售额1260万元"];
  expected.summary.content.points = ["销售额1260万元"];
  assert.deepEqual(result.playback, expected);
  assert.equal(result.script.chapters[0].scenes[0].narration[0][0], "销售额{sales}");
  // The items keep resolveData's null prototype (task 2.3).
  assert.equal(Object.getPrototypeOf(result.items), null);
  assert.equal(schema.playbackOf(result), result.playback);
  const explainer = validateScript(EXAMPLE);
  assert.equal(Object.hasOwn(explainer, "playback"), false);
  assert.equal(schema.playbackOf(explainer), explainer.script);
});

test("the playback copy's stems are the expanded texts', and layout and the scenes carry those texts", () => {
  const playback = reportPlayback();
  const laid = reportTimeline(playback);
  assert.equal(laid.totalFrames, 1964);
  assert.deepEqual(
    laid.scenes.map((scene) => scene.endFrame - scene.startFrame),
    [325, 502, 285, 502, 260, 90],
  );
  const stems = blockStems(playback);
  assert.ok(stems.every(({ text }) => !text.includes("{")));
  for (const entry of stems) assert.equal(entry.stem, stemOf(entry.scene, entry.sentence, entry.block, entry.text));
  const timeline = reportTimeline(playback);
  assert.deepEqual(
    timeline.scenes[1].sentences[0].blocks.map((block) => block.text),
    ["销售额1260万元", "同比增长18%"],
  );
  const scenes = explainerScenes(playback, timeline);
  assert.deepEqual(
    scenes[1].props.timing.sentences[0].blocks.map((block) => block.text),
    ["销售额1260万元", "同比增长18%"],
  );
});

test("kit voice reads the playback copy: the first chapter block is expanded, with the expanded text's stem", async (t) => {
  const root = reportProject(t);
  const result = await kit(["voice"], root, CANDIDATE_IO);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.err, "kit voice: 7 of 7 blocks need speech\n");
  const lines = result.out.trimEnd().split("\n");
  assert.equal(lines.length, 7);
  assert.equal(lines[1], `{"text":"销售额1260万元","filename":"${stemOf(2, 0, 0, "销售额1260万元")}.wav","voice":"","instructions":""}`);
  assert.notEqual(stemOf(2, 0, 0, "销售额1260万元"), "s2-0-0-6f01c1e1");
});

// Every report kind is timed since task 4.5, so kit timeline, which
// validates script.json first, can no longer reach this refusal; the
// playback copy of the fixture, its second chapter's key-number given a
// kind no schema holds after validation, still reaches layout's.
test("layout refuses a report kind without scene timing", () => {
  const playback = reportPlayback();
  playback.chapters[1].scenes[0].kind = "donut";
  const blocks = blockStems(playback).map((entry) => ({ ...entry, samples: REPORT_BLOCK_SAMPLES }));
  assert.throws(() => layout(playback, blocks), { name: "RangeError", message: "no scene timing for kind donut" });
});

// --- a changed value changes only the affected stems (acceptance 1) ---------------------------

const salesAt = (value) =>
  reportScript((raw) => {
    raw.data[0].value = value;
    raw.data[0].quote = `三季度销售额${value}万元`;
  });

// The indexes, in blockStems order, whose stems differ.
function changedStems(before, after) {
  assert.deepEqual(
    after.map((entry) => entry.stem.slice(0, -9)),
    before.map((entry) => entry.stem.slice(0, -9)),
  );
  return before.flatMap((entry, i) => (entry.stem === after[i].stem ? [] : [i]));
}

test("a changed value changes exactly the stems of the blocks that show it or a figure derived from it", () => {
  const before = blockStems(reportPlayback());
  const sales = blockStems(reportPlayback(salesAt("1300")));
  assert.deepEqual(changedStems(before, sales), [1, 2, 6]);
  assert.deepEqual(
    [1, 2, 6].map((i) => sales[i].text),
    ["销售额1300万元", "同比增长21.7%", "销售额1300万元"],
  );
  const q3 = structuredClone(TABLES["q3-销售"]);
  q3.rows[0].cells[0] = { value: 640, text: "640", unit: "" };
  const east = blockStems(reportPlayback(reportScript(), { ...TABLES, "q3-销售": q3 }));
  assert.deepEqual(changedStems(before, east), [4]);
  assert.equal(east[4].text, "华东640万元");
});

test("kit timeline after a changed value asks for exactly the new stems of the changed blocks", async (t) => {
  const root = reportProject(t);
  voiceFiles(root, blockStems(reportPlayback()).map((entry) => entry.stem));
  writeFileSync(join(root, "script.json"), textOf(salesAt("1300")));
  // The user's request states the new value (issue #1022).
  writeFileSync(join(root, "request.txt"), REQUEST_TEXT.replace("1,260", "1,300"));
  const after = blockStems(reportPlayback(salesAt("1300")));
  const stale = (where, i) => `kit timeline: ${where}: stale: its text, voice or instructions changed, needs ${after[i].stem}.wav`;
  const result = await kit(["timeline"], root, CANDIDATE_IO);
  assert.equal(result.code, 1);
  assert.equal(
    result.err,
    [
      stale(`${CH1}, sentence 1 block 1`, 1),
      stale(`${CH1}, sentence 1 block 2`, 2),
      stale("summary, sentence 1 block 1", 6),
      "kit timeline: run node bin/kit.mjs voice, then voice-import",
      "",
    ].join("\n"),
  );
});

// Issue #1012: the trend over monthly draws its row labels, so a line
// break in one is refused before any stem is read.
test("kit timeline refuses a report whose trend draws a table row label holding a line break, naming its path", async (t) => {
  const monthly = structuredClone(TABLES.monthly);
  monthly.rows[1].label = "8\n月";
  const root = reportProject(t, reportScript(), { ...TABLES, monthly });
  voiceFiles(root, blockStems(reportPlayback()).map((entry) => entry.stem));
  assert.deepEqual(await kit(["timeline"], root, CANDIDATE_IO), {
    code: 1,
    out: "",
    err:
      "kit timeline: script.json is invalid\n" +
      "  chapter 1 业绩, scene 2 (trend): content.series[1] label 8\\n月 holds a control character (limit no control characters)\n",
  });
});

// --- the explainer keeps its stems (acceptance 3) ---------------------------------------------

// An explainer project at root holding script.json only.
function explainerProject(t, edit = () => {}) {
  const root = tempRoot(t);
  const raw = rawScript();
  edit(raw);
  writeFileSync(join(root, "script.json"), textOf(raw));
  return root;
}

test("kit voice on an explainer whose hook block is {x} prints it with the golden's stem", async (t) => {
  const root = explainerProject(t, (raw) => (raw.hook.narration[0][0] = "{x}"));
  const result = await kit(["voice"], root);
  assert.equal(result.code, 0, result.err);
  const [first] = result.out.split("\n");
  assert.deepEqual(JSON.parse(first), { text: "{x}", filename: `${GOLDEN.cases["literal-braces"].stems[0].stem}.wav`, voice: "", instructions: "" });
});

test("an explainer with a malformed data/x.json beside it runs voice, timeline and the check's stage 1 as without it", async (t) => {
  const root = explainerProject(t);
  const outcomes = async () => {
    const log = [];
    const checked = await runChecks(root, { log: (line) => log.push(line) });
    return { voice: await kit(["voice"], root), timeline: await kit(["timeline"], root), checked, log };
  };
  const without = await outcomes();
  assert.deepEqual(without.log, ["check: stage 1 schema", "check: stage 2 timeline"]);
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data", "x.json"), "{");
  assert.deepEqual(await outcomes(), without);
});

// --- drawn data ---------------------------------------------------------------------------

const labelVariant = (edit = () => {}) =>
  reportScript((raw) => {
    raw.data[1].label = "{sales_ly}";
    edit(raw);
  });

test("playbackProps gives a report script, items and tables, with expanded item labels", () => {
  const props = schema.playbackProps(validateScript(textOf(labelVariant()), TABLES, REPORT), TABLES);
  assert.deepEqual(Object.keys(props), ["script", "items", "tables"]);
  assert.equal(props.items.sales_ly.label, "1068万元");
  assert.equal(props.script.data[1].label, "1068万元");
  assert.equal(props.tables, TABLES);
});

test("playbackProps gives an explainer exactly its script", () => {
  const result = validateScript(EXAMPLE);
  assert.deepEqual(schema.playbackProps(result, {}), { script: result.script });
});

test("a series point built from an item carries the expanded label", () => {
  const ranking = { kind: "ranking", narration: [["排名"]], content: { series: ["sales", "sales_ly", "east"], title: "排名" } };
  const result = validateScript(textOf(labelVariant((raw) => raw.chapters[1].scenes.push(ranking))), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const { points } = data.resolveSeries(ranking.content.series, result.items, TABLES, { min: 3, max: 8 });
  assert.deepEqual(
    points.map((point) => point.label),
    ["三季度销售额", "1068万元", "华东销售额"],
  );
});

test("the composition props suffice to draw the trend's points", () => {
  const result = validateScript(textOf(reportScript()), TABLES, REPORT);
  const props = schema.playbackProps(result, TABLES);
  const { series } = props.script.chapters[0].scenes[1].content;
  const { points } = data.resolveSeries(series, props.items, props.tables, { min: 2, max: 8 });
  assert.deepEqual(
    points.map(({ label, text }) => [label, text]),
    [
      ["7月", "400"],
      ["8月", "420"],
      ["9月", "440"],
    ],
  );
});

// --- the seam -----------------------------------------------------------------------------

const binSource = (name) => readFileSync(join(TEMPLATE, "bin", name), "utf8");

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

test("no production entry passes reportKinds, and nothing reads it from the environment or src/", () => {
  const main = binSource("kit.mjs").split("if (import.meta.main) {")[1];
  const ioKeys = [...main.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(ioKeys, ["root", "videosRoot", "filesRoot", "readerTimeoutMs", "stdout", "stderr"]);
  assert.ok(binSource("check.mjs").includes("await runChecks(root, { log })"));
  assert.ok(binSource("render.mjs").includes("await runRender(process.cwd(), { token, log })"));
  for (const path of filesUnder(join(TEMPLATE, "src"))) assert.equal(readFileSync(path, "utf8").includes("reportKinds"), false, path);
  for (const name of readdirSync(join(TEMPLATE, "bin"))) {
    for (const line of binSource(name).split("\n").filter((text) => text.includes("process.env"))) assert.equal(line.includes("reportKinds"), false, `${name}: ${line}`);
  }
});

// The theme pick seam (task 4.2): only tests pass picks to runChecks.
test("no production entry passes picks, and nothing reads it from the environment", () => {
  assert.ok(binSource("check.mjs").includes("await runChecks(root, { log })"));
  assert.match(readFileSync(join(TEMPLATE, "src", "kit", "render", "Explainer.tsx"), "utf8"), /themeFor\(\(script\.preset as string \| undefined\) \?\? DEFAULT_PRESET\)/);
  for (const name of readdirSync(join(TEMPLATE, "bin"))) {
    for (const line of binSource(name).split("\n").filter((text) => text.includes("process.env"))) assert.equal(line.includes("picks"), false, `${name}: ${line}`);
  }
});

test("script.json cannot set the kind set", async (t) => {
  const root = reportProject(t, reportScript((raw) => (raw.reportKinds = ["cover", "key-number", "summary", "end-card"])));
  // A kind set without a body kind: the script's own set would be usable.
  assert.deepEqual(await kit(["voice"], root, { reportKinds: ["cover", "summary", "end-card"] }), {
    code: 1,
    out: "",
    err: `kit voice: script.json is invalid\n  script: preset report is not approved yet (limit ${NOT_APPROVED_LIMIT})\n`,
  });
  assert.deepEqual(await kit(["voice"], root, CANDIDATE_IO), {
    code: 1,
    out: "",
    err: "kit voice: script.json is invalid\n  script: reportKinds is not allowed (limit unknown key)\n",
  });
});

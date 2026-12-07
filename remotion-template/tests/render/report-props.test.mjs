// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The report form of the KeyNumber and Chart props (task 4.1) in a real
// headless shell. Runs only inside the workspace image, from a project root
// whose node_modules link reaches /opt/remotion-template/node_modules, one
// test file after another:
//   node --test --test-concurrency=1 "tests/render/*.test.mjs"
// or alone:
//   node --test tests/render/report-props.test.mjs
// CI's tests/*.test.mjs glob does not match this file.
//
// Everything runs in a scratch copy of the template with no public/, so the
// image comes from the tracked gallery/public. Every probe goes through the
// kit entry src/kit/index.ts, as the eight-point probe of
// tests/render/scenes.test.mjs does, with props {content, image, timing,
// theme: themes.light}; a frame inside the entrance is probed by giving a
// target `entranceFrames: k`, whose entrance-end frame is then k (the scene's
// own entrance does not read it). Stills render the kit entry's KitProbe
// over one target and are read back through ffmpeg. Five independent steps,
// each started by the first test that needs it, and a sixth, the kit bundle,
// which the two still steps share (each still renders in its own step and
// browser). The geometry test (pure) and the timings test need no step.
// The steps:
//   - key-number probe (red): the report key-number at frames 0, 1, ⌊E/2⌋,
//     E − 1 and E, and with a 12-code-point display without and with an
//     image;
//   - chart probe (red): report bars, the line beside an image and the line
//     without one, at 12 code points, and the 0-based report bars;
//   - report still (red): the 0-based report bars on their last frame;
//   - explainer probe and explainer still (characterization, green at
//     9f727af too): the explainer key-number wan sample's count-up and the
//     0-based explainer bars. They stay apart from the red targets because
//     at 9f727af a {display, label} key-number throws and fails its whole
//     probe() call.
// Expected values come from the fixture: the displays and labels below, the
// boxes of src/kit/scenes/boxes.ts, the theme's sizes, spacing and brand
// colours, HANG of src/kit/text.ts (a Lines box is maxWidth + HANG em), the
// value box of 12 em for a report and 8 em for an explainer (so the bar
// track starts at 504 and is 624 or 816 px long), and the probe's 0.5 px
// horizontal tolerance. Channel tolerance ±6, as scenes.test.mjs.
//
// Task 4.2 (stage 1) adds two red steps of its own, apart from the others:
//   - report seam probe: the report fixture's key-number, its props built by
//     explainerScenes from the script, its timeline and the items
//     validateScript resolved (the item displays 12345元), at frames 0,
//     ⌊E/2⌋ and E;
//   - cover probe: Cover through the kit registry in each report theme
//     candidate, at its entrance end and pre-exit frames.
//
// Task 4.4 (stage 2) adds a red probe and still of its own: the report
// fixture's trend, a line over {table: "monthly", column: "销售额"}, its
// props built by explainerScenes from the script, its timeline, items and
// tables, rendered through the kit registry (not the gallery entry) in the
// report's theme (themeFor("report")). Its pre-exit probe frame and its
// still are the same last frame. The pixel helpers come from
// tests/render/pixels.mjs, shared with tests/render/scenes.test.mjs.
//
// Task 4.5 (stage 2) adds a red probe of its own: the report fixture with
// the example's table scene (examples/report/script.json) after its second
// chapter's key-number, read over the fixture's q3-销售 table instead of
// 三季度销售, its props built by explainerScenes and rendered through the
// kit registry (not the gallery entry) in the report's theme. Expected
// values come from the fixture's q3-销售 rows (华东 630, 93%; 华南 250,
// 87.5%; 华北 180, 78.0%) and the grid of c + 1 equal columns of
// 1728 / (c + 1) px from x 96, the row-label column first.
//
// Task 4.6 (stage 2) adds a probe of its own: the report fixture with
// comparison, concept-card, process-steps and timeline in a third chapter
// and an image-callouts over sample.png (served from gallery/public) in its
// second, each with a placeholder in its text. It is validated with the
// production kind set (no reportKinds), so it is red at the candidate head
// at validation; its props are built by explainerScenes and rendered
// through the kit registry (not the gallery entry) in the report's theme.
// The registry's entries for the five are the explainer map's, unchanged
// since 9002c7c, so the render half characterizes them. Expected values
// come from the fixture's items (sales 1260万元, sales_ly 1068万元,
// sales_growth 18%, east 630万元 from q3-销售): every text field is marked
// with its expanded text verbatim, and no { reaches the screen.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { openBrowser, renderStill, selectComposition } from "@remotion/renderer";
import { explainerScenes } from "../../bin/explainer-scenes.mjs";
import { probe, violations } from "../../bin/probe.mjs";
import { ENTRANCE_FRAMES } from "../../bin/scene-timing.mjs";
import { validateScript } from "../../bin/script-schema.mjs";
import { candidates } from "../../src/kit/gallery/catalog.ts";
import { PRESETS } from "../../src/kit/presets.ts";
import { IMAGE_BOX, TEXT_BOX } from "../../src/kit/scenes/boxes.ts";
import { HANG, wrapLines } from "../../src/kit/text.ts";
import { themeFor, themes } from "../../src/kit/theme.ts";
import { REPORT, TABLES, reportScript, reportTimeline } from "../fixtures/report/fixture.mjs";
import { nearHex as near, rgb, strokes } from "./pixels.mjs";

const TEMPLATE = fileURLToPath(new URL("../..", import.meta.url));
const THEME = themes.light;
const TOLERANCE = { x: 0.5, y: 1 };
const IMAGE = "sample.png";
const E = ENTRANCE_FRAMES["key-number"];
const CHART_E = ENTRANCE_FRAMES.chart;

const sample = (kind, id) => candidates.find((c) => c.kind === kind).samples.find((s) => s.id === id);
const WAN = sample("key-number", "wan");
const CHART_TIMING = sample("chart", "max").timing;
const KEY_TIMING = WAN.timing;

// --- geometry, from the theme and the boxes -----------------------------------

const { sizes } = THEME.type;
const { spacing } = THEME;
// A Lines box `em` wide at `size`, in px.
const boxPx = (em, size) => (em + HANG) * sizes[size];
// Chart.tsx's label box and value boxes (explainer and report), in em.
const LABEL_EM = 6;
const VALUE_EM = { explainer: 8, report: 12 };
// Bars without an image fill TEXT_BOX at body: label, gap, track, gap, value.
const X0 = TEXT_BOX.left + boxPx(LABEL_EM, "body") + spacing[2];
const trackOf = (valueEm) => TEXT_BOX.width - boxPx(LABEL_EM, "body") - boxPx(valueEm, "body") - 2 * spacing[2];
const TRACK = { explainer: trackOf(VALUE_EM.explainer), report: trackOf(VALUE_EM.report) };

// --- props ---------------------------------------------------------------------

const codePoints = (text) => Array.from(text).length;
const keyProps = (content, image = null) => ({ content, image, timing: KEY_TIMING, theme: THEME });
const chartProps = (content, image = null) => ({ content, image, timing: CHART_TIMING, theme: THEME });

const KEY_DISPLAY = { display: "12345元", label: "销售额" };
const KEY_TWELVE = { display: "-1234567.8万元", label: "年度净利润" };

// Eight 12-code-point displays, one negative, with labels of at most 6 code
// points; every display, label and title is distinct.
const TWELVE = [
  ["华东区", 98765432.1, "98765432.1万元"],
  ["华南区", -1234567.8, "-1234567.8万元"],
  ["华北区", 12345678.9, "12345678.9万元"],
  ["华中区", 1234567890, "1234567890万元"],
  ["西南区", 87654321.5, "87654321.5万元"],
  ["西北区", 7654321.09, "7654321.09万元"],
  ["东北区", 6543210.98, "6543210.98万元"],
  ["港澳区", 5432109.87, "5432109.87万元"],
].map(([label, value, display]) => ({ label, value, display }));
// Eight 8-code-point displays with the labels 1月 to 8月.
const EIGHT = [1234.5, 2345.6, 3456.7, 4567.8, 5678.9, 6789.1, 7891.2, 8912.3].map((v, i) => ({
  label: `${i + 1}月`,
  value: v * 1e4,
  display: `${v}万元`,
}));
const AXIS = [
  ["华东", 100, "100万元"],
  ["华南", 90, "90万元"],
  ["华北", 50, "50万元"],
].map(([label, value, display]) => ({ label, value, display }));
const EXPLAINER_AXIS = [
  ["甲", 100],
  ["乙", 90],
  ["丙", 50],
].map(([label, value]) => ({ label, value }));

const chart = (type, title, points) => ({ type, title, points });
const target = (id, scene, props, { durationInFrames, entranceFrames }) => ({
  id,
  scene,
  props,
  durationInFrames,
  entranceFrames,
  exitFrame: durationInFrames,
});

// The key-number display at each entrance frame: frame k is the entrance-end
// probe frame of the target given entranceFrames k.
const DISPLAY_FRAMES = [...new Set([0, 1, Math.floor(E / 2), E - 1, E])];
const displayId = (k) => `key-number-display-${k}`;
const KEY_TARGETS = [
  ...DISPLAY_FRAMES.map((k) => target(displayId(k), "key-number", keyProps(KEY_DISPLAY), { durationInFrames: KEY_TIMING.durationInFrames, entranceFrames: k })),
  target("key-number-12", "key-number", keyProps(KEY_TWELVE), { durationInFrames: KEY_TIMING.durationInFrames, entranceFrames: E }),
  target("key-number-12-image", "key-number", keyProps(KEY_TWELVE, IMAGE), { durationInFrames: KEY_TIMING.durationInFrames, entranceFrames: E }),
];
const chartTarget = (id, content, image = null) => target(id, "chart", chartProps(content, image), { durationInFrames: CHART_TIMING.durationInFrames, entranceFrames: CHART_E });
const CHART_TARGETS = {
  bars: chartTarget("bars-12", chart("bar", "各区销售额", TWELVE)),
  barsImage: chartTarget("bars-12-image", chart("bar", "各区销售额", TWELVE), IMAGE),
  stacked: chartTarget("line-12-image", chart("line", "各区销售额", TWELVE), IMAGE),
  across6: chartTarget("line-12-6-points", chart("line", "各区销售额", TWELVE.slice(0, 6))),
  across8: chartTarget("line-8-8-points", chart("line", "月度销售额", EIGHT)),
  axis: chartTarget("bars-axis-report", chart("bar", "三区销售额", AXIS)),
};
const EXPLAINER_TARGETS = {
  wanMid: target("wan-mid", "key-number", keyProps(WAN.content), { durationInFrames: KEY_TIMING.durationInFrames, entranceFrames: Math.floor(E / 2) }),
  wanEnd: target("wan-end", "key-number", keyProps(WAN.content), { durationInFrames: KEY_TIMING.durationInFrames, entranceFrames: E }),
  axis: chartTarget("bars-axis-explainer", chart("bar", "三地对比", EXPLAINER_AXIS)),
};

// The report fixture with its first key-number on an item displaying
// 12345元, labelled 销售额 (sales_ly in 元 keeps the growth in one unit),
// and that scene as explainerScenes gives it.
const REPORT_12345 = reportScript((raw) => {
  raw.data[0] = { id: "sales", label: "销售额", unit: "元", value: "12345", quote: "销售额12345元" };
  raw.data[1] = { id: "sales_ly", label: "去年同期销售额", unit: "元", value: "10000", quote: "去年同期10000元" };
  raw.chapters[0].scenes[0].content.label = "销售额";
});
function seamScene() {
  const result = validateScript(JSON.stringify(REPORT_12345), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const scene = explainerScenes(result.playback, reportTimeline(result.playback), result.items, TABLES).find(({ kind }) => kind === "key-number");
  assert.ok(scene, "the report fixture has no key-number");
  return scene;
}
const SEAM_FRAMES = [...new Set([0, Math.floor(E / 2), E])];
const seamId = (k) => `report-seam-${k}`;

const COVER = { title: "销售部第三季度工作汇报", subject: "销售部", period: "2026年第三季度" };
const COVER_E = ENTRANCE_FRAMES.cover;
const coverId = (theme) => `cover-${theme}`;
const REPORT_THEMES = PRESETS.report.themeCandidates;

// The report fixture's trend, a line over the monthly table's 销售额
// column, as explainerScenes gives it, and its probe target in the
// report's theme through the kit registry.
const REPORT_THEME = themeFor("report");
const TREND = { title: "月度走势", labels: ["7月", "8月", "9月"], displays: ["400", "420", "440"] };
function trendTarget() {
  const result = validateScript(JSON.stringify(reportScript()), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const scene = explainerScenes(result.playback, reportTimeline(result.playback), result.items, TABLES).find(({ kind }) => kind === "trend");
  assert.ok(scene, "the report fixture has no trend");
  return target("report-trend-monthly", scene.kind, { ...scene.props, theme: REPORT_THEME }, { durationInFrames: scene.durationInFrames, entranceFrames: ENTRANCE_FRAMES.trend });
}

// The example's table scene over the fixture's q3-销售 table, as
// explainerScenes gives it, and its probe target in the report's theme
// through the kit registry.
const EXAMPLE_TABLE = { table: "三季度销售", columns: ["销售额", "完成率"], rows: ["华东", "华南", "华北"], title: "区域明细（销售额万元）" };
const TABLE = {
  title: EXAMPLE_TABLE.title,
  labelHeader: "地区",
  columns: EXAMPLE_TABLE.columns,
  rows: [
    { label: "华东", cells: ["630", "93%"] },
    { label: "华南", cells: ["250", "87.5%"] },
    { label: "华北", cells: ["180", "78.0%"] },
  ],
};
function tableTarget() {
  const example = JSON.parse(readFileSync(join(TEMPLATE, "examples", "report", "script.json"), "utf8"));
  const scene = example.chapters.flatMap((chapter) => chapter.scenes).find(({ kind }) => kind === "table");
  assert.ok(scene, "examples/report/script.json has no table");
  assert.deepEqual(scene.content, EXAMPLE_TABLE);
  const raw = reportScript((r) => r.chapters[1].scenes.push({ ...scene, content: { ...scene.content, table: "q3-销售" } }));
  const result = validateScript(JSON.stringify(raw), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const table = explainerScenes(result.playback, reportTimeline(result.playback), result.items, TABLES).find(({ kind }) => kind === "table");
  assert.ok(table, "the report fixture has no table");
  return target("report-table-q3", table.kind, { ...table.props, theme: REPORT_THEME }, { durationInFrames: table.durationInFrames, entranceFrames: ENTRANCE_FRAMES.table });
}

// Batch E's five kinds in the report fixture, each scene's text with
// placeholders, and the expanded text of each field, written out from the
// fixture's item displays.
const BATCH_E_SCENES = {
  comparison: {
    narration: "区域对比",
    content: { left: { title: "华东", points: ["销售{east}", "增长稳定"] }, right: { title: "全国", points: ["销售{sales}", "去年{sales_ly}"] } },
    shown: ["华东", "销售630万元", "增长稳定", "全国", "销售1260万元", "去年1068万元"],
  },
  "concept-card": {
    narration: "增长动因",
    content: { kicker: "动因", title: "同比增长{sales_growth}", points: ["销售额{sales}", "华东{east}"], conclusion: "继续保持" },
    shown: ["动因", "同比增长18%", "销售额1260万元", "华东630万元", "继续保持"],
  },
  "process-steps": {
    narration: "回款流程",
    content: { steps: [{ label: "签约", detail: "金额{sales}" }, { label: "回款", detail: "华东{east}" }] },
    shown: ["签约", "金额1260万元", "回款", "华东630万元"],
  },
  timeline: {
    narration: "季度节点",
    content: { events: [{ year: "7月", label: "华东{east}" }, { year: "9月", label: "全年{sales}", detail: "去年{sales_ly}" }] },
    shown: ["7月", "华东630万元", "9月", "全年1260万元", "去年1068万元"],
  },
  "image-callouts": {
    narration: "门店分布",
    image: IMAGE,
    content: { callouts: [{ x: 0.3, y: 0.4, label: "华东{east}" }, { x: 0.7, y: 0.6, label: "重点区域" }] },
    shown: ["华东630万元", "重点区域"],
  },
};
const BATCH_E_KINDS = Object.keys(BATCH_E_SCENES);
const batchEScene = (kind) => {
  const { narration, image, content } = BATCH_E_SCENES[kind];
  return { kind, narration: [[narration]], ...(image === undefined ? {} : { image }), content };
};

// The batch E fixture validated with the production kind set, and its
// five scenes' probe targets in the report's theme through the kit
// registry.
function batchETargets() {
  const raw = reportScript((r) => {
    r.chapters[1].scenes.push(batchEScene("image-callouts"));
    r.chapters.push({ name: "专题", scenes: ["comparison", "concept-card", "process-steps", "timeline"].map(batchEScene) });
  });
  const result = validateScript(JSON.stringify(raw), TABLES);
  assert.equal(result.ok, true, `the production kind set refuses the batch E fixture: ${JSON.stringify(result.errors)}`);
  const scenes = explainerScenes(result.playback, reportTimeline(result.playback), result.items, TABLES);
  return BATCH_E_KINDS.map((kind) => {
    const scene = scenes.find((s) => s.kind === kind);
    assert.ok(scene, `the batch E fixture has no ${kind}`);
    return target(`report-batch-e-${kind}`, scene.kind, { ...scene.props, theme: REPORT_THEME }, { durationInFrames: scene.durationInFrames, entranceFrames: ENTRANCE_FRAMES[kind] });
  });
}

// --- steps ---------------------------------------------------------------------

const timings = {};
let root;

async function step(name, run) {
  const started = Date.now();
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  } finally {
    timings[name] = Date.now() - started;
  }
}

// A step that runs once, when a test first asks for it.
function once(name, run) {
  let started = null;
  return async () => {
    started ??= step(name, run);
    const outcome = await started;
    if (outcome.error) throw outcome.error;
    return outcome.value;
  };
}

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "report-props-render-")));
  for (const part of ["src", "bin", "gallery"]) cpSync(join(TEMPLATE, part), join(root, part), { recursive: true });
  for (const name of ["package.json", "tsconfig.json", "remotion.config.ts"]) copyFileSync(join(TEMPLATE, name), join(root, name));
  symlinkSync(realpathSync(join(TEMPLATE, "node_modules")), join(root, "node_modules"));
  assert.equal(existsSync(join(root, "public")), false, "the scratch project has no public/");
});

after(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

const ENTRY = () => join(root, "src", "kit", "index.ts");
const GALLERY_PUBLIC = () => join(root, "gallery", "public");
const probeKit = (targets) => probe({ entryPoint: ENTRY(), targets, publicDir: GALLERY_PUBLIC() });

const keyProbed = once("key-number probe", () => probeKit(KEY_TARGETS));
const chartProbed = once("chart probe", () => probeKit(Object.values(CHART_TARGETS)));
const explainerProbed = once("explainer probe", () => probeKit(Object.values(EXPLAINER_TARGETS)));
const seamProbed = once("report seam probe", () => {
  const scene = seamScene();
  return probeKit(
    SEAM_FRAMES.map((k) =>
      target(seamId(k), scene.kind, { ...scene.props, theme: THEME }, { durationInFrames: scene.durationInFrames, entranceFrames: k }),
    ),
  );
});
const coverProbed = once("cover probe", () => {
  assert.deepEqual(REPORT_THEMES, ["report-light"], `report theme candidates: ${JSON.stringify(REPORT_THEMES)}`);
  return probeKit(
    REPORT_THEMES.map((name) =>
      target(coverId(name), "cover", { content: COVER, image: null, timing: KEY_TIMING, theme: themes[name] }, { durationInFrames: KEY_TIMING.durationInFrames, entranceFrames: COVER_E }),
    ),
  );
});

const trendProbed = once("trend probe", () => probeKit([trendTarget()]));
const tableProbed = once("table probe", () => probeKit([tableTarget()]));
const batchEProbed = once("batch E probe", () => probeKit(batchETargets()));

const kitBundle = once("kit bundle", () =>
  bundle({ entryPoint: ENTRY(), outDir: join(root, "bundles", "kit"), enableCaching: false, publicDir: GALLERY_PUBLIC(), symlinkPublicDir: true }),
);

// A still of `t`'s last frame through the kit entry's KitProbe.
async function lastFrame(t) {
  const serveUrl = await kitBundle();
  const out = join(root, "stills");
  mkdirSync(out, { recursive: true });
  const inputProps = { targets: [{ scene: t.scene, props: t.props, durationInFrames: t.durationInFrames }] };
  const browser = await openBrowser("chrome");
  try {
    const composition = await selectComposition({ serveUrl, id: "KitProbe", inputProps, puppeteerInstance: browser, logLevel: "error" });
    const output = join(out, `${t.id}.png`);
    await renderStill({ composition, serveUrl, output, frame: t.durationInFrames - 1, inputProps, puppeteerInstance: browser, logLevel: "error" });
    return output;
  } finally {
    await browser.close({ silent: true });
  }
}

const reportStill = once("report still", () => lastFrame(CHART_TARGETS.axis));
const explainerStill = once("explainer still", () => lastFrame(EXPLAINER_TARGETS.axis));
const trendStill = once("trend still", () => lastFrame(trendTarget()));

// --- probe helpers -------------------------------------------------------------

const isInside = (path, ancestor) => path === ancestor || path.startsWith(`${ancestor}>`);

function inside(glyph, box) {
  return (
    glyph.x >= box.left - TOLERANCE.x &&
    glyph.x + glyph.width <= box.left + box.width + TOLERANCE.x &&
    glyph.y >= box.top - TOLERANCE.y &&
    glyph.y + glyph.height <= box.top + box.height + TOLERANCE.y
  );
}

const framesOf = (result, id) => {
  const frames = result.frames.filter((frame) => frame.target === id);
  assert.equal(frames.length, 3, `${id}: ${frames.length} probe frames`);
  return frames;
};
const frameOf = (result, id, role) => framesOf(result, id).find((frame) => frame.role === role);
const inputsOf = (frame) => frame.marked.map(({ input }) => input).sort();
// The text records inside the one mark whose input is `input`.
function recordsOf(frame, input) {
  const marks = frame.marked.filter((mark) => mark.input === input);
  assert.equal(marks.length, 1, `${frame.target} ${frame.role}: ${marks.length} marks for ${JSON.stringify(input)} in ${JSON.stringify(inputsOf(frame))}`);
  const records = frame.texts.filter((record) => isInside(record.path, marks[0].path));
  assert.ok(records.length > 0, `${frame.target} ${frame.role}: ${JSON.stringify(input)} has no text record`);
  return records;
}
const linesOf = (frame, input) => recordsOf(frame, input).flatMap((record) => record.lines);

// Every probe rule holds and every marked text lies inside `box`, in every
// probe frame of `id`.
function assertClean(result, id, box, t) {
  const found = violations({ ...result, frames: framesOf(result, id) }, THEME);
  t.diagnostic(`${id} violations: ${JSON.stringify(found)}`);
  assert.deepEqual(found, [], id);
  for (const frame of framesOf(result, id)) {
    assert.ok(frame.marked.length > 0, `${id} ${frame.role}: no marked text`);
    for (const mark of frame.marked) {
      const records = frame.texts.filter((record) => isInside(record.path, mark.path));
      assert.ok(records.length > 0, `${id} ${frame.role}: "${mark.input}" has no text record`);
      for (const record of records) {
        assert.ok(inside(record.glyphBox, box), `${id} ${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside ${JSON.stringify(box)}`);
      }
    }
  }
}

// --- pixel helpers ---------------------------------------------------------------

const pixel = (path, x, y) => [...rgb(path, `1:1:${x}:${y}`)];

// The bar checks of the fixture on a still of three bars (100, 90 and 50 of
// a largest 100) whose track starts at X0 and is `track` px long: each row's
// centre is its label's glyph box centre at the last frame; 4 px inside the
// bar's end shows the bar's colour, 4 px past it (for 90 and 50) the track's,
// and X0 + 4 the bar's colour on every row.
function assertBars(still, lastProbe, points, track) {
  const { accent, dim, surface2 } = THEME.brand;
  const largest = Math.max(...points.map((p) => p.value));
  for (const [i, point] of points.entries()) {
    const label = recordsOf(lastProbe, point.label);
    assert.equal(label.length, 1, `${point.label}: ${label.length} records`);
    const g = label[0].glyphBox;
    const y = Math.round(g.y + g.height / 2);
    const colour = i === 0 ? accent : dim;
    const end = X0 + (track * point.value) / largest;
    const checks = [
      ["4 px inside the end", Math.floor(end - 4), colour],
      ["X0 + 4", X0 + 4, colour],
      ...(point.value === largest ? [] : [["4 px past the end", Math.ceil(end + 4), surface2]]),
    ];
    for (const [where, x, expected] of checks) {
      const shown = pixel(still, x, y);
      assert.ok(near(shown, expected), `${point.label} (${point.value}) ${where}, (${x}, ${y}) with the bar ending at ${end}: ${JSON.stringify(shown)} is not ${expected}`);
    }
  }
}

// --- geometry --------------------------------------------------------------------

test("geometry: the fixture's numbers follow from the theme and boxes (x0 504, report track 624, explainer track 816)", () => {
  assert.equal(X0, 96 + 384 + 24);
  assert.equal(X0, 504);
  assert.equal(TRACK.report, 624);
  assert.equal(TRACK.explainer, 816);
  assert.equal(TRACK.explainer, 1728 - 384 - 480 - 48);
  for (const p of TWELVE) assert.equal(codePoints(p.display), 12, p.display);
  assert.equal(codePoints(KEY_TWELVE.display), 12);
  for (const p of EIGHT) assert.equal(codePoints(p.display), 8, p.display);
  for (const p of [...TWELVE, ...EIGHT, ...AXIS]) assert.ok(codePoints(p.label) <= LABEL_EM, p.label);
  assert.ok(TWELVE.some((p) => p.value < 0), "one 12-code-point display is negative");
});

// --- red: the report key-number --------------------------------------------------

test("key-number display: at frames 0, 1, ⌊E/2⌋, E − 1 and E the number line marks 12345元 and nothing else but the label", async (t) => {
  const result = await keyProbed();
  assert.deepEqual(DISPLAY_FRAMES, [0, 1, Math.floor(E / 2), E - 1, E]);
  for (const k of DISPLAY_FRAMES) {
    const frame = frameOf(result, displayId(k), "entrance-end");
    assert.equal(frame.frame, k, `${displayId(k)}: entrance-end frame`);
    t.diagnostic(`frame ${k}: ${JSON.stringify(frame.marked)}`);
    assert.deepEqual(inputsOf(frame), [KEY_DISPLAY.display, KEY_DISPLAY.label].sort(), `frame ${k}`);
    const number = frame.marked.find((mark) => mark.input === KEY_DISPLAY.display);
    assert.equal(number.rendered, KEY_DISPLAY.display, `frame ${k}: rendered`);
    for (const forbidden of ["1.2万", "元"]) assert.ok(!frame.marked.some((mark) => mark.input === forbidden), `frame ${k} marks ${forbidden}`);
  }
});

test("key-number display: -1234567.8万元 keeps every probe rule, stays inside its text box and draws on one line, without and with an image", async (t) => {
  const result = await keyProbed();
  for (const [id, box] of [["key-number-12", TEXT_BOX], ["key-number-12-image", IMAGE_BOX.text]]) {
    assertClean(result, id, box, t);
    for (const frame of framesOf(result, id)) {
      assert.deepEqual(inputsOf(frame), [KEY_TWELVE.display, KEY_TWELVE.label].sort(), `${id} ${frame.role}`);
      assert.deepEqual(linesOf(frame, KEY_TWELVE.display), [KEY_TWELVE.display], `${id} ${frame.role}`);
    }
  }
});

// --- red: report charts ----------------------------------------------------------

// Every report point's marked value is its display, every one is present,
// and the title row marks no unit: the marked inputs are exactly the title,
// the labels and the displays.
test("chart display: every report point's marked value is its display, every one is present, and the title row marks no unit", async () => {
  const result = await chartProbed();
  for (const ct of Object.values(CHART_TARGETS)) {
    const { title, points } = ct.props.content;
    assert.equal(ct.props.content.unit, undefined, `${ct.id}: report props leave the unit out`);
    const expected = [title, ...points.flatMap((p) => [p.label, p.display])].sort();
    for (const frame of framesOf(result, ct.id)) assert.deepEqual(inputsOf(frame), expected, `${ct.id} ${frame.role}`);
  }
});

test("chart display: bars of 8 twelve-code-point displays keep every probe rule, stay inside the text box and draw each display on one line, without and with an image", async (t) => {
  const result = await chartProbed();
  for (const [ct, box] of [[CHART_TARGETS.bars, TEXT_BOX], [CHART_TARGETS.barsImage, IMAGE_BOX.text]]) {
    assertClean(result, ct.id, box, t);
    for (const frame of framesOf(result, ct.id)) {
      for (const p of ct.props.content.points) assert.deepEqual(linesOf(frame, p.display), [p.display], `${ct.id} ${frame.role}`);
    }
  }
});

test("chart display: the line beside an image with 8 twelve-code-point displays keeps every probe rule, stays inside IMAGE_BOX.text and draws each display on one line", async (t) => {
  const result = await chartProbed();
  const ct = CHART_TARGETS.stacked;
  assertClean(result, ct.id, IMAGE_BOX.text, t);
  for (const frame of framesOf(result, ct.id)) {
    for (const p of ct.props.content.points) assert.deepEqual(linesOf(frame, p.display), [p.display], `${ct.id} ${frame.role}`);
  }
});

// The fixture's min(12, fit(columnWidth, 'caption')): 6 em at 6 points and 4
// at 8. Glyphs narrower than 1 em can stay inside the column at a wider
// maxWidth too, so the drawn lines are what pins it.
test("chart display: the line without an image, 6 points of 12 code points and 8 of 8, keeps every probe rule inside TEXT_BOX, wraps each value at 6 and 4 em, and keeps its glyphs in its column", async (t) => {
  const result = await chartProbed();
  for (const [ct, em] of [[CHART_TARGETS.across6, 6], [CHART_TARGETS.across8, 4]]) {
    assertClean(result, ct.id, TEXT_BOX, t);
    const { points } = ct.props.content;
    const columnWidth = TEXT_BOX.width / points.length;
    for (const frame of framesOf(result, ct.id)) {
      for (const [i, p] of points.entries()) {
        const left = TEXT_BOX.left + i * columnWidth;
        const lines = linesOf(frame, p.display);
        t.diagnostic(`${ct.id} ${frame.role} ${p.display}: ${JSON.stringify(lines)}`);
        assert.deepEqual(lines, wrapLines(p.display, em), `${ct.id} ${frame.role} ${p.display} at ${em} em`);
        if (ct === CHART_TARGETS.across6) assert.equal(lines.length, 2, `${ct.id} ${frame.role} ${p.display}: 2 lines`);
        for (const record of recordsOf(frame, p.display)) {
          const g = record.glyphBox;
          assert.ok(
            g.x >= left - TOLERANCE.x && g.x + g.width <= left + columnWidth + TOLERANCE.x,
            `${ct.id} ${frame.role}: "${record.text}" spans ${g.x}–${g.x + g.width}, outside column ${i} (${left}–${left + columnWidth})`,
          );
        }
      }
    }
  }
});

test("chart display: report bars 100万元, 90万元 and 50万元 start at 0 on a 624 px track from x0 = 504", async () => {
  const result = await chartProbed();
  const still = await reportStill();
  const last = frameOf(result, CHART_TARGETS.axis.id, "pre-exit");
  assert.equal(last.frame, CHART_TARGETS.axis.durationInFrames - 1);
  assertBars(still, last, AXIS, TRACK.report);
});

// --- red (task 4.2): the report props seam and the cover -------------------------

test("report seam: the fixture's key-number, through explainerScenes, marks the number text 12345元 at frames 0, ⌊E/2⌋ and E", async (t) => {
  const scene = seamScene();
  assert.deepEqual(scene.props.content, { display: "12345元", label: "销售额" });
  const result = await seamProbed();
  for (const k of SEAM_FRAMES) {
    const frame = frameOf(result, seamId(k), "entrance-end");
    assert.equal(frame.frame, k, `${seamId(k)}: entrance-end frame`);
    t.diagnostic(`frame ${k}: ${JSON.stringify(frame.marked)}`);
    assert.deepEqual(inputsOf(frame), ["12345元", "销售额"].sort(), `frame ${k}`);
    const number = frame.marked.find((mark) => mark.input === "12345元");
    assert.equal(number.rendered, "12345元", `frame ${k}: rendered`);
  }
});

test("cover: in each report theme candidate it marks exactly its title, subject and period at its entrance end and pre-exit, inside TEXT_BOX, with no violation", async (t) => {
  const result = await coverProbed();
  for (const name of REPORT_THEMES) {
    const id = coverId(name);
    const frames = framesOf(result, id);
    const found = violations({ ...result, frames }, themes[name]);
    t.diagnostic(`${id} violations: ${JSON.stringify(found)}`);
    assert.deepEqual(found, [], id);
    for (const role of ["entrance-end", "pre-exit"]) {
      const frame = frameOf(result, id, role);
      assert.equal(frame.frame, role === "entrance-end" ? COVER_E : KEY_TIMING.durationInFrames - 1, `${id} ${role}`);
      assert.deepEqual(inputsOf(frame), Object.values(COVER).sort(), `${id} ${role}`);
      for (const mark of frame.marked) {
        const records = frame.texts.filter((record) => isInside(record.path, mark.path));
        assert.ok(records.length > 0, `${id} ${role}: "${mark.input}" has no text record`);
        for (const record of records) {
          assert.ok(inside(record.glyphBox, TEXT_BOX), `${id} ${role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside ${JSON.stringify(TEXT_BOX)}`);
        }
      }
    }
  }
});

// --- red (task 4.4, stage 2): a trend from a table column, through the registry ---

test("report trend: the fixture's line over {table: monthly, column: 销售额}, through the registry, marks 7月, 8月, 9月, 400, 420 and 440 verbatim, and 440 is drawn in brand.accent", async (t) => {
  const trend = trendTarget();
  assert.equal(trend.scene, "trend");
  assert.deepEqual(trend.props.content, {
    type: "line",
    title: TREND.title,
    points: TREND.labels.map((label, i) => ({ label, display: TREND.displays[i], value: Number(TREND.displays[i]) })),
    highlight: 2,
  });
  const result = await trendProbed();
  for (const frame of framesOf(result, trend.id)) {
    assert.deepEqual(inputsOf(frame), [TREND.title, ...TREND.labels, ...TREND.displays].sort(), `${trend.id} ${frame.role}`);
    for (const text of [...TREND.labels, ...TREND.displays]) {
      const mark = frame.marked.find((m) => m.input === text);
      assert.equal(mark.rendered, text, `${trend.id} ${frame.role}: ${text} rendered`);
    }
  }
  const last = frameOf(result, trend.id, "pre-exit");
  assert.equal(last.frame, trend.durationInFrames - 1);
  const [record] = recordsOf(last, "440");
  const shown = strokes(await trendStill(), record.glyphBox, REPORT_THEME.brand.accent);
  t.diagnostic(`440 strokes: ${JSON.stringify(shown)}`);
  assert.ok(shown.interior > 0 && near(shown.darkest, REPORT_THEME.brand.accent), `${trend.id}: 440 is not in ${REPORT_THEME.brand.accent}: ${JSON.stringify(shown)}`);
});

// --- red (task 4.5, stage 2): the example's table, through the registry ---------

test("report table: the example's table over the fixture's q3-销售, through the registry, marks every header, label and cell display verbatim, each inside its column", async () => {
  const table = tableTarget();
  assert.equal(table.scene, "table");
  assert.deepEqual(table.props.content, TABLE);
  const c = TABLE.columns.length;
  const w = TEXT_BOX.width / (c + 1);
  const grid = [[TABLE.labelHeader, ...TABLE.columns], ...TABLE.rows.map(({ label, cells }) => [label, ...cells])].flatMap((row) => row.map((text, j) => ({ text, j })));
  const result = await tableProbed();
  for (const frame of framesOf(result, table.id)) {
    assert.deepEqual(inputsOf(frame), [TABLE.title, ...grid.map(({ text }) => text)].sort(), `${table.id} ${frame.role}`);
    for (const { text, j } of grid) {
      const mark = frame.marked.find((m) => m.input === text);
      assert.equal(mark.rendered, text, `${table.id} ${frame.role}: ${text} rendered`);
      const [left, right] = [TEXT_BOX.left + j * w, TEXT_BOX.left + (j + 1) * w];
      for (const { glyphBox: g } of recordsOf(frame, text)) {
        assert.ok(g.x >= left - TOLERANCE.x && g.x + g.width <= right + TOLERANCE.x, `${table.id} ${frame.role}: "${text}" at ${JSON.stringify(g)} is outside column ${j}, ${left}–${right}`);
      }
    }
  }
});

// --- red (task 4.6, stage 2): batch E's five kinds, through the registry ----------

test("report batch E: comparison, concept-card, process-steps, timeline and image-callouts validate under the production kind set and, through the registry, mark every text field with its expanded text verbatim, with no { on screen", async () => {
  const result = await batchEProbed();
  const targets = batchETargets();
  assert.deepEqual(targets.map(({ scene }) => scene), BATCH_E_KINDS);
  assert.equal(targets.find(({ scene }) => scene === "image-callouts").props.image, IMAGE);
  for (const t of targets) {
    const { shown } = BATCH_E_SCENES[t.scene];
    assert.equal(new Set(shown).size, shown.length, `${t.id}: the expected texts are distinct`);
    for (const frame of framesOf(result, t.id)) {
      for (const mark of frame.marked) assert.equal(mark.rendered, mark.input, `${t.id} ${frame.role}: ${mark.input} rendered`);
      for (const record of frame.texts) assert.equal(record.text.includes("{"), false, `${t.id} ${frame.role}: "${record.text}" shows a brace`);
      if (frame.role === "entrance-end") assert.deepEqual(inputsOf(frame), [...shown].sort(), `${t.id} ${frame.role}`);
    }
  }
});

// --- characterization (green at 9f727af too) -------------------------------------

test("characterization: explainer bars 甲, 乙 and 丙 (100, 90, 50) start at 0 on an 816 px track from x0 = 504", async () => {
  const result = await explainerProbed();
  const still = await explainerStill();
  const last = frameOf(result, EXPLAINER_TARGETS.axis.id, "pre-exit");
  assert.equal(last.frame, EXPLAINER_TARGETS.axis.durationInFrames - 1);
  assertBars(still, last, EXPLAINER_AXIS, TRACK.explainer);
});

test("characterization: the explainer key-number wan sample (12345) still counts up, marking another number at ⌊E/2⌋ and 1.2万 at E", async (t) => {
  const result = await explainerProbed();
  assert.equal(WAN.content.value, 12345);
  const numberAt = (id, k) => {
    const frame = frameOf(result, id, "entrance-end");
    assert.equal(frame.frame, k, `${id}: entrance-end frame`);
    const numbers = frame.marked.filter((mark) => mark.input !== WAN.content.label);
    assert.equal(numbers.length, 1, `${id}: ${JSON.stringify(frame.marked)}`);
    t.diagnostic(`frame ${k}: ${numbers[0].input}`);
    return numbers[0].input;
  };
  assert.notEqual(numberAt(EXPLAINER_TARGETS.wanMid.id, Math.floor(E / 2)), "1.2万");
  assert.equal(numberAt(EXPLAINER_TARGETS.wanEnd.id, E), "1.2万");
});

test("timings", (t) => {
  for (const [name, ms] of Object.entries(timings)) t.diagnostic(`${name}: ${ms} ms`);
});

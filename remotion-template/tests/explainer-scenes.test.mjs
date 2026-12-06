// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// explainerScenes: the agreement of a validated script.json and its
// timeline.json, and the scene props the renderer passes to components.
// Expected values come from the task 3.8 fixture: the fixture timeline
// totals 481 frames (hook 0–134 with blocks [40, 55), [56, 72) and [73, 89),
// question 134–194, custom 194–271 with blocks [194, 209) and [210, 226),
// concept card 271–331, summary 331–391, end card 391–481), and every
// problem has its own message, ending `; run node bin/kit.mjs timeline`.
// Every scene but the last carries its exit, the transition window
// relative to the scene's start (task 4.5): the windows start at 119, 179,
// 256, 316 and 376.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { explainerScenes } from "../bin/explainer-scenes.mjs";
import { resolveProgress } from "../bin/report-data.mjs";
import { validateScript } from "../bin/script-schema.mjs";
import { REPORT, TABLES, batchBScript, batchCScript, batchDScript, reportScript, reportTimeline } from "./fixtures/report/fixture.mjs";
import { fixtureScript, fixtureTimeline } from "./render/fixtures/explainer/fixture.mjs";
import { coverage, transitionsScript, transitionsTimeline } from "./render/fixtures/transitions/fixture.mjs";

const HINT = "; run node bin/kit.mjs timeline";
const QUESTION = "chapter 1 现象, scene 1 (question)";
const CUSTOM = "chapter 2 原理, scene 1 (custom)";

const block = (text, startFrame, endFrame) => ({ text, startFrame, endFrame });
const timing = (durationInFrames, narrationEndFrame, sentences) => ({
  durationInFrames,
  narrationEndFrame,
  sentences: sentences.map((blocks) => ({ blocks })),
});

const EXPECTED = [
  {
    index: 1,
    where: "hook",
    kind: "hook",
    component: null,
    startFrame: 0,
    durationInFrames: 134,
    exit: { startFrame: 119, frames: 15 },
    props: {
      content: { title: "光的折射" },
      image: null,
      timing: timing(134, 89, [[block("光为什么", 40, 55), block("会弯折", 56, 72), block("在水里", 73, 89)]]),
    },
  },
  {
    index: 2,
    where: QUESTION,
    kind: "question",
    component: null,
    startFrame: 134,
    durationInFrames: 60,
    exit: { startFrame: 45, frames: 15 },
    props: { content: { question: "筷子为何看起来折断" }, image: null, timing: timing(60, 15, [[block("筷子看起来折断", 0, 15)]]) },
  },
  {
    index: 3,
    where: CUSTOM,
    kind: "custom",
    component: "Orbit",
    startFrame: 194,
    durationInFrames: 77,
    exit: { startFrame: 62, frames: 15 },
    props: { image: null, timing: timing(77, 32, [[block("速度变了", 0, 15), block("方向就变", 16, 32)]]) },
  },
  {
    index: 4,
    where: "chapter 3 应用, scene 1 (concept-card)",
    kind: "concept-card",
    component: null,
    startFrame: 271,
    durationInFrames: 60,
    exit: { startFrame: 45, frames: 15 },
    props: {
      content: { title: "透镜", points: ["放大镜"] },
      image: null,
      timing: timing(60, 15, [[block("透镜利用折射", 0, 15)]]),
    },
  },
  {
    index: 5,
    where: "summary",
    kind: "summary",
    component: null,
    startFrame: 331,
    durationInFrames: 60,
    exit: { startFrame: 45, frames: 15 },
    props: { content: { points: ["折射改变方向"] }, image: null, timing: timing(60, 15, [[block("记住这一点", 0, 15)]]) },
  },
  {
    index: 6,
    where: "end-card",
    kind: "end-card",
    component: null,
    startFrame: 391,
    durationInFrames: 90,
    exit: null,
    props: { content: { title: "谢谢观看" }, image: null, timing: timing(90, 0, []) },
  },
];

test("the fixture timeline is the one the fixture lists", () => {
  const timeline = fixtureTimeline(fixtureScript());
  assert.equal(timeline.totalFrames, 481);
  assert.deepEqual(
    timeline.scenes.map(({ kind, startFrame, endFrame }) => [kind, startFrame, endFrame]),
    [
      ["hook", 0, 134],
      ["question", 134, 194],
      ["custom", 194, 271],
      ["concept-card", 271, 331],
      ["summary", 331, 391],
      ["end-card", 391, 481],
    ],
  );
});

test("the fixture gives six entries in playback order with relative timing", () => {
  const entries = explainerScenes(fixtureScript(), fixtureTimeline(fixtureScript()));
  assert.deepEqual(entries, EXPECTED);
  assert.equal(Object.hasOwn(entries[2].props, "content"), false);
});

test("a scene's image name is passed through", () => {
  const script = fixtureScript((raw) => {
    raw.chapters[1].scenes[0].image = "orbit.png";
  });
  assert.equal(explainerScenes(script, fixtureTimeline(script))[2].props.image, "orbit.png");
});

// [name, edit of the fixture timeline, expected message]. One case per
// problem in the fixture's list, in its order.
const PROBLEMS = [
  [
    "a missing block frame",
    (t) => delete t.scenes[2].sentences[0].blocks[1].endFrame,
    "script: timeline.json scenes[2].sentences[0].blocks[1].endFrame is missing or has the wrong type",
  ],
  [
    "a frame that is not an integer",
    (t) => (t.scenes[1].startFrame = 134.5),
    "script: timeline.json scenes[1].startFrame is missing or has the wrong type",
  ],
  ["a version of the wrong type", (t) => (t.version = "1"), "script: timeline.json version is missing or has the wrong type"],
  ["a missing narration record", (t) => delete t.narration, "script: timeline.json narration is missing or has the wrong type"],
  ["a block text of the wrong type", (t) => (t.scenes[0].sentences[0].blocks[0].text = 1), "script: timeline.json scenes[0].sentences[0].blocks[0].text is missing or has the wrong type"],
  ["a missing totalFrames", (t) => delete t.totalFrames, "script: timeline.json totalFrames is missing or has the wrong type"],
  ["another version", (t) => (t.version = 2), "script: timeline.json version is 2, expected 1"],
  ["another fps", (t) => (t.fps = 25), "script: timeline.json fps is 25, expected 30"],
  [
    "another narration file, escaped",
    (t) => (t.narration.file = "public/a b.wav"),
    'script: timeline.json narration.file is "public/a\\u2028b.wav", expected "public/narration.wav"',
  ],
  ["a scene too few", (t) => t.scenes.pop(), "script: timeline.json has 5 scenes, script.json has 6"],
  ["another kind", (t) => (t.scenes[1].kind = "custom"), `${QUESTION}: timeline.json kind is "custom", script.json has "question"`],
  [
    "a sentence too many",
    (t) => t.scenes[2].sentences.push(structuredClone(t.scenes[2].sentences[0])),
    `${CUSTOM}: timeline.json has 2 sentences, script.json has 1`,
  ],
  ["a block too few", (t) => t.scenes[0].sentences[0].blocks.pop(), "hook: timeline.json has 2 blocks in sentence 1, script.json has 3"],
  [
    "another block text",
    (t) => (t.scenes[0].sentences[0].blocks[1].text = "会转弯"),
    "hook, sentence 1 block 2: timeline.json text differs from script.json",
  ],
  ["a first scene not at 0", (t) => (t.scenes[0].startFrame = 1), "hook: timeline.json startFrame 1 is not the previous scene's end 0"],
  [
    "a scene not at the previous end",
    (t) => (t.scenes[1].startFrame = 135),
    `${QUESTION}: timeline.json startFrame 135 is not the previous scene's end 134`,
  ],
  ["an empty scene", (t) => (t.scenes[5].endFrame = 391), "end-card: timeline.json endFrame 391 is not above startFrame 391"],
  [
    "an empty block",
    (t) => (t.scenes[0].sentences[0].blocks[0].endFrame = 40),
    "hook, sentence 1 block 1: timeline.json endFrame 40 is not above startFrame 40",
  ],
  [
    "a block before its scene",
    (t) => (t.scenes[1].sentences[0].blocks[0].startFrame = 130),
    `${QUESTION}, sentence 1 block 1: timeline.json block 130–149 lies outside the scene 134–194`,
  ],
  [
    "a block past its scene",
    (t) => (t.scenes[2].sentences[0].blocks[1].endFrame = 272),
    `${CUSTOM}, sentence 1 block 2: timeline.json block 210–272 lies outside the scene 194–271`,
  ],
  ["another totalFrames", (t) => (t.totalFrames = 480), "script: timeline.json totalFrames 480 is not the last scene's end 481"],
  // The transition checks (task 4.5), each case breaking only its own check.
  [
    "a missing transition",
    (t) => delete t.scenes[2].transitionOut,
    "script: timeline.json scenes[2].transitionOut is missing or has the wrong type",
  ],
  [
    "a transition length of the wrong type",
    (t) => (t.scenes[2].transitionOut.frames = "15"),
    "script: timeline.json scenes[2].transitionOut.frames is missing or has the wrong type",
  ],
  [
    "a transition on the last scene",
    (t) => (t.scenes[5].transitionOut = { startFrame: 466, frames: 15 }),
    "end-card: timeline.json the last scene has a transition",
  ],
  ["no transition on a scene before the last", (t) => (t.scenes[1].transitionOut = null), `${QUESTION}: timeline.json scene has no transition`],
  [
    "a transition of another length",
    (t) => (t.scenes[1].transitionOut = { startFrame: 178, frames: 16 }),
    `${QUESTION}: timeline.json transition is 16 frames, expected 15`,
  ],
  [
    "a transition ending before its scene's end",
    (t) => (t.scenes[1].transitionOut = { startFrame: 178, frames: 15 }),
    `${QUESTION}: timeline.json transition ends at 193, not at the scene's end 194`,
  ],
  [
    "a transition starting before the last block ends",
    (t) => (t.scenes[1].sentences[0].blocks[0].endFrame = 180),
    `${QUESTION}: timeline.json transition starts at 179, before the last block ends at 180`,
  ],
];

for (const [name, edit, message] of PROBLEMS) {
  test(`${name} throws its message`, () => {
    const script = fixtureScript();
    const timeline = fixtureTimeline(script);
    edit(timeline);
    assert.throws(
      () => explainerScenes(script, timeline),
      (error) => error instanceof Error && error.message === `${message}${HINT}`,
    );
  });
}

test("a transition is measured from the last block, not from narrationEndFrame", () => {
  const script = fixtureScript();
  const timeline = fixtureTimeline(script);
  timeline.scenes[1].narrationEndFrame = 190;
  assert.deepEqual(explainerScenes(script, timeline)[1].exit, { startFrame: 45, frames: 15 });
});

test("the transitions fixture covers the three gap cases and passes, every exit its transitionOut", () => {
  const script = transitionsScript();
  const timeline = transitionsTimeline(script);
  assert.equal(timeline.totalFrames, 550);
  assert.deepEqual(coverage(timeline), { sceneEnd: 1, chapterStart: 0, stretched: 4 });
  const entries = explainerScenes(script, timeline);
  assert.equal(entries.length, 7);
  for (const fixture of [[script, timeline], [fixtureScript(), fixtureTimeline(fixtureScript())]]) {
    const [s, t] = fixture;
    explainerScenes(s, t).forEach((entry, i) => {
      const scene = t.scenes[i];
      const expected = i === t.scenes.length - 1 ? null : { startFrame: scene.transitionOut.startFrame - scene.startFrame, frames: 15 };
      assert.deepEqual(entry.exit, expected, entry.where);
    });
  }
});

test("a timeline that is not an object names its first field", () => {
  assert.throws(() => explainerScenes(fixtureScript(), null), { message: `script: timeline.json version is missing or has the wrong type${HINT}` });
});

test("an extra scene is a count problem, not an unnamed error", () => {
  const script = fixtureScript();
  const timeline = fixtureTimeline(script);
  timeline.scenes.push({ ...structuredClone(timeline.scenes[5]), startFrame: 481, endFrame: 571 });
  assert.throws(() => explainerScenes(script, timeline), { message: `script: timeline.json has 7 scenes, script.json has 6${HINT}` });
});

// --- the report props seam (task 4.2) ------------------------------------------

// The report fixture with its first key-number on an item displaying
// 12345元, labelled 销售额; sales_ly moves to 元 so the growth stays in one unit.
const REPORT_12345 = reportScript((raw) => {
  raw.data[0] = { id: "sales", label: "销售额", unit: "元", value: "12345", quote: "销售额12345元" };
  raw.data[1] = { id: "sales_ly", label: "去年同期销售额", unit: "元", value: "10000", quote: "去年同期10000元" };
  raw.chapters[0].scenes[0].content.label = "销售额";
});

test("a report key-number's content is {display, label} from its data item; the report's other contents pass unchanged", () => {
  const result = validateScript(JSON.stringify(REPORT_12345), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const { playback, items } = result;
  const timeline = reportTimeline(playback);
  const scenes = explainerScenes(playback, timeline, items, TABLES);
  assert.deepEqual(scenes[1].props.content, { display: "12345元", label: "销售额" });
  assert.equal(scenes[1].kind, "key-number");
  assert.deepEqual(scenes[3].props.content, { display: "630万元", label: "华东销售额" });
  const playbackScenes = [playback.hook, ...playback.chapters.flatMap((chapter) => chapter.scenes), playback.summary, playback.endCard];
  // The trend (scene 2) gets Chart's props since task 4.4.
  for (const i of [0, 4, 5]) assert.deepEqual(scenes[i].props.content, playbackScenes[i].content, scenes[i].where);
  // Without items (the callers that read only frames, images and timing) a
  // report's contents pass unchanged; items without the figure are refused.
  assert.deepEqual(explainerScenes(playback, timeline)[1].props.content, { figure: "sales", label: "销售额" });
  const { sales, ...others } = items;
  assert.throws(() => explainerScenes(playback, timeline, others), {
    message: "chapter 1 业绩, scene 1 (key-number): content.figure sales has no resolved data item",
  });
});

// --- batch B's report props (task 4.3) ----------------------------------------

const KPI = "chapter 1 业绩, scene 2 (kpi-grid)";
const PROGRESS = "chapter 2 区域, scene 1 (target-progress)";
const SHARE = "chapter 2 区域, scene 2 (share)";

// The batch-B fixture's playback copy, timeline and items.
function batchB() {
  const result = validateScript(JSON.stringify(batchBScript()), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  return { playback: result.playback, timeline: reportTimeline(result.playback), items: result.items };
}

test("batch B's report contents become their component props: the content's labels, the items' own labels, displays and values", () => {
  const { playback, timeline, items } = batchB();
  const scenes = explainerScenes(playback, timeline, items);
  const byWhere = Object.fromEntries(scenes.map((scene) => [scene.where, scene]));
  // sales_growth = (1260 − 1068) ÷ 1068 × 100 = 17.98, shown at one decimal
  // without a trailing .0.
  assert.deepEqual(byWhere[KPI].props.content, {
    items: [
      { label: "销售额", display: "1260万元", compare: { label: "销售额同比增长", display: "18%" } },
      { label: "华东", display: "630万元" },
    ],
  });
  assert.deepEqual(byWhere[PROGRESS].props.content, {
    label: "三季度计划完成",
    percent: "106.4%",
    actual: { label: "三季度完成额", display: "1064万元", value: 1064 },
    target: { label: "三季度计划", display: "1000万元", value: 1000 },
  });
  assert.deepEqual(byWhere[SHARE].props.content, {
    title: "区域构成",
    whole: { display: "1260万元", value: 1260 },
    parts: [
      { label: "华东销售额", display: "630万元", value: 630 },
      { label: "华南销售额", display: "250万元", value: 250 },
      { label: "华北销售额", display: "180万元", value: 180 },
    ],
  });
  // The key-number keeps its task 4.2 props.
  assert.deepEqual(scenes[1].props.content, { display: "1260万元", label: "三季度销售额" });
});

test("a target-progress of 1064 against 1000 shows 106.4%, resolveProgress's own display", () => {
  const { playback, timeline, items } = batchB();
  const progress = resolveProgress("q3_done", "q3_plan", items);
  assert.equal(progress.ok, true);
  assert.equal(progress.display, "106.4%");
  const scene = explainerScenes(playback, timeline, items).find(({ where }) => where === PROGRESS);
  assert.equal(scene.props.content.percent, progress.display);
});

test("a batch-B item missing from the items is refused, naming the scene and the field", () => {
  const { playback, timeline, items } = batchB();
  const without = (all, id) => Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
  for (const [id, message] of [
    ["east", `${KPI}: content.items[1].figure east has no resolved data item`],
    ["sales_growth", `${KPI}: content.items[0].compare sales_growth has no resolved data item`],
    ["q3_done", `${PROGRESS}: content.actual q3_done has no resolved data item`],
    ["q3_plan", `${PROGRESS}: content.target q3_plan has no resolved data item`],
    ["south", `${SHARE}: content.parts[1] south has no resolved data item`],
  ]) {
    assert.throws(() => explainerScenes(playback, timeline, without(items, id)), { message }, id);
  }
  // A share whole that only the share names.
  const result = validateScript(JSON.stringify(batchBScript((raw) => (raw.chapters[1].scenes[1].content.whole = "sales_ly"))), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.throws(() => explainerScenes(result.playback, reportTimeline(result.playback), without(result.items, "sales_ly")), {
    message: `${SHARE}: content.whole sales_ly has no resolved data item`,
  });
});

// --- batch C's report props (task 4.4) ----------------------------------------

const TREND = "chapter 1 业绩, scene 2 (trend)";
const RANKING = "chapter 2 区域, scene 1 (ranking)";
const CHART = "chapter 2 区域, scene 2 (chart)";
const pt = (label, display, value) => ({ label, display, value });
const MONTHLY = [pt("7月", "400", 400), pt("8月", "420", 420), pt("9月", "440", 440)];
const EAST = pt("华东销售额", "630万元", 630);
const SOUTH = pt("华南销售额", "250万元", 250);
const NORTH = pt("华北销售额", "180万元", 180);

// The batch-C fixture after `edit`, validated: each scene's content by
// where, as explainerScenes gives it with the items and the tables.
function batchC(edit = () => {}, tables = TABLES) {
  const result = validateScript(JSON.stringify(batchCScript(edit)), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const timeline = reportTimeline(result.playback);
  const scenes = explainerScenes(result.playback, timeline, result.items, tables);
  return { result, timeline, content: Object.fromEntries(scenes.map((scene) => [scene.where, scene.props.content])) };
}

test("batch C's contents become Chart's props, each point {label, display, value} as resolveSeries gives it, from a table series and from an item list", () => {
  const { content } = batchC();
  assert.deepEqual(content[TREND], { type: "line", title: "月度走势", points: MONTHLY, highlight: 2 });
  assert.deepEqual(content[RANKING], { type: "bar", title: "区域排名", points: [EAST, SOUTH, NORTH] });
  assert.deepEqual(content[CHART], {
    type: "bar",
    title: "区域完成率",
    points: [pt("华东", "93%", 93), pt("华南", "87.5%", 87.5), pt("华北", "78.0%", 78)],
  });
  // Each kind over the other form of series.
  const swapped = batchC((raw) => {
    raw.chapters[0].scenes[1].content = { type: "bar", series: ["east", "north"], title: "两区对比" };
    raw.chapters[1].scenes[0].content = { series: { table: "monthly", column: "销售额" }, title: "月度排名" };
    raw.chapters[1].scenes[1].content = { type: "line", title: "三区销售额", points: ["south", "north", "east"] };
  }).content;
  assert.deepEqual(swapped[TREND], { type: "bar", title: "两区对比", points: [EAST, NORTH], highlight: 1 });
  assert.deepEqual(swapped[RANKING], { type: "bar", title: "月度排名", points: [...MONTHLY].reverse() });
  assert.deepEqual(swapped[CHART], { type: "line", title: "三区销售额", points: [SOUTH, NORTH, EAST] });
});

test("Trend from a table column: the monthly table gives points labelled 7月, 8月 and 9月, the last, 9月, highlighted", () => {
  const { content } = batchC();
  assert.deepEqual(content[TREND].points.map(({ label }) => label), ["7月", "8月", "9月"]);
  assert.equal(content[TREND].highlight, 2);
  assert.equal(content[TREND].points[content[TREND].highlight].label, "9月");
});

test("a table series keeps its rows' order, and the trend highlights the last of them", () => {
  const { content } = batchC((raw) => {
    raw.chapters[0].scenes[1].content.series = { table: "monthly", column: "销售额", rows: ["9月", "7月", "8月"] };
    raw.chapters[1].scenes[1].content.points.rows = ["华北", "华东"];
  });
  assert.deepEqual(content[TREND], { type: "line", title: "月度走势", points: [MONTHLY[2], MONTHLY[0], MONTHLY[1]], highlight: 2 });
  assert.deepEqual(content[CHART].points, [pt("华北", "78.0%", 78), pt("华东", "93%", 93)]);
});

test("a ranking sorts its points by value, descending, and a tie keeps series order", () => {
  const tied = (series) =>
    batchC((raw) => {
      raw.data.push(
        { id: "tie_a", label: "甲区", unit: "万元", value: "300", quote: "甲区300万元" },
        { id: "tie_b", label: "乙区", unit: "万元", value: "300", quote: "乙区300万元" },
      );
      raw.chapters[1].scenes[0].content.series = series;
    }).content[RANKING].points.map(({ label }) => label);
  assert.deepEqual(tied(["north", "tie_b", "east", "tie_a"]), ["华东销售额", "乙区", "甲区", "华北销售额"]);
  assert.deepEqual(tied(["tie_a", "north", "tie_b", "east"]), ["华东销售额", "甲区", "乙区", "华北销售额"]);
});

test("a table series without tables is refused, naming the scene and the field; without items the contents pass unchanged", () => {
  const { result, timeline } = batchC();
  assert.throws(() => explainerScenes(result.playback, timeline, result.items), {
    message: `${TREND}: content.series reads table monthly, but no tables were given`,
  });
  const listTrend = batchC((raw) => (raw.chapters[0].scenes[1].content.series = ["east", "north"]));
  assert.throws(() => explainerScenes(listTrend.result.playback, listTrend.timeline, listTrend.result.items), {
    message: `${CHART}: content.points reads table q3-销售, but no tables were given`,
  });
  const scenes = explainerScenes(result.playback, timeline);
  assert.deepEqual(scenes[2].props.content, result.playback.chapters[0].scenes[1].content);
});

// --- batch D's report props (task 4.5) ----------------------------------------

const TABLE = "chapter 2 区域, scene 2 (table)";

// The batch-D fixture's table props, written from q3-销售.json: the label
// header 地区, the content's columns, and its rows in content order, each
// cell its stored text, a number cell followed by its unit (93 and % give
// 93%, 78.0 stays 78.0%), a text cell its text and an empty cell null.
const Q3_TABLE = {
  title: "区域明细",
  labelHeader: "地区",
  columns: ["销售额", "完成率", "备注"],
  rows: [
    { label: "华北", cells: ["180", "78.0%", "新增门店"] },
    { label: "西南", cells: ["80", "101%", null] },
    { label: "华东", cells: ["630", "93%", "重点区域"] },
    { label: "华南", cells: ["250", "87.5%", null] },
  ],
};

function batchD(edit = () => {}) {
  const result = validateScript(JSON.stringify(batchDScript(edit)), TABLES, REPORT);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  return { result, timeline: reportTimeline(result.playback) };
}

test("a table's content becomes {title, labelHeader, columns, rows}, each cell its stored display, rows in content order", () => {
  const { result, timeline } = batchD();
  const scenes = explainerScenes(result.playback, timeline, result.items, TABLES);
  assert.equal(scenes[4].where, TABLE);
  assert.equal(scenes[4].kind, "table");
  assert.deepEqual(scenes[4].props.content, Q3_TABLE);
  // Other columns in another order.
  const swapped = batchD((raw) => Object.assign(raw.chapters[1].scenes[1].content, { columns: ["备注", "销售额"], rows: ["华南", "华东"] }));
  assert.deepEqual(explainerScenes(swapped.result.playback, swapped.timeline, swapped.result.items, TABLES)[4].props.content, {
    title: "区域明细",
    labelHeader: "地区",
    columns: ["备注", "销售额"],
    rows: [
      { label: "华南", cells: [null, "250"] },
      { label: "华东", cells: ["重点区域", "630"] },
    ],
  });
});

test("a table without tables is refused, naming the scene and content.table; without items its content passes unchanged", () => {
  // The trend reads items, so the table is the first scene to need tables.
  const { result, timeline } = batchD((raw) => (raw.chapters[0].scenes[1].content.series = ["east", "sales"]));
  assert.throws(() => explainerScenes(result.playback, timeline, result.items), {
    message: `${TABLE}: content.table reads table q3-销售, but no tables were given`,
  });
  assert.deepEqual(explainerScenes(result.playback, timeline)[4].props.content, result.playback.chapters[1].scenes[1].content);
});

// --- the bundle boundary ------------------------------------------------------

// The specifiers of every static import, re-export and dynamic import.
function specifiers(path) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const found = [];
  for (const match of source.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']/gm)) found.push(match[1]);
  for (const match of source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) found.push(match[1]);
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)) found.push(match[1]);
  return found;
}

test("the modules the bundle imports from bin/ and captions.ts import no node: built-in", () => {
  assert.deepEqual(specifiers("../bin/explainer-scenes.mjs"), ["./report-data.mjs", "./script-schema.mjs", "./scene-timing.mjs"]);
  assert.deepEqual(specifiers("../bin/scene-timing.mjs"), []);
  assert.deepEqual(specifiers("../bin/script-schema.mjs"), ["zod", "./escape-line.mjs", "./report-data.mjs"]);
  assert.deepEqual(specifiers("../bin/escape-line.mjs"), []);
  assert.deepEqual(specifiers("../bin/report-data.mjs"), ["./escape-line.mjs"]);
  assert.deepEqual(specifiers("../src/kit/render/captions.ts"), ["@remotion/captions"]);
});

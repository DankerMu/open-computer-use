// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The task 3.3 report fixture (issue #964): a report script over the
// committed q3-销售 table and an inline monthly table, with data/other.json
// beside them, a table the script never names. The tables are stored as kit
// data writes them (version 1, with a source), so readTables accepts them.
// reportTimeline is the timeline kit timeline lays out now that every
// report kind has its 4.x timing (the table since task 4.5): a kind without
// timing, which only a doctored playback copy holds, is laid out as
// key-number (the kit-wide 60-frame floor), every block 8 s long, and then
// carries its real kind again. It totals 1964 frames, scenes 325, 502, 285,
// 502, 260 and 90 frames long. REQUEST_TEXT is the user's request the model
// saves as request.txt (issue #1022): it holds every quote of reportScript
// and batchBScript, with the spacing and grouping a user writes. Imports
// only exports that exist at OCU 804b0f8, so the red run loads it.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MIN_SCENE_FRAMES } from "../../../bin/scene-timing.mjs";
import { REPORT_CANDIDATES, validateScript } from "../../../bin/script-schema.mjs";
import { checkFiles, checkTimeline } from "../check/fixture.mjs";

export const REPORT = { reportKinds: REPORT_CANDIDATES };
export const REPORT_BLOCK_SAMPLES = 8 * 48000;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const cell = (text) => ({ value: Number(text), text, unit: "" });
const stored = (file, labelHeader, column, rows) => ({
  version: 1,
  source: { file, sheet: null, sha256: sha256(file) },
  label_header: labelHeader,
  columns: [column],
  rows: rows.map(([label, text]) => ({ label, cells: [cell(text)] })),
});

// A table file's bytes, as kit data writes them; the committed q3-销售.json
// is these bytes of its table.
export const tableFileBytes = (table) => Buffer.from(`${JSON.stringify(table, null, 2)}\n`);

export const TABLES = {
  monthly: stored("monthly.csv", "月份", "销售额", [
    ["7月", "400"],
    ["8月", "420"],
    ["9月", "440"],
  ]),
  other: stored("other.csv", "项目", "数量", [["甲", "1"]]),
  "q3-销售": JSON.parse(readFileSync(new URL("../data/q3-销售.json", import.meta.url), "utf8")),
};

export const REQUEST_TEXT =
  "请根据下面的材料做一个三季度销售汇报视频。\n\n三季度销售额 1,260 万元，去年同期1068万元。\n三季度计划1000万元，三季度完成额1064万元。\n";

const valueItem = (id, label, unit, value, quote) => ({ id, label, unit, value, quote });

// The raw script.json object; edit(raw) changes it.
export function reportScript(edit = () => {}) {
  const raw = {
    version: 1,
    preset: "report",
    title: "三季度销售汇报",
    music: "none",
    data: [
      valueItem("sales", "三季度销售额", "万元", "1260", "三季度销售额1260万元"),
      valueItem("sales_ly", "去年同期销售额", "万元", "1068", "去年同期1068万元"),
      { id: "sales_growth", label: "销售额同比增长", unit: "%", derive: { op: "growth", of: ["sales", "sales_ly"] } },
      { id: "east", label: "华东销售额", unit: "万元", from: { table: "q3-销售", row: "华东", column: "销售额" } },
    ],
    hook: { kind: "cover", narration: [["三季度销售汇报"]], content: { title: "三季度销售汇报", subject: "华东销售部", period: "2026年第三季度" } },
    chapters: [
      {
        name: "业绩",
        scenes: [
          { kind: "key-number", narration: [["销售额{sales}", "同比增长{sales_growth}"]], content: { figure: "sales", label: "三季度销售额" } },
          { kind: "trend", narration: [["月度走势"]], content: { type: "line", series: { table: "monthly", column: "销售额" }, title: "月度走势" } },
        ],
      },
      {
        name: "区域",
        scenes: [{ kind: "key-number", narration: [["华东{east}", "去年{sales_ly}"]], content: { figure: "east", label: "华东销售额" } }],
      },
    ],
    summary: { kind: "summary", narration: [["销售额{sales}"]], content: { points: ["销售额{sales}"] } },
    endCard: { kind: "end-card", content: { title: "谢谢观看" } },
  };
  edit(raw);
  return raw;
}

// Task 4.3's batch-B report (issue #967): the fixture with its trend
// replaced by a kpi-grid and its second chapter by a target-progress and a
// share, over four more items: an actual of 1064万元 and a target of
// 1000万元, and the 华南 and 华北 table cells, which with 华东 are parts of
// sales in its unit. It holds no kind without scene timing once batch B has
// its timing, so kit check reaches its probe stage. edit(raw) changes it.
export function batchBScript(edit = () => {}) {
  return reportScript((raw) => {
    raw.data.push(
      valueItem("q3_done", "三季度完成额", "万元", "1064", "三季度完成额1064万元"),
      valueItem("q3_plan", "三季度计划", "万元", "1000", "三季度计划1000万元"),
      { id: "south", label: "华南销售额", unit: "万元", from: { table: "q3-销售", row: "华南", column: "销售额" } },
      { id: "north", label: "华北销售额", unit: "万元", from: { table: "q3-销售", row: "华北", column: "销售额" } },
    );
    raw.chapters[0].scenes[1] = {
      kind: "kpi-grid",
      narration: [["核心指标"]],
      content: { items: [{ figure: "sales", label: "销售额", compare: "sales_growth" }, { figure: "east", label: "华东" }] },
    };
    raw.chapters[1].scenes = [
      { kind: "target-progress", narration: [["计划完成{q3_done}"]], content: { actual: "q3_done", target: "q3_plan", label: "三季度计划完成" } },
      { kind: "share", narration: [["区域构成"]], content: { whole: "sales", parts: ["east", "south", "north"], title: "区域构成" } },
    ];
    edit(raw);
  });
}

// Task 4.4's batch-C report (issue #968): the fixture, whose trend reads
// the monthly table, with its second chapter replaced by a ranking over the
// north, east and south items (华北 180, 华东 630 and 华南 250万元, from the
// q3-销售 table) and a bar chart over the table's 完成率 column for 华东,
// 华南 and 华北 (93%, 87.5% and 78.0%). edit(raw) changes it.
export function batchCScript(edit = () => {}) {
  return reportScript((raw) => {
    raw.data.push(
      { id: "south", label: "华南销售额", unit: "万元", from: { table: "q3-销售", row: "华南", column: "销售额" } },
      { id: "north", label: "华北销售额", unit: "万元", from: { table: "q3-销售", row: "华北", column: "销售额" } },
    );
    raw.chapters[1].scenes = [
      { kind: "ranking", narration: [["区域排名"]], content: { series: ["north", "east", "south"], title: "区域排名" } },
      {
        kind: "chart",
        narration: [["完成率对比"]],
        content: { type: "bar", title: "区域完成率", points: { table: "q3-销售", column: "完成率", rows: ["华东", "华南", "华北"] } },
      },
    ];
    edit(raw);
  });
}

// Task 4.5's batch-D report (issue #969): the fixture with a table after
// its second chapter's key-number, over the q3-销售 table's three columns
// and four of its rows in a non-table order: 华北 (180, 78.0%, 新增门店),
// 西南 (80, 101%, an empty cell), 华东 (630, 93%, 重点区域) and 华南 (250,
// 87.5%, an empty cell). edit(raw) changes it.
export function batchDScript(edit = () => {}) {
  return reportScript((raw) => {
    raw.chapters[1].scenes.push({
      kind: "table",
      narration: [["区域明细"]],
      content: { table: "q3-销售", columns: ["销售额", "完成率", "备注"], rows: ["华北", "西南", "华东", "华南"], title: "区域明细" },
    });
    edit(raw);
  });
}

const playbackScenes = (script) =>[script.hook, ...script.chapters.flatMap((chapter) => chapter.scenes), script.summary, script.endCard];

// timeline.json for a report's playback copy, as described above.
export function reportTimeline(playback) {
  const timed = structuredClone(playback);
  for (const scene of playbackScenes(timed)) if (!Object.hasOwn(MIN_SCENE_FRAMES, scene.kind)) scene.kind = "key-number";
  const timeline = checkTimeline(timed, () => REPORT_BLOCK_SAMPLES);
  const kinds = playbackScenes(playback).map((scene) => scene.kind);
  timeline.scenes.forEach((scene, i) => (scene.kind = kinds[i]));
  return timeline;
}

// The playback copy of a raw report under the candidate kind set.
export function reportPlayback(raw = reportScript(), tables = TABLES) {
  const result = validateScript(JSON.stringify(raw), tables, REPORT);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.playback;
}

// What the model writes: the raw script.json, request.txt holding request
// (none when it is null) and every table under data/.
export function reportSources(raw = reportScript(), tables = TABLES, request = REQUEST_TEXT) {
  const files = new Map([["script.json", Buffer.from(JSON.stringify(raw))]]);
  if (request !== null) files.set("request.txt", Buffer.from(request));
  for (const [name, table] of Object.entries(tables)) files.set(`data/${name}.json`, tableFileBytes(table));
  return files;
}

// The project's files, by path relative to the project root: the check
// fixture's files for the playback copy and its timeline, with the sources.
export function reportFiles(raw = reportScript(), tables = TABLES, request = REQUEST_TEXT) {
  const playback = reportPlayback(raw, tables);
  return new Map([...checkFiles(playback, reportTimeline(playback)), ...reportSources(raw, tables, request)]);
}

// Writes each file of `files` under root.
export function writeFiles(root, files) {
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
}

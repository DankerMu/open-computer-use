// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The figures file's text (task 5.3, issue #973): figuresText over the
// report fixtures (tests/fixtures/report/), validated under the candidate
// kind set with the fixture tables, and placeholderIds. Expected values are
// the task 5.3 fixture's literals. figures.mjs and placeholderIds are
// imported inside the tests, so a missing module or export fails each test
// on its own.

import { test } from "node:test";
import assert from "node:assert/strict";
import { validateScript } from "../bin/script-schema.mjs";
import { REPORT, TABLES, batchBScript, batchCScript, batchDScript, reportScript } from "./fixtures/report/fixture.mjs";

const SHA256 = "0123456789abcdef".repeat(4);

// The parsed figures file of a raw report script, named r.mp4.
async function figuresOf(raw) {
  const { figuresText } = await import("../bin/figures.mjs");
  const validated = validateScript(JSON.stringify(raw), TABLES, REPORT);
  assert.ok(validated.ok, JSON.stringify(validated.errors));
  const text = figuresText(validated, TABLES, "r.mp4", SHA256);
  return { text, file: JSON.parse(text) };
}

const sceneOf = (file, kind) => {
  const found = file.scenes.filter((scene) => scene.kind === kind);
  assert.equal(found.length, 1, kind);
  return found[0];
};

const scene = (where, kind, narration, { items = [], cells = [] } = {}) => ({ where, kind, narration, items, cells, progress: null });

test("figuresText of the report fixture is the whole file, keys in order, as JSON.stringify(expected, null, 2) and a newline", async () => {
  const expected = {
    version: 1,
    video: "r.mp4",
    sha256: SHA256,
    items: [
      { id: "sales", label: "三季度销售额", text: "1260", unit: "万元", display: "1260万元", source: { quote: "三季度销售额1260万元" } },
      { id: "sales_ly", label: "去年同期销售额", text: "1068", unit: "万元", display: "1068万元", source: { quote: "去年同期1068万元" } },
      {
        id: "sales_growth",
        label: "销售额同比增长",
        text: "18",
        unit: "%",
        display: "18%",
        source: { op: "growth", of: ["sales", "sales_ly"], operands: ["1260万元", "1068万元"] },
      },
      { id: "east", label: "华东销售额", text: "630", unit: "万元", display: "630万元", source: { table: "q3-销售", row: "华东", column: "销售额" } },
    ],
    scenes: [
      scene("hook", "cover", [["三季度销售汇报"]]),
      scene("chapter 1 业绩, scene 1 (key-number)", "key-number", [["销售额1260万元", "同比增长18%"]], { items: ["sales", "sales_growth"] }),
      scene("chapter 1 业绩, scene 2 (trend)", "trend", [["月度走势"]], {
        cells: [
          { table: "monthly", row: "7月", column: "销售额", display: "400" },
          { table: "monthly", row: "8月", column: "销售额", display: "420" },
          { table: "monthly", row: "9月", column: "销售额", display: "440" },
        ],
      }),
      scene("chapter 2 区域, scene 1 (key-number)", "key-number", [["华东630万元", "去年1068万元"]], { items: ["east", "sales_ly"] }),
      scene("summary", "summary", [["销售额1260万元"]], { items: ["sales"] }),
      scene("end-card", "end-card", []),
    ],
  };
  const { text } = await figuresOf(reportScript());
  assert.equal(text, `${JSON.stringify(expected, null, 2)}\n`);
});

test("batch B: a kpi-grid's figures then compares, a target-progress's actual, target and percent, a share's whole then parts", async () => {
  const { file } = await figuresOf(batchBScript());
  assert.deepEqual(sceneOf(file, "kpi-grid").items, ["sales", "sales_growth", "east"]);
  const progress = sceneOf(file, "target-progress");
  assert.deepEqual(progress.items, ["q3_done", "q3_plan"]);
  assert.deepEqual(progress.progress, { actual: "q3_done", target: "q3_plan", display: "106.4%" });
  assert.deepEqual(progress.cells, []);
  const share = sceneOf(file, "share");
  assert.deepEqual(share.items, ["sales", "east", "south", "north"]);
  assert.equal(share.progress, null);
  assert.deepEqual(share.cells, []);
});

test("batch C: a ranking's items in series order, and a table chart's cells as drawn", async () => {
  const { file } = await figuresOf(batchCScript());
  const ranking = sceneOf(file, "ranking");
  assert.deepEqual(ranking.items, ["north", "east", "south"]);
  assert.deepEqual(ranking.cells, []);
  const chart = sceneOf(file, "chart");
  assert.deepEqual(chart.items, []);
  assert.deepEqual(chart.cells, [
    { table: "q3-销售", row: "华东", column: "完成率", display: "93%" },
    { table: "q3-销售", row: "华南", column: "完成率", display: "87.5%" },
    { table: "q3-销售", row: "华北", column: "完成率", display: "78.0%" },
  ]);
});

test("batch D: a table scene's ten non-empty cells, row by row in content order, text cells included", async () => {
  const { file } = await figuresOf(batchDScript());
  const at = (row, column, display) => ({ table: "q3-销售", row, column, display });
  const table = sceneOf(file, "table");
  assert.deepEqual(table.cells, [
    at("华北", "销售额", "180"),
    at("华北", "完成率", "78.0%"),
    at("华北", "备注", "新增门店"),
    at("西南", "销售额", "80"),
    at("西南", "完成率", "101%"),
    at("华东", "销售额", "630"),
    at("华东", "完成率", "93%"),
    at("华东", "备注", "重点区域"),
    at("华南", "销售额", "250"),
    at("华南", "完成率", "87.5%"),
  ]);
  assert.deepEqual(table.items, []);
  assert.equal(table.progress, null);
});

test("placeholderIds gives the ids in order with repeats, and [] for text without placeholders", async () => {
  const { placeholderIds } = await import("../bin/report-data.mjs");
  assert.deepEqual(placeholderIds("销售额{sales}，同比{sales_growth}，即{sales}"), ["sales", "sales_growth", "sales"]);
  assert.deepEqual(placeholderIds("月度走势"), []);
  assert.deepEqual(placeholderIds(""), []);
});

test("a placeholder in a named item's raw label joins the scene's items after its figure fields, and the item lists its expanded label", async () => {
  const { file } = await figuresOf(batchBScript((raw) => (raw.data.find((item) => item.id === "q3_plan").label = "计划{sales}")));
  assert.deepEqual(sceneOf(file, "target-progress").items, ["q3_done", "q3_plan", "sales"]);
  const plan = file.items.find((item) => item.id === "q3_plan");
  assert.equal(plan.label, "计划1260万元");
});

test("a scene's items: its figure fields, then its content text's placeholders, then its narration's, each once", async () => {
  const { file } = await figuresOf(
    batchBScript((raw) => {
      const share = raw.chapters[1].scenes[1];
      share.content.title = "区域{sales_ly}";
      share.narration = [["华东{east}", "增长{sales_growth}"]];
    }),
  );
  assert.deepEqual(sceneOf(file, "share").items, ["sales", "east", "south", "north", "sales_ly", "sales_growth"]);
});

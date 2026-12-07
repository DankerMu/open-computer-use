// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// resolveData and derivedLines of bin/report-data.mjs (task 2.3, issue
// #960) and expandText (task 2.4, issue #961), pure, over the committed
// fixture table tests/fixtures/data/q3-销售.json and inline tables. Every expected text, value and message
// comes from the task 2.3 fixture and the spec scenarios of "Every figure
// comes from a data item" and "Figures display as supplied"; every derived
// figure was worked out by hand (exact decimals, half away from zero), not
// by running the module.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { escapeLine } from "../bin/escape-line.mjs";
import { escapeLine as schemaEscapeLine } from "../bin/script-schema.mjs";
import { DATA_LIMIT, FIGURE_LIMIT, ITEM_ID, OF_LIMIT, OPS, UNIT, VALUE_TEXT, derivedLines, resolveData } from "../bin/report-data.mjs";
import { expandText } from "../bin/report-data.mjs";
import * as reportData from "../bin/report-data.mjs";
import { ECHO_LIMIT, echoLine } from "../bin/escape-line.mjs";
import { LIMITS } from "../bin/script-schema.mjs";

const Q3 = JSON.parse(readFileSync(new URL("./fixtures/data/q3-销售.json", import.meta.url), "utf8"));
const TABLES = { "q3-销售": Q3 };
// A second table with a text cell and an empty cell of its own.
const INLINE = {
  version: 1,
  source: { file: "门店.csv", sheet: null, sha256: "0".repeat(64) },
  label_header: "项目",
  columns: ["数量", "说明"],
  rows: [
    { label: "门店", cells: [{ value: 42, text: "42", unit: "" }, { value: null, text: "待定", unit: "" }] },
    { label: "仓库", cells: [null, null] },
  ],
};

const quoted = (id, value, unit, quote = `${value}${unit}`) => ({ id, label: id, unit, value, quote });
const fromCell = (id, unit, table, row, column) => ({ id, label: id, unit, from: { table, row, column } });
const derived = (id, unit, op, of) => ({ id, label: id, unit, derive: { op, of } });
const ITEM_LIMIT_HINT = "the limit is 12, so ask the user for a larger unit";

function resolved(data, tables = TABLES) {
  const result = resolveData(data, tables);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  return result.items;
}

function errors(data, tables = TABLES) {
  const result = resolveData(data, tables);
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "items"), false);
  return result.errors;
}

// The one error of a data set whose failing item is `id`.
function refused(data, id, message, tables = TABLES) {
  assert.deepEqual(errors(data, tables), [{ index: data.findIndex((item) => item.id === id), id, message }]);
}

const displayOf = (data, id, tables) => resolved(data, tables)[id].display;

// --- exports ----------------------------------------------------------------

test("the exported patterns, operations and figure limit", () => {
  assert.equal(ITEM_ID.source, "^[a-z][a-z0-9_]{0,31}$");
  assert.equal(VALUE_TEXT.source, "^-?[0-9]+(\\.[0-9]+)?$");
  assert.deepEqual(OPS, ["sum", "diff", "product", "ratio", "growth", "pp-diff"]);
  assert.equal(FIGURE_LIMIT, 12);
  assert.equal(UNIT.source, "^(?![\\s.．+\\p{Pd}−±])[^\\p{N}\\p{Cc}\\p{Cf}\\p{Co}\\p{Cs}\\p{Default_Ignorable_Code_Point}]*$");
  assert.equal(UNIT.flags, "u");
  assert.equal(DATA_LIMIT, 200);
  assert.equal(OF_LIMIT, 50);
});

// --- spec scenarios ---------------------------------------------------------

test("Quote does not contain the value and unit", () => {
  refused([quoted("sales", "1260", "亿元", "季度销售额1260万元")], "sales", "data item sales: 1260亿元 does not occur in its quote");
});

test("Thousands separators in the quote", () => {
  const items = resolved([quoted("sales", "1260", "万元", "销售额1,260万元")]);
  assert.deepEqual({ ...items.sales }, {
    id: "sales",
    label: "sales",
    unit: "万元",
    value: 1260,
    text: "1260",
    display: "1260万元",
    source: { quote: "销售额1,260万元" },
  });
});

test("Half as a percent", () => {
  const data = [
    quoted("clients", "42", "家", "客户42家"),
    quoted("east_share", "50", "%", "其中华东区占一半"),
    derived("east_clients", "家", "product", ["clients", "east_share"]),
  ];
  const items = resolved(data);
  assert.equal(items.east_share.display, "50%");
  assert.equal(items.east_clients.display, "21家");
});

test("Growth computed by the kit", () => {
  const data = [quoted("sales", "1260", "万元"), quoted("sales_ly", "1068", "万元"), derived("sales_growth", "%", "growth", ["sales", "sales_ly"])];
  const items = resolved(data);
  assert.deepEqual({ ...items.sales_growth }, {
    id: "sales_growth",
    label: "sales_growth",
    unit: "%",
    value: 18,
    text: "18",
    display: "18%",
    source: { op: "growth", of: ["sales", "sales_ly"], operands: ["1260万元", "1068万元"] },
  });
});

test("Percentage difference uses pp-diff", () => {
  const rates = [quoted("collection", "93", "%"), quoted("collection_last", "88", "%")];
  refused([...rates, derived("d", "%", "diff", ["collection", "collection_last"])], "d", "data item d: diff cannot take % items; use pp-diff");
  assert.equal(displayOf([...rates, derived("d", "个百分点", "pp-diff", ["collection", "collection_last"])], "d"), "5个百分点");
});

test("Derivation cycle", () => {
  const data = [derived("a", "万元", "sum", ["b", "c"]), derived("b", "万元", "sum", ["a", "c"]), quoted("c", "1", "万元")];
  assert.deepEqual(errors(data), [{ index: 0, id: "a", message: "data: cycle a → b → a" }]);
});

test("Table cell resolves", () => {
  const items = resolved([fromCell("east", "万元", "q3-销售", "华东", "销售额")]);
  assert.deepEqual({ ...items.east }, {
    id: "east",
    label: "east",
    unit: "万元",
    value: 630,
    text: "630",
    display: "630万元",
    source: { table: "q3-销售", row: "华东", column: "销售额" },
  });
});

test("Unknown table column", () => {
  refused([fromCell("east", "万元", "q3-销售", "华东", "回款")], "east", "data item east: 回款 is not a column of q3-销售 (columns: 销售额, 完成率, 备注)");
});

test("Trailing zero kept", () => {
  assert.equal(displayOf([quoted("profit", "3.50", "亿元")], "profit"), "3.50亿元");
});

test("Percentage rounding", () => {
  const ratioOf = (part) => displayOf([quoted("part", part, "元"), quoted("whole", "10000", "元"), derived("r", "%", "ratio", ["part", "whole"])], "r");
  assert.equal(ratioOf("8400"), "84%");
  assert.equal(ratioOf("8437"), "84.4%");
  assert.equal(ratioOf("8425"), "84.3%");
});

test("Derived count rounding", () => {
  const data = [quoted("clients", "43", "家"), quoted("share", "50", "%"), derived("east_clients", "家", "product", ["clients", "share"])];
  assert.equal(displayOf(data, "east_clients"), "22家");
});

// --- the quote rule ---------------------------------------------------------

function quoteCase(value, unit, quote, passes) {
  const data = [quoted("x", value, unit, quote)];
  if (passes) assert.equal(displayOf(data, "x"), `${value}${unit}`, JSON.stringify(quote));
  else refused(data, "x", `data item x: ${value}${unit} does not occur in its quote`);
}

test("the quote rule: whitespace between the value and a non-empty unit", () => {
  quoteCase("1260", "万元", "1260 万元", true);
  quoteCase("1260", "万元", "1260\t万元", true);
  quoteCase("1260", "万元", "1260　万元", true);
  quoteCase("1260", "万元", "1260  \t万元", true);
  quoteCase("1260", "万元", "1260\n万元", false);
});

test("the quote rule: a digit, point or sign before the value", () => {
  quoteCase("1260", "万元", "11260万元", false);
  quoteCase("5", "%", "-5%", false);
  quoteCase("5", "%", "－5%", false);
  quoteCase("5", "%", "−5%", false);
  quoteCase("5", "%", ".5%", false);
  quoteCase("-5", "%", "下降-5%", true);
  quoteCase("5", "%", "–5%", false);
  quoteCase("5", "%", "负5%", false);
  quoteCase("5", "%", "±5%", false);
  quoteCase("5", "%", "⁻5%", false);
  quoteCase("5", "%", "₋5%", false);
  quoteCase("5", "%", "+5%", true);
  quoteCase("260", "万元", "１260万元", false);
  quoteCase("5", "万元", "1．5万元", false);
  // A later occurrence counts when an earlier one does not.
  quoteCase("1260", "万元", "去年11260万元，今年1260万元", true);
});

test("the quote rule: the tail of a grouped number never matches", () => {
  quoteCase("260", "万元", "1 260万元", false);
  quoteCase("260", "万元", "1\t260万元", false);
  quoteCase("260", "万元", "1　260万元", false);
  quoteCase("26", "万元", "1,26万元", false);
  quoteCase("26", "万元", "1，26万元", false);
  quoteCase("260", "万元", "1  260万元", false);
  quoteCase("260", "万元", "1, 260万元", false);
  quoteCase("260", "万元", "1\u00a0260万元", false);
  quoteCase("260", "万元", "1'260万元", false);
  quoteCase("260", "万元", "1’260万元", false);
  // A separator or space after a non-digit is no group.
  quoteCase("260", "万元", "华东 260万元", true);
  quoteCase("260", "万元", "华东，260万元", true);
});

test("the quote rule: what follows the value", () => {
  quoteCase("3.5", "亿元", "3.50亿元", false);
  quoteCase("42", "", "421家", false);
  quoteCase("42", "", "42家", true);
  quoteCase("42", "", "42.5家", false);
  quoteCase("42", "", "42 家", true);
  quoteCase("42", "", "共42.", true);
  quoteCase("1", "", "1 260", false);
  quoteCase("1", "", "1　260", false);
});

test("the quote rule: format characters are deleted first", () => {
  // Zero-width space and soft hyphen.
  for (const mark of ["\u200b", "\u00ad"]) {
    quoteCase("260", "万元", `1${mark}260万元`, false);
    quoteCase("1260", "万元", `1${mark}260万元`, true);
  }
  quoteCase("1", "", "1\u200b260", false);
});

test("the quote rule: default-ignorable characters are deleted too", () => {
  // Combining grapheme joiner and Hangul filler.
  for (const mark of ["\u034f", "\u3164"]) {
    refused([quoted("a", "260", "", `1${mark}260`)], "a", "data item a: 260 does not occur in its quote");
    assert.equal(displayOf([quoted("a", "1260", "", `1${mark}260`)], "a"), "1260");
    refused([quoted("a", "260", "\u4e07\u5143", `1${mark}260\u4e07\u5143`)], "a", "data item a: 260\u4e07\u5143 does not occur in its quote");
    assert.equal(displayOf([quoted("a", "1260", "\u4e07\u5143", `1${mark}260\u4e07\u5143`)], "a"), "1260\u4e07\u5143");
  }
});

test("the quote rule: a magnitude or percent sign after the match", () => {
  quoteCase("3", "万", "规模达3万亿元", false);
  quoteCase("3", "万", "3万 亿元", false);
  quoteCase("3", "万", "3万\u3000亿元", false);
  quoteCase("3", "", "规模达3万亿元", false);
  quoteCase("5", "千", "5千万元", false);
  quoteCase("5", "个", "提高5个百分点", false);
  quoteCase("93", "", "93%", false);
  quoteCase("93", "", "93 ％", false);
  quoteCase("93", "", "93‰", false);
  quoteCase("42", "", "42５", false);
  quoteCase("1260", "万元", "1260万元，同比", true);
});

test("the quote rule: thousands separators", () => {
  quoteCase("1260", "万元", "销售额1,260万元", true);
  quoteCase("1260", "万元", "1，260万元", true);
  quoteCase("126", "万元", "1,26万元", false);
  quoteCase("12345678", "元", "12,345,678元", true);
  quoteCase("1260", "万元", "1,2600万元", false);
  quoteCase("12600", "元", "1,2600元", false);
});

test("the quote rule: 一半 only for a % item whose value is exactly 50", () => {
  quoteCase("50", "%", "一半", true);
  quoteCase("50.0", "%", "一半", false);
  quoteCase("50", "家", "一半", false);
});

test("the quote rule: value and unit match literally", () => {
  quoteCase("3.5", "亿元", "3x5亿元", false);
  quoteCase("5", "(元)", "5(元)", true);
});

// --- from failures ----------------------------------------------------------

test("from: an unknown table lists the imports in the map's order", () => {
  const data = [fromCell("east", "万元", "q3-xx", "华东", "销售额")];
  refused(data, "east", "data item east: table q3-xx is not imported (imported: q3-销售)");
  refused(data, "east", "data item east: table q3-xx is not imported (imported: none)", {});
  refused(data, "east", "data item east: table q3-xx is not imported (imported: 门店, q3-销售)", { 门店: INLINE, "q3-销售": Q3 });
});

test("from: an unknown row lists the rows", () => {
  refused([fromCell("east", "万元", "q3-销售", "东北", "销售额")], "east", "data item east: 东北 is not a row of q3-销售 (rows: 华东, 华南, 华北, 华中, 西南, 合计)");
});

test("from: an empty cell and a text cell", () => {
  refused([fromCell("east", "", "q3-销售", "西南", "备注")], "east", "data item east: q3-销售 row 西南, column 备注 is empty");
  refused([fromCell("east", "", "q3-销售", "华东", "备注")], "east", "data item east: q3-销售 row 华东, column 备注 is text, not a number");
  const tables = { "q3-销售": Q3, 门店: INLINE };
  refused([fromCell("east", "", "门店", "仓库", "数量")], "east", "data item east: 门店 row 仓库, column 数量 is empty", tables);
  refused([fromCell("east", "", "门店", "门店", "说明")], "east", "data item east: 门店 row 门店, column 说明 is text, not a number", tables);
});

test("from: a % cell needs a % item; a cell with no unit takes any unit", () => {
  refused([fromCell("east", "万元", "q3-销售", "华东", "完成率")], "east", "data item east: q3-销售 row 华东, column 完成率 is in %, but the item's unit is 万元");
  refused([fromCell("east", "", "q3-销售", "华东", "完成率")], "east", "data item east: q3-销售 row 华东, column 完成率 is in %, but the item's unit is no unit");
  const items = resolved([fromCell("rate", "%", "q3-销售", "华东", "完成率"), fromCell("north", "%", "q3-销售", "华北", "完成率"), fromCell("stores", "家", "门店", "门店", "数量")], {
    "q3-销售": Q3,
    门店: INLINE,
  });
  assert.equal(items.rate.display, "93%");
  assert.equal(items.rate.value, 93);
  // The stored text, trailing zero and all.
  assert.equal(items.north.display, "78.0%");
  assert.equal(items.north.value, 78);
  assert.equal(items.stores.display, "42家");
});

test("from: constructor and __proto__ are never inherited", () => {
  refused([fromCell("east", "万元", "constructor", "华东", "销售额")], "east", "data item east: table constructor is not imported (imported: q3-销售)");
  refused([fromCell("east", "万元", "__proto__", "华东", "销售额")], "east", "data item east: table __proto__ is not imported (imported: q3-销售)");
  refused([fromCell("east", "万元", "q3-销售", "constructor", "销售额")], "east", "data item east: constructor is not a row of q3-销售 (rows: 华东, 华南, 华北, 华中, 西南, 合计)");
  refused([fromCell("east", "万元", "q3-销售", "华东", "constructor")], "east", "data item east: constructor is not a column of q3-销售 (columns: 销售额, 完成率, 备注)");
});

test("from: echoed names are escaped onto one line", () => {
  refused([fromCell("east", "万元", "q3-销售", "东\n北", "销售额")], "east", "data item east: 东\\n北 is not a row of q3-销售 (rows: 华东, 华南, 华北, 华中, 西南, 合计)");
});

// --- operations -------------------------------------------------------------

test("one passing case of each operation", () => {
  const data = [
    quoted("a", "1260", "万元"),
    quoted("b", "240", "万元"),
    quoted("c", "300", "万元"),
    quoted("ly", "1068", "万元"),
    quoted("share", "50", "%"),
    quoted("rate", "93", "%"),
    quoted("rate_ly", "88", "%"),
    derived("s", "万元", "sum", ["a", "b", "c"]),
    derived("d", "万元", "diff", ["a", "ly"]),
    derived("p", "万元", "product", ["a", "share"]),
    derived("r", "%", "ratio", ["b", "c"]),
    derived("g", "%", "growth", ["a", "ly"]),
    derived("pp", "个百分点", "pp-diff", ["rate", "rate_ly"]),
  ];
  const items = resolved(data);
  assert.deepEqual(
    ["s", "d", "p", "r", "g", "pp"].map((id) => items[id].display),
    ["1800万元", "192万元", "630万元", "80%", "18%", "5个百分点"],
  );
});

test("arithmetic is exact and keeps the operands' decimal count", () => {
  assert.equal(displayOf([quoted("a", "0.1", ""), quoted("b", "0.2", ""), derived("s", "", "sum", ["a", "b"])], "s"), "0.3");
  // A double with Math.round gives 1.00元 and 100.4%.
  assert.equal(displayOf([quoted("a", "2.01", "元"), quoted("p", "50", "%"), derived("x", "元", "product", ["a", "p"])], "x"), "1.01元");
  assert.equal(displayOf([quoted("a", "1.0045", "元"), quoted("b", "1", "元"), derived("r", "%", "ratio", ["a", "b"])], "r"), "100.5%");
  const items = resolved([quoted("a", "1.50", "亿元"), quoted("b", "2", "亿元"), derived("s", "亿元", "sum", ["a", "b"])]);
  assert.equal(items.s.display, "3.50亿元");
  assert.equal(items.s.text, "3.50");
  assert.equal(items.s.value, 3.5);
  assert.equal(displayOf([quoted("a", "1.5", "亿元"), quoted("b", "2.25", "亿元"), derived("s", "亿元", "sum", ["a", "b"])], "s"), "3.75亿元");
});

test("rounding: half away from zero, and zero has no sign", () => {
  assert.equal(displayOf([quoted("a", "1", "元"), quoted("b", "3", "元"), derived("r", "%", "ratio", ["a", "b"])], "r"), "33.3%");
  // (391 − 400) × 100 ÷ 400 = −2.25.
  assert.equal(displayOf([quoted("now", "391", "元"), quoted("base", "400", "元"), derived("g", "%", "growth", ["now", "base"])], "g"), "-2.3%");
  const zero = resolved([quoted("a", "5", "元"), quoted("b", "5", "元"), derived("d", "元", "diff", ["a", "b"])]).d;
  assert.deepEqual([zero.text, zero.display, zero.value], ["0", "0元", 0]);
  assert.equal(displayOf([quoted("a", "3", "元"), quoted("b", "5", "元"), derived("d", "元", "diff", ["a", "b"])], "d"), "-2元");
  assert.equal(displayOf([quoted("a", "1.50", "元"), quoted("b", "1.5", "元"), derived("d", "元", "diff", ["a", "b"])], "d"), "0.00元");
  // (9999.996 − 10000) × 100 ÷ 10000 = −0.00004, which rounds to 0.
  assert.equal(displayOf([quoted("now", "9999.996", "元"), quoted("base", "10000", "元"), derived("g", "%", "growth", ["now", "base"])], "g"), "0%");
  // −1 × 10 ÷ 100 = −0.1, which rounds to 0 at no decimals.
  assert.equal(displayOf([quoted("a", "-1", "元"), quoted("p", "10", "%"), derived("x", "元", "product", ["a", "p"])], "x"), "0元");
  // −2.5 × 50 ÷ 100 = −1.25, which rounds to −1.3 at one decimal.
  assert.equal(displayOf([quoted("a", "-2.5", "元"), quoted("p", "50", "%"), derived("x", "元", "product", ["a", "p"])], "x"), "-1.3元");
  // Ties that a float misses (145 × 100 ÷ 10000 and 2.9 × 50 ÷ 100 both
  // round to 1.4 in binary): exactly 1.45, so 1.5.
  assert.equal(displayOf([quoted("a", "145", "元"), quoted("b", "10000", "元"), derived("r", "%", "ratio", ["a", "b"])], "r"), "1.5%");
  assert.equal(displayOf([quoted("a", "2.9", "元"), quoted("p", "50", "%"), derived("x", "元", "product", ["a", "p"])], "x"), "1.5元");
  // 93 − 78.0 = 15.0, which drops its .0.
  const rates = [fromCell("east", "%", "q3-销售", "华东", "完成率"), fromCell("north", "%", "q3-销售", "华北", "完成率")];
  assert.equal(displayOf([...rates, derived("gap", "个百分点", "pp-diff", ["east", "north"])], "gap"), "15个百分点");
});

test("a chain uses each operand's displayed text", () => {
  const items = resolved([
    quoted("a", "600", "万元"),
    quoted("b", "660", "万元"),
    quoted("ly", "1068", "万元"),
    derived("s", "万元", "sum", ["a", "b"]),
    derived("g", "%", "growth", ["s", "ly"]),
  ]);
  assert.equal(items.g.display, "18%");
  assert.deepEqual(items.g.source.operands, ["1260万元", "1068万元"]);
  // 43 × 50% is 21.5, shown as 22; growth over 20 uses 22 (10%), not 21.5 (7.5%).
  const rounded = resolved([
    quoted("clients", "43", "家"),
    quoted("share", "50", "%"),
    quoted("base", "20", "家"),
    derived("east", "家", "product", ["clients", "share"]),
    derived("g", "%", "growth", ["east", "base"]),
  ]);
  assert.equal(rounded.g.display, "10%");
  assert.deepEqual(rounded.g.source.operands, ["22家", "20家"]);
});

test("operand counts and unknown items", () => {
  const two = [quoted("a", "1", "元"), quoted("b", "2", "元"), quoted("c", "3", "元")];
  refused([...two, derived("g", "%", "growth", ["a", "b", "c"])], "g", "data item g: growth takes 2 items, got 3");
  refused([...two, derived("s", "元", "sum", ["a"])], "s", "data item s: sum takes 2 or more items, got 1");
  refused([...two, derived("d", "元", "diff", ["a"])], "d", "data item d: diff takes 2 items, got 1");
  refused([...two, derived("g", "%", "growth", ["a", "foo"])], "g", "data item g: names unknown item foo");
  refused([...two, derived("g", "%", "growth", ["constructor", "a"])], "g", "data item g: names unknown item constructor");
});

test("sum and diff refuse % and 个百分点 items, then mixed units", () => {
  const data = [quoted("a", "1", "万元"), quoted("b", "2", "家"), quoted("pct", "5", "%"), quoted("pts", "3", "个百分点"), quoted("pts2", "1", "个百分点")];
  refused([...data, derived("d", "%", "diff", ["pct", "a"])], "d", "data item d: diff cannot take % items; use pp-diff");
  refused([...data, derived("d", "个百分点", "sum", ["pts", "pts2"])], "d", "data item d: sum cannot take 个百分点 items; use pp-diff");
  refused([...data, derived("d", "个百分点", "diff", ["pts", "pts2"])], "d", "data item d: diff cannot take 个百分点 items; use pp-diff");
  refused([...data, derived("s", "万元", "sum", ["a", "b", "a"])], "s", "data item s: sum mixes units: a (万元), b (家)");
  refused([...data, derived("s", "万元", "diff", ["a", "b"])], "s", "data item s: diff mixes units: a (万元), b (家)");
  refused([...data, derived("s", "%", "ratio", ["a", "b"])], "s", "data item s: ratio mixes units: a (万元), b (家)");
  refused([...data, derived("s", "%", "growth", ["a", "b"])], "s", "data item s: growth mixes units: a (万元), b (家)");
});

test("product and pp-diff operand rules", () => {
  const data = [quoted("a", "1", "%"), quoted("b", "2", "家"), quoted("n", "3", ""), quoted("pts", "4", "个百分点"), quoted("w", "5", "万元")];
  refused([...data, derived("p", "家", "product", ["w", "b"])], "p", "data item p: product takes a % item second; b is in 家");
  refused([...data, derived("p", "万元", "product", ["w", "n"])], "p", "data item p: product takes a % item second; n is in no unit");
  // Swapped: the % item first, and the 家 item second, both wrong.
  refused([...data, derived("p", "家", "product", ["a", "b"])], "p", "data item p: product cannot take a % or 个百分点 item first; a is in %");
  refused([...data, derived("p", "个百分点", "product", ["pts", "b"])], "p", "data item p: product cannot take a % or 个百分点 item first; pts is in 个百分点");
  refused([...data, derived("p", "个百分点", "pp-diff", ["w", "a"])], "p", "data item p: pp-diff takes two % items; w is in 万元");
  refused([...data, derived("p", "个百分点", "pp-diff", ["a", "n"])], "p", "data item p: pp-diff takes two % items; n is in no unit");
});

test("the item's own unit must be the operation's", () => {
  const data = [quoted("a", "4", "万元"), quoted("b", "2", "万元"), quoted("pct", "50", "%"), quoted("r1", "9", "%"), quoted("r2", "8", "%")];
  refused([...data, derived("g", "元", "growth", ["a", "b"])], "g", "data item g: its unit is 元, but growth gives %");
  refused([...data, derived("s", "元", "sum", ["a", "b"])], "s", "data item s: its unit is 元, but sum gives 万元");
  refused([...data, derived("p", "%", "product", ["a", "pct"])], "p", "data item p: its unit is %, but product gives 万元");
  refused([...data, derived("p", "%", "pp-diff", ["r1", "r2"])], "p", "data item p: its unit is %, but pp-diff gives 个百分点");
  refused([...data, derived("r", "", "ratio", ["a", "b"])], "r", "data item r: its unit is no unit, but ratio gives %");
});

test("a zero divisor", () => {
  const data = [quoted("part", "3", "万元"), quoted("w", "0", "万元"), quoted("z", "0.00", "万元"), quoted("b", "0", "万元")];
  refused([...data, derived("r", "%", "ratio", ["part", "w"])], "r", "data item r: ratio divides by w, which is 0");
  refused([...data, derived("r", "%", "ratio", ["part", "z"])], "r", "data item r: ratio divides by z, which is 0");
  refused([...data, derived("g", "%", "growth", ["part", "b"])], "g", "data item g: growth divides by b, which is 0");
  // A zero part is fine.
  assert.equal(displayOf([...data, derived("r", "%", "ratio", ["w", "part"])], "r"), "0%");
});

test("check order within an item", () => {
  const data = [quoted("pct", "5", "%"), quoted("w", "1", "万元"), quoted("b", "2", "家"), quoted("zero", "0", "万元")];
  refused([...data, derived("d", "万元", "diff", ["pct", "w"])], "d", "data item d: diff cannot take % items; use pp-diff");
  refused([...data, derived("g", "%", "growth", ["w", "foo", "b"])], "g", "data item g: growth takes 2 items, got 3");
  refused([...data, derived("p", "家", "product", ["pct", "b"])], "p", "data item p: product cannot take a % or 个百分点 item first; pct is in %");
  refused([...data, derived("g", "元", "growth", ["w", "b"])], "g", "data item g: growth mixes units: w (万元), b (家)");
  refused([...data, derived("r", "元", "ratio", ["w", "zero"])], "r", "data item r: its unit is 元, but ratio gives %");
  refused([quoted("s", "1234567890123", "万元", "销售额1234567890124万元")], "s", "data item s: 1234567890123万元 does not occur in its quote");
  const twice = [quoted("a", "1", "元"), quoted("sales", "2", "元"), quoted("b", "3", "元"), quoted("sales", "1234567890123", "万元", "无")];
  assert.deepEqual(errors(twice), [{ index: 3, id: "sales", message: "data item sales: is listed twice, at data[1] and data[3]" }]);
});

// --- dependents and cycles --------------------------------------------------

test("an item over a failed operand is not reported", () => {
  const data = [quoted("a", "1260", "万元", "无"), quoted("b", "1068", "万元"), derived("g", "%", "growth", ["a", "b"]), derived("h", "%", "growth", ["g", "g"])];
  refused(data, "a", "data item a: 1260万元 does not occur in its quote");
  const long = [quoted("big", "12345678901234", "元"), quoted("b", "1", "元"), derived("s", "元", "sum", ["big", "b"])];
  refused(long, "big", `data item big: displays 12345678901234元, 15 characters; ${ITEM_LIMIT_HINT}`);
});

test("a three-item cycle reports once, at its first item in data order", () => {
  const data = [
    derived("dep", "万元", "sum", ["b", "z"]),
    quoted("z", "1", "万元"),
    derived("a", "万元", "sum", ["b", "z"]),
    derived("b", "万元", "sum", ["c", "z"]),
    derived("c", "万元", "sum", ["a", "z"]),
  ];
  assert.deepEqual(errors(data), [{ index: 2, id: "a", message: "data: cycle a → b → c → a" }]);
});

test("two separate cycles report twice, in data order", () => {
  const data = [
    derived("a", "万元", "sum", ["b", "z"]),
    derived("b", "万元", "sum", ["a", "z"]),
    derived("c", "万元", "sum", ["d", "z"]),
    derived("d", "万元", "sum", ["c", "z"]),
    quoted("z", "1", "万元"),
  ];
  assert.deepEqual(errors(data), [
    { index: 0, id: "a", message: "data: cycle a → b → a" },
    { index: 2, id: "c", message: "data: cycle c → d → c" },
  ]);
});

test("a cycle whose first member also names a failing item still reports the cycle", () => {
  const data = [
    derived("a", "万元", "sum", ["bad", "b"]),
    derived("b", "万元", "sum", ["a", "z"]),
    quoted("bad", "5", "万元", "无"),
    quoted("z", "1", "万元"),
  ];
  assert.deepEqual(errors(data), [
    { index: 0, id: "a", message: "data: cycle a → b → a" },
    { index: 2, id: "bad", message: "data item bad: 5万元 does not occur in its quote" },
  ]);
});

test("a loop through an item that failed its source is not a loop", () => {
  const data = [derived("a", "万元", "sum", ["b", "z"]), derived("b", "万元", "sum", ["a", "foo"]), quoted("z", "1", "万元")];
  refused(data, "b", "data item b: names unknown item foo");
});

test("an item that names itself is a cycle", () => {
  refused([derived("a", "万元", "sum", ["a", "z"]), quoted("z", "1", "万元")], "a", "data: cycle a → a");
});

test("a second loop through a reported item is not reported again", () => {
  const data = [
    derived("a", "万元", "sum", ["b", "c"]),
    derived("b", "万元", "sum", ["a", "z"]),
    derived("c", "万元", "sum", ["a", "z"]),
    quoted("z", "1", "万元"),
  ];
  assert.deepEqual(errors(data), [{ index: 0, id: "a", message: "data: cycle a → b → a" }]);
});

// --- limits -----------------------------------------------------------------

test("a unit holds no digit and starts with no space, point or sign", () => {
  for (const unit of ["5万元", ".5万元", " 万元", "-元", "½万元"]) {
    refused([quoted("a", "1", unit, "无")], "a", `data item a: unit ${unit} holds a number, control, format or default-ignorable character, or starts with a space, a point or a sign`);
  }
  for (const unit of ["万元", "%", "个百分点", ""]) assert.equal(displayOf([quoted("a", "1", unit)], "a"), `1${unit}`);
  // After the duplicate check, before the source.
  assert.deepEqual(errors([quoted("a", "1", "元"), quoted("a", "1", "5元")]), [{ index: 1, id: "a", message: "data item a: is listed twice, at data[0] and data[1]" }]);
  refused([fromCell("a", "5万元", "q3-xx", "华东", "销售额")], "a", "data item a: unit 5万元 holds a number, control, format or default-ignorable character, or starts with a space, a point or a sign");
});

test("a unit holds no control, format or default-ignorable character", () => {
  // Zero-width space, soft hyphen, word joiner, BOM and combining grapheme joiner.
  for (const unit of ["万​元", "万­元", "万⁠元", "﻿元", "万͏元"]) {
    assert.equal(UNIT.test(unit), false, JSON.stringify(unit));
    refused(
      [quoted("a", "1", unit, "无")],
      "a",
      `data item a: unit ${unit} holds a number, control, format or default-ignorable character, or starts with a space, a point or a sign`,
    );
  }
  for (const unit of ["万元", "%", "个百分点", ""]) assert.equal(UNIT.test(unit), true, JSON.stringify(unit));
});

test("data holds at most 200 items, and one of at most 50", () => {
  const many = (count) => Array.from({ length: count }, (_, i) => quoted(`i${i}`, "1", "元"));
  assert.equal(Object.keys(resolved(many(200))).length, 200);
  // Nothing else is checked: the failing first item is not reported.
  const over = [quoted("i0", "1", "元", "无"), ...many(201).slice(1)];
  assert.deepEqual(errors(over), [{ index: 200, id: "i200", message: "data: has 201 items; the limit is 200" }]);
  const ids = (count) => Array.from({ length: count }, (_, i) => `i${i}`);
  assert.equal(displayOf([...many(51), derived("s", "元", "sum", ids(50))], "s"), "50元");
  refused([...many(51), derived("s", "元", "sum", ids(51))], "s", "data item s: sum takes at most 50 items, got 51");
  refused([...many(51), derived("g", "%", "growth", ids(51))], "g", "data item g: growth takes at most 50 items, got 51");
});

test("a 200-deep sum chain resolves", () => {
  // c198 = sum(c197, one), …, c1 = sum(c0, one), listed deepest first.
  const chain = Array.from({ length: 198 }, (_, i) => derived(`c${198 - i}`, "元", "sum", [`c${197 - i}`, "one"]));
  const data = [...chain, quoted("c0", "1", "元"), quoted("one", "1", "元")];
  assert.equal(data.length, 200);
  assert.equal(displayOf(data, "c198"), "199元");
});

test("the 12-code-point limit, for a value item and a derived item", () => {
  assert.equal(displayOf([quoted("s", "1234567890", "万元")], "s"), "1234567890万元");
  refused([quoted("s", "12345678901", "万元")], "s", `data item s: displays 12345678901万元, 13 characters; ${ITEM_LIMIT_HINT}`);
  refused([quoted("s", "1234567890123", "万元")], "s", `data item s: displays 1234567890123万元, 15 characters; ${ITEM_LIMIT_HINT}`);
  const half = [quoted("a", "5000000000", "元"), quoted("b", "5000000000", "元")];
  assert.equal(displayOf([...half, derived("s", "元", "sum", ["a", "b"])], "s"), "10000000000元");
  const whole = [quoted("a", "50000000000", "元"), quoted("b", "50000000000", "元")];
  refused([...whole, derived("s", "元", "sum", ["a", "b"])], "s", `data item s: displays 100000000000元, 13 characters; ${ITEM_LIMIT_HINT}`);
  // A table cell, too, whatever scene uses it.
  refused([fromCell("t", "万元万元万元万元万元", "q3-销售", "合计", "销售额")], "t", `data item t: displays 1260万元万元万元万元万元, 14 characters; ${ITEM_LIMIT_HINT}`);
});

test("a duplicate id is reported at each later occurrence", () => {
  const data = [quoted("sales", "1", "元"), quoted("sales", "2", "元"), quoted("sales", "3", "元")];
  assert.deepEqual(errors(data), [
    { index: 1, id: "sales", message: "data item sales: is listed twice, at data[0] and data[1]" },
    { index: 2, id: "sales", message: "data item sales: is listed twice, at data[0] and data[2]" },
  ]);
});

test("errors from several items come in data order", () => {
  const data = [
    derived("s", "元", "sum", ["a", "b"]),
    quoted("a", "1", "万元"),
    quoted("b", "2", "万元"),
    quoted("c", "3", "万元", "无"),
    fromCell("e", "万元", "q3-xx", "华东", "销售额"),
    derived("g", "%", "growth", ["a", "foo"]),
  ];
  assert.deepEqual(errors(data), [
    { index: 0, id: "s", message: "data item s: its unit is 元, but sum gives 万元" },
    { index: 3, id: "c", message: "data item c: 3万元 does not occur in its quote" },
    { index: 4, id: "e", message: "data item e: table q3-xx is not imported (imported: q3-销售)" },
    { index: 5, id: "g", message: "data item g: names unknown item foo" },
  ]);
});

// --- shape ------------------------------------------------------------------

test("items has a null prototype and data order", () => {
  const items = resolved([
    derived("g", "%", "growth", ["sales", "sales_ly"]),
    quoted("sales", "1260", "万元"),
    quoted("constructor", "1", "家"),
    quoted("sales_ly", "1068", "万元"),
  ]);
  assert.equal(Object.getPrototypeOf(items), null);
  assert.deepEqual(Object.keys(items), ["g", "sales", "constructor", "sales_ly"]);
  assert.equal(items.constructor.display, "1家");
});

test("derivedLines lists each derived item with its operands' display text", () => {
  const items = resolved([
    quoted("sales", "1260", "万元"),
    quoted("sales_ly", "1068", "万元"),
    derived("sales_growth", "%", "growth", ["sales", "sales_ly"]),
    fromCell("east", "万元", "q3-销售", "华东", "销售额"),
    derived("sales_diff", "万元", "diff", ["sales", "sales_ly"]),
  ]);
  assert.deepEqual(derivedLines(items), ["sales_growth = growth(1260万元, 1068万元) = 18%", "sales_diff = diff(1260万元, 1068万元) = 192万元"]);
  assert.deepEqual(derivedLines(resolved([quoted("a", "1", "元")])), []);
});

// --- the escapeLine move ----------------------------------------------------

test("script-schema.mjs re-exports escape-line.mjs's escapeLine", () => {
  assert.equal(schemaEscapeLine, escapeLine);
  assert.equal(escapeLine("a\nb\tc "), "a\\nb\\tc\\u2028");
});

// --- expandText (task 2.4, issue #961) --------------------------------------
//
// Every expected text and problem below is written out from the task 2.4
// fixture and the spec scenarios of "Narration and on-screen text carry
// figures only by placeholder", not taken from the module's output.

const BRACES = "has { or } outside a placeholder {<id>}";
const touches = (id) => `{${id}} touches the figure next to it; put words or punctuation between them`;
const unsuggested = (figure) => `has the bare figure ${figure}; add it to data and use its placeholder`;

// Unitless a = 1, b = x = 260; c = 3万; and figures with units.
const ITEMS = resolved([
  quoted("a", "1", ""),
  quoted("b", "260", ""),
  quoted("x", "260", ""),
  quoted("c", "3", "万"),
  quoted("sales", "1260", "万元"),
  quoted("sales_growth", "18", "%"),
  fromCell("east", "万元", "q3-销售", "华东", "销售额"),
  fromCell("south", "万元", "q3-销售", "华南", "销售额"),
]);

function expands(text, expected, { items = ITEMS, tables = TABLES, limit } = {}) {
  assert.deepEqual(expandText(text, items, tables, limit), { ok: true, text: expected });
}

function passes(text, options) {
  expands(text, text, options);
}

function problem(text, expected, { items = ITEMS, tables = TABLES, limit } = {}) {
  assert.deepEqual(expandText(text, items, tables, limit), { ok: false, problem: expected });
}

test("expandText spec: bare figure in narration", () => {
  problem("回款率达到93%", "has the bare figure 93%; use {collection}", { items: resolved([quoted("collection", "93", "%")]) });
});

test("expandText spec: period on the cover", () => {
  passes("2026年第三季度");
  passes("2026年第三季度", { limit: 16 });
});

test("expandText spec: bare figure in a label", () => {
  problem("去年同期1068万", "has the bare figure 1068; add it to data and use its placeholder");
});

test("expandText spec: expanded block too long", () => {
  const items = resolved([quoted("sales", "12345.67", "万元"), quoted("sales_growth", "18", "%")]);
  problem("{sales}，同比增长{sales_growth}", 'expands to "12345.67万元，同比增长18%", 18 characters; the limit is 16', { items, limit: 16 });
});

test("expandText spec: a raw block over 16 that expands within 16", () => {
  const raw = "销售额{sales_total_q3}";
  assert.equal([...raw].length, 19);
  expands(raw, "销售额1260万元", { items: resolved([quoted("sales_total_q3", "1260", "万元")]), limit: 16 });
  assert.equal([..."销售额1260万元"].length, 9);
});

test("expandText: placeholders expand in place, and an expansion's digits are never checked", () => {
  expands("华东{east}，华南{south}，合计{sales}。", "华东630万元，华南250万元，合计1260万元。");
  expands("2026年Q3，{sales}", "2026年Q3，1260万元");
  expands("{sales}", "1260万元");
  // 12026 alone would be a bare figure (12026年 below); expanded, it is not checked.
  expands("共{big}家", "共12026家", { items: resolved([quoted("big", "12026", "")]) });
  // No limit: an undefined limit measures nothing.
  passes("很".repeat(500));
});

test("expandText: an expansion that touches a figure", () => {
  const cases = [
    ["{a}{b}", "a"],
    ["{a}.{b}", "a"],
    ["{c}亿元", "c"],
    ["{c} 亿元", "c"],
    ["{a}万元", "a"],
    ["{a}%", "a"],
    ["{a} ％", "a"],
    ["{a}‰", "a"],
    ["-{x}", "x"],
    ["产品A1{x}", "x"],
    ["2026年Q3{sales}", "sales"],
    ["{a} {b}", "a"],
    ["{a}'{b}", "a"],
    ["{a}’{b}", "a"],
    ["{a}\t{b}", "a"],
    ["{a}　{b}", "a"],
    ["{a}，{b}", "a"],
    ["{a},{b}", "a"],
    ["1,{x}", "x"],
    ["1，{x}", "x"],
    ["1 {x}", "x"],
    ["１{x}", "x"],
    ["5.{x}", "x"],
    ["5．{x}", "x"],
  ];
  for (const sign of ["-", "－", "−", "⁻", "₋", "±", "负"]) cases.push([`同比${sign}{sales_growth}`, "sales_growth"]);
  for (const [text, id] of cases) problem(text, touches(id));
});

test("expandText: expansions that touch no figure", () => {
  expands("{east}，{south}", "630万元，250万元");
  expands("{sales}元", "1260万元元");
  expands("2026年Q3，{sales}", "2026年Q3，1260万元");
  expands("销售额——{sales}", "销售额——1260万元");
  expands("{a}，{b}", "1260万元，18%", { items: resolved([quoted("a", "1260", "万元"), quoted("b", "18", "%")]) });
  // Dashes used as punctuation are not signs.
  expands("增长–{sales_growth}", "增长–18%");
  expands("区间〜{sales_growth}", "区间〜18%");
  // A comma before an expansion touches only exactly three digits; here the
  // bare-figure check, not the touching check, reports the 1.
  problem("共1,{big}", unsuggested("1"), { items: resolved([quoted("big", "2600", "")]) });
  // Only a magnitude follows a figure with a unit; a percent sign after a unitless one.
  expands("{a}家", "1家");
  expands("{sales}%", "1260万元%");
});

test("expandText: a sign touches across a whitespace run", () => {
  for (const text of ["同比 - {sales_growth}", "负 {sales_growth}", "同比−\t{sales_growth}", "±　{sales_growth}"]) {
    problem(text, touches("sales_growth"));
  }
});

test("expandText: a punctuation dash or a word before a space touches nothing", () => {
  expands("增长 – {sales_growth}", "增长 – 18%");
  expands("华东 {east}", "华东 630万元");
});

test("expandText: braces outside a placeholder, and unknown ids", () => {
  for (const text of ["{Sales}", "{sales", "sales}", "{{sales}}", "{}", `{${"a".repeat(33)}}`, "{ sales}"]) problem(text, BRACES);
  problem("{foo}", "{foo} names no data item");
  problem("{constructor}", "{constructor} names no data item");
  problem("{sales}{foo}{bar}", "{foo} names no data item");
  // Check order beats text order.
  problem("{foo}，{Sales", BRACES);
  expands(`{${"a".repeat(32)}}`, "7", { items: resolved([quoted("a".repeat(32), "7", "")]) });
});

test("expandText: period tokens", () => {
  for (const token of ["2026年度", "2026年", "11月份", "7月", "Q3", "H1", "第4季度"]) passes(token);
  passes("Q1Q2Q4H2");
  passes("11月份销售");
  passes("2025年12月");
  const bare = [
    ["12026年", "12026"],
    ["Q34", "34"],
    ["H3", "3"],
    ["第5季度", "5"],
    ["123月", "123"],
    ["q3", "3"],
    ["共1260,其中", "1260"],
  ];
  for (const [text, figure] of bare) problem(text, unsuggested(figure));
});

// Allowed labels: each holds a letter. The digit-only ones allow nothing.
const LABELED = {
  version: 1,
  source: { file: "标签.csv", sheet: null, sha256: "0".repeat(64) },
  label_header: "2号店",
  columns: ["B2销量", "(5)", "５％"],
  rows: [
    { label: "产品A1", cells: [null, null, null] },
    { label: "2023", cells: [null, null, null] },
    { label: "A1B", cells: [null, null, null] },
    { label: "B2C", cells: [null, null, null] },
    { label: "+5", cells: [null, null, null] },
  ],
};
const WITH_LABELS = { "q3-销售": Q3, 标签: LABELED };

test("expandText: table labels that hold a letter pass verbatim", () => {
  const labelCases = [
    ["产品A1热销", "has the bare figure 1; use {a}"],
    ["B2销量上升", unsuggested("2")],
    ["2号店开业", unsuggested("2")],
  ];
  for (const [text, without] of labelCases) {
    passes(text, { tables: WITH_LABELS });
    // No period token covers it: without the table it is a bare figure.
    problem(text, without);
  }
  problem("产品A12", unsuggested("12"), { tables: WITH_LABELS });
  // The mask is a union: overlapping labels both count.
  passes("A1B2C", { tables: WITH_LABELS });
  passes("产品A1与2号店", { tables: WITH_LABELS });
  problem("2023", unsuggested("2023"), { tables: WITH_LABELS });
  problem("(5)", unsuggested("5"), { tables: WITH_LABELS });
  problem("+5", unsuggested("5"), { tables: WITH_LABELS });
  problem("５％", unsuggested("５"), { tables: WITH_LABELS });
  // Masked only where verbatim: a label never hides the digit beside it.
  problem("2产品A1", unsuggested("2"), { tables: WITH_LABELS });
  const labels = [Q3.label_header, ...Q3.columns, ...Q3.rows.map((row) => row.label)];
  assert.equal(labels.some((label) => /\p{N}/u.test(label)), false);
});

test("expandText: bare figures", () => {
  problem("１２６０万元", unsuggested("１２６０"));
  problem("¹²⁶⁰", unsuggested("¹²⁶⁰"));
  problem("第⑫名", unsuggested("⑫"));
  problem("Ⅻ", unsuggested("Ⅻ"));
  passes("二〇二六年");
  problem("同比-5%", "has the bare figure -5%; use {drop}", { items: resolved([quoted("drop", "-5", "%")]) });
  problem("同比-5%", unsuggested("-5"));
  problem("同比负5%", unsuggested("负5"));
  problem("回款率93%", "has the bare figure 93%; use {p} or {q}", {
    items: resolved([quoted("p", "93", "%"), quoted("sales", "1260", "万元"), quoted("q", "93", "%")]),
  });
  problem("1,260万元", "has the bare figure 1260万元; use {sales}");
  problem("1，260万元", "has the bare figure 1260万元; use {sales}");
  problem("800万", unsuggested("800"), { items: resolved([quoted("eighty", "80", "")]) });
  problem("1'260", unsuggested("1"));
  problem("5万元", "has the bare figure 5万元; use {five_wan} or {five_wan_yuan}", {
    items: resolved([quoted("five_wan", "5", "万"), quoted("five_wan_yuan", "5", "万元")]),
  });
  problem("7".repeat(60), unsuggested(`${"7".repeat(40)}…`));
  problem("共3.50.", unsuggested("3.50"));
  // Leading points and commas are trimmed too, so the figure gets its suggestion.
  const rate = { items: resolved([quoted("rate", "93", "%")]) };
  problem("完成率，93%", "has the bare figure 93%; use {rate}", rate);
  problem("完成率.93%", "has the bare figure 93%; use {rate}", rate);
  problem("去年1068万，今年1260万", unsuggested("1068"));
  problem("{sales}，去年1068万", unsuggested("1068"));
  // Echoes are escaped onto one line.
  problem("有5元\u2028", "has the bare figure 5元\\u2028; use {odd}", { items: resolved([quoted("odd", "5", "元\u2028")]) });
});

test("expandText: the first failing check wins over text order", () => {
  problem("93%…{", BRACES);
  problem("{a}{b}{foo}", "{foo} names no data item");
  problem("去年1068，{a}{b}", touches("a"));
  problem("去年1068，{sales}", unsuggested("1068"), { limit: 5 });
  problem("去年，{sales}", 'expands to "去年，1260万元", 9 characters; the limit is 5', { limit: 5 });
  passes("去年，{sales}".replace("{sales}", "很"), { limit: 4 });
  expands("去年，{sales}", "去年，1260万元", { limit: 9 });
});

test("expandText: the limit echo is cut and escaped, the count is not", () => {
  problem(`${"很".repeat(50)}\n`, `expands to "${"很".repeat(40)}…", 51 characters; the limit is 16`, { limit: 16 });
  problem("😀\n😀", 'expands to "😀\\n😀", 3 characters; the limit is 2', { limit: 2 });
});

// --- the echo move ----------------------------------------------------------

test("echoLine cuts at the limit in code points, then escapes", () => {
  assert.equal(ECHO_LIMIT, 40);
  assert.equal(LIMITS.echo, ECHO_LIMIT);
  assert.equal(echoLine("abc", 2), "ab…");
  assert.equal(echoLine("ab", 2), "ab");
  assert.equal(echoLine("😀😀😀", 2), "😀😀…");
  assert.equal(echoLine("a\nb ", 5), "a\\nb\\u2028");
  assert.equal(echoLine("\n\n\n", 2), "\\n\\n…");
});

// --- resolveSeries, resolveTable and resolveProgress (issue #963, PR C) -----
//
// Reached through the namespace, so a missing export fails each test, not
// the file. Every point, cell, percent and problem below is written out from
// the task 3.2 fixture or worked out by hand (exact decimals, half away from
// zero), not taken from the module's output.

const { resolveProgress, resolveSeries, resolveTable } = reportData;
const textCell = (text) => ({ value: Number(text), text, unit: "" });
const oneColumn = (labels) => ({ label_header: "月份", columns: ["销售额"], rows: labels.map((label, i) => ({ label, cells: [textCell(`${400 + 20 * i}`)] })) });
const MONTHLY = oneColumn(["7月", "8月", "9月"]);
const SERIES_TABLES = { "q3-销售": Q3, monthly: MONTHLY };
const POINTS = { min: 2, max: 8 };
const SERIES_ITEMS = resolved([fromCell("east", "万元", "q3-销售", "华东", "销售额"), fromCell("south", "万元", "q3-销售", "华南", "销售额")]);

const series = (value, { tables = SERIES_TABLES, limits = POINTS } = {}) => resolveSeries(value, SERIES_ITEMS, tables, limits);
const seriesProblem = (value, path, problem, options) => assert.deepEqual(series(value, options), { ok: false, path, problem }, JSON.stringify(value));

test("resolveSeries: a table column's points, and a list of items' points", () => {
  const month = (label, text) => ({ label, text, unit: "", display: text, value: Number(text), source: { table: "monthly", row: label, column: "销售额" } });
  assert.deepEqual(series({ table: "monthly", column: "销售额" }), { ok: true, points: [month("7月", "400"), month("8月", "420"), month("9月", "440")] });
  assert.deepEqual(series({ table: "monthly", column: "销售额", rows: ["9月", "7月"] }), { ok: true, points: [month("9月", "440"), month("7月", "400")] });
  const item = (id, text) => ({ label: id, text, unit: "万元", display: `${text}万元`, value: Number(text), source: { item: id } });
  assert.deepEqual(series(["east", "south"]), { ok: true, points: [item("east", "630"), item("south", "250")] });
});

test("resolveSeries: a table point's unit is its cell's, its text the stored text", () => {
  const { points } = series({ table: "q3-销售", column: "完成率", rows: ["华东", "华北"] });
  assert.deepEqual(
    points.map((p) => [p.label, p.text, p.unit, p.display, p.value]),
    [
      ["华东", "93", "%", "93%", 93],
      ["华北", "78.0", "%", "78.0%", 78],
    ],
  );
});

test("resolveSeries: a list's unknown and repeated ids", () => {
  seriesProblem(["east", "foo"], [1], "names unknown item foo");
  seriesProblem(["east", "south", "east"], [2], "repeats east");
  seriesProblem(["foo", "foo"], [0], "names unknown item foo");
  seriesProblem(["constructor", "east"], [0], "names unknown item constructor");
});

test("resolveSeries: a table's table, column and rows, each at its path", () => {
  seriesProblem({ table: "x", column: "销售额" }, ["table"], "table x is not imported (imported: q3-销售, monthly)");
  seriesProblem({ table: "x", column: "销售额" }, ["table"], "table x is not imported (imported: none)", { tables: {} });
  seriesProblem({ table: "monthly", column: "回款" }, ["column"], "回款 is not a column of monthly (columns: 销售额)");
  seriesProblem({ table: "monthly", column: "销售额", rows: ["7月", "10月"] }, ["rows", 1], "10月 is not a row of monthly (rows: 7月, 8月, 9月)");
  seriesProblem({ table: "monthly", column: "销售额", rows: ["7月", "7月"] }, ["rows", 1], "repeats 7月");
  seriesProblem({ table: "q3-销售", column: "备注", rows: ["华南", "华东"] }, ["rows", 0], "q3-销售 row 华南, column 备注 is empty");
  seriesProblem({ table: "q3-销售", column: "备注", rows: ["西南", "华东"] }, ["rows", 0], "q3-销售 row 西南, column 备注 is empty");
  seriesProblem({ table: "q3-销售", column: "备注", rows: ["华北", "西南"] }, ["rows", 0], "q3-销售 row 华北, column 备注 is text, not a number");
});

test("resolveSeries: without rows, the row count, then each cell in table order", () => {
  const big = oneColumn(["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月"]);
  const pair = { label_header: "地区", columns: ["销售额"], rows: [{ label: "华东", cells: [textCell("630")] }, { label: "华南", cells: [textCell("250")] }] };
  seriesProblem({ table: "big", column: "销售额" }, [], "takes 9 rows from big; the limit is 2–8 points", { tables: { big } });
  seriesProblem({ table: "pair", column: "销售额" }, [], "takes 2 rows from pair; the limit is 3–8 points", { tables: { pair }, limits: { min: 3, max: 8 } });
  assert.equal(series({ table: "pair", column: "销售额" }, { tables: { pair } }).ok, true);
  seriesProblem({ table: "q3-销售", column: "备注" }, [], "q3-销售 row 华东, column 备注 is text, not a number");
});

test("resolveSeries: the first failing check wins", () => {
  seriesProblem({ table: "x", column: "回款", rows: ["东北"] }, ["table"], "table x is not imported (imported: q3-销售, monthly)");
  seriesProblem({ table: "monthly", column: "回款", rows: ["10月"] }, ["column"], "回款 is not a column of monthly (columns: 销售额)");
  seriesProblem({ table: "q3-销售", column: "备注", rows: ["华南", "东北"] }, ["rows", 0], "q3-销售 row 华南, column 备注 is empty");
});

test("resolveTable: the cells in rows × columns order, text and empty cells allowed", () => {
  const [east, south] = Q3.rows;
  assert.deepEqual(resolveTable({ table: "q3-销售", columns: ["销售额", "备注"], rows: ["华东", "华南"] }, SERIES_TABLES), {
    ok: true,
    cells: [
      [east.cells[0], east.cells[2]],
      [south.cells[0], null],
    ],
  });
});

test("resolveTable: the cells come back in the order of rows and columns, not the table's", () => {
  const [east, south] = Q3.rows;
  assert.deepEqual(resolveTable({ table: "q3-销售", columns: ["备注", "销售额"], rows: ["华南", "华东"] }, SERIES_TABLES), {
    ok: true,
    cells: [
      [null, south.cells[0]],
      [east.cells[2], east.cells[0]],
    ],
  });
});

// A table whose 华东 sales cell is 13 digits in 万元, 15 characters shown;
// its 备注 column is text, which has no figure limit.
const HUGE = {
  label_header: "地区",
  columns: ["销售额", "备注"],
  rows: [
    { label: "华南", cells: [{ value: 250, text: "250", unit: "万元" }, { value: null, text: "一二三四五六七八九十一二三", unit: "" }] },
    { label: "华东", cells: [{ value: 1234567890123, text: "1234567890123", unit: "万元" }, null] },
  ],
};
const HUGE_LIMIT = "q3-销售 row 华东, column 销售额 shows 1234567890123万元, 15 characters; the limit is 12, so ask the user for a larger unit";

test("a table cell shown over the figure limit fails at its cell's path", () => {
  const tables = { "q3-销售": HUGE };
  seriesProblem({ table: "q3-销售", column: "销售额", rows: ["华南", "华东"] }, ["rows", 1], HUGE_LIMIT, { tables });
  seriesProblem({ table: "q3-销售", column: "销售额" }, [], HUGE_LIMIT, { tables });
  assert.deepEqual(resolveTable({ table: "q3-销售", columns: ["备注", "销售额"], rows: ["华南", "华东"] }, tables), {
    ok: false,
    path: ["rows", 1],
    problem: HUGE_LIMIT,
  });
  assert.equal(resolveTable({ table: "q3-销售", columns: ["备注"], rows: ["华南", "华东"] }, tables).ok, true);
});

test("resolveTable: each problem at its path, columns before rows", () => {
  const table = (value) => resolveTable(value, SERIES_TABLES);
  const at = (value, path, problem) => assert.deepEqual(table(value), { ok: false, path, problem }, JSON.stringify(value));
  const columns = "(columns: 销售额, 完成率, 备注)";
  const rows = "(rows: 华东, 华南, 华北, 华中, 西南, 合计)";
  at({ table: "x", columns: ["回款"], rows: ["东北"] }, ["table"], "table x is not imported (imported: q3-销售, monthly)");
  at({ table: "q3-销售", columns: ["销售额", "回款"], rows: ["东北"] }, ["columns", 1], `回款 is not a column of q3-销售 ${columns}`);
  at({ table: "q3-销售", columns: ["销售额", "销售额"], rows: ["华东"] }, ["columns", 1], "repeats 销售额");
  at({ table: "q3-销售", columns: ["销售额"], rows: ["华东", "东北"] }, ["rows", 1], `东北 is not a row of q3-销售 ${rows}`);
  at({ table: "q3-销售", columns: ["销售额"], rows: ["华东", "华东"] }, ["rows", 1], "repeats 华东");
});

const PROGRESS_ID = "plan";
function progress(actual, target) {
  const items = resolved([quoted("actual", actual, "万元"), quoted(PROGRESS_ID, target, "万元")]);
  return resolveProgress("actual", PROGRESS_ID, items);
}
const percentOf = (actual, target, text) => assert.deepEqual(progress(actual, target), { ok: true, text, display: `${text}%` }, `${actual} of ${target}`);

test("resolveProgress: the percent is ratio's, exact and half away from zero", () => {
  percentOf("84", "100", "84");
  percentOf("8437", "10000", "84.4");
  percentOf("8425", "10000", "84.3");
  percentOf("1", "3", "33.3");
  percentOf("150", "120", "125");
  percentOf("0", "100", "0");
  percentOf("-5", "100", "-5");
});

test("resolveProgress: float-sensitive halves round exactly", () => {
  // In doubles, 1.0045 × 100 ÷ 1 rounds to 100.4, and 1.0145 × 100 is 101.44999999999999.
  percentOf("1.0045", "1", "100.5");
  percentOf("1.0145", "1", "101.5");
  // In doubles, 0.5005 × 100 × 10 is 500.49999999999994, and Math.round(-1004.5) is -1004.
  percentOf("0.5005", "1", "50.1");
  percentOf("-1.0045", "1", "-100.5");
});

test("resolveProgress: a zero target, a long display, and unknown ids, first failure winning", () => {
  for (const zero of ["0", "0.00"]) {
    assert.deepEqual(progress("84", zero), { ok: false, path: ["target"], problem: "target-progress divides by plan, which is 0" }, zero);
  }
  // 1000000000000 with no unit is 13 characters, over the figure limit, so
  // resolveData cannot give it; the items map is written by hand.
  const hand = (text) => ({ label: "x", unit: "", value: Number(text), text, display: text, source: { quote: text } });
  const items = Object.assign(Object.create(null), { actual: hand("1000000000000"), plan: hand("1") });
  assert.deepEqual(resolveProgress("actual", "plan", items), {
    ok: false,
    path: [],
    problem: "shows 100000000000000%, 16 characters; the limit is 12, so ask the user for a larger unit",
  });
  const known = resolved([quoted("actual", "84", "万元"), quoted("plan", "0", "万元")]);
  assert.deepEqual(resolveProgress("foo", "plan", known), { ok: false, path: ["actual"], problem: "names unknown item foo" });
  assert.deepEqual(resolveProgress("actual", "foo", known), { ok: false, path: ["target"], problem: "names unknown item foo" });
  assert.deepEqual(resolveProgress("foo", "bar", known), { ok: false, path: ["actual"], problem: "names unknown item foo" });
  assert.deepEqual(resolveProgress("constructor", "plan", known), { ok: false, path: ["actual"], problem: "names unknown item constructor" });
});

test("resolveProgress: an actual and a target in different units fail at target, ahead of a zero target and the figure limit", () => {
  const unitsOf = (actualUnit, targetUnit, target = "0") => resolveProgress("actual", "plan", resolved([quoted("actual", "84", actualUnit), quoted("plan", target, targetUnit)]));
  assert.deepEqual(unitsOf("万元", "家"), { ok: false, path: ["target"], problem: "names plan in 家, not the actual's unit 万元" });
  assert.deepEqual(unitsOf("", "%", "100"), { ok: false, path: ["target"], problem: "names plan in %, not the actual's unit no unit" });
  // 1000000000000 with no unit is over the figure limit, so resolveData
  // cannot give it; the items map is written by hand.
  const hand = (text, unit) => ({ label: "x", unit, value: Number(text), text, display: `${text}${unit}`, source: { quote: text } });
  const items = Object.assign(Object.create(null), { actual: hand("1000000000000", ""), plan: hand("1", "万元") });
  assert.deepEqual(resolveProgress("actual", "plan", items), { ok: false, path: ["target"], problem: "names plan in 万元, not the actual's unit no unit" });
});

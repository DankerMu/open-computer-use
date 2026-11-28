// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The report branch of script.json (issue #963, PR B): the `preset`
// dispatch, the kind sets, the report top level and data items, the three
// report stages (shape, data, references and text) and the report JSON
// Schema. Expected messages are the fixture's exact texts; limits are
// literals here, not read from LIMITS. `业绩` is the first chapter's name.
// The module is imported as a namespace, so a missing export fails its
// tests, not the file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as schemaModule from "../bin/script-schema.mjs";
import { PRESETS } from "../src/kit/presets.ts";
import { schemaScenes } from "./schema-scenes.mjs";

const { LIMITS, REPORT_CANDIDATES, REPORT_SLOT_KINDS, reportJsonSchema, reportSchema, validateScript } = schemaModule;

const REPORT_SCHEMA_FILE = new URL("../report.schema.json", import.meta.url);
const CANDIDATES = { reportKinds: REPORT_CANDIDATES };
const Q3 = JSON.parse(readFileSync(new URL("./fixtures/data/q3-销售.json", import.meta.url), "utf8"));
const cell = (text) => ({ value: Number(text), text, unit: "" });
const monthly = {
  label_header: "月份",
  columns: ["销售额"],
  rows: [
    { label: "7月", cells: [cell("400")] },
    { label: "8月", cells: [cell("420")] },
    { label: "9月", cells: [cell("440")] },
  ],
};
const TABLES = { "q3-销售": Q3, monthly };
const MESSAGE = /^(script|hook|summary|end-card|chapter [^,]+(, scene \d+ \([^)]+\))?): \S+ .+$/;
const TEXT_LIMIT = "no control, format or default-ignorable characters";
const NOT_APPROVED_LIMIT = "approved report:cover, report:summary, report:end-card and one report body kind";
const PRESET_ERROR = { chapter: null, scene: null, field: "preset", limit: "report", message: "script: preset has an invalid value (limit report)" };
const NOT_APPROVED = {
  chapter: null,
  scene: null,
  field: "preset",
  limit: NOT_APPROVED_LIMIT,
  message: `script: preset report is not approved yet (limit ${NOT_APPROVED_LIMIT})`,
};
const SOURCE_LIMIT = "exactly one of value with quote, from, derive";
const NO_SUGGESTION = "has the bare figure 1068; add it to data and use its placeholder";
const FIRST_SCENE = "chapter 1 业绩, scene 1 (key-number)";

// n Han characters, each one code point.
function han(n) {
  return "一二三四五六七八九十".repeat(Math.ceil(n / 10)).slice(0, n);
}

const valueItem = (id, label, unit, value, quote) => ({ id, label, unit, value, quote });

function minimalData() {
  return [
    valueItem("sales", "三季度销售额", "万元", "1260", "三季度销售额1260万元"),
    valueItem("sales_ly", "去年同期销售额", "万元", "1068", "去年同期1068万元"),
    { id: "sales_growth", label: "销售额同比增长", unit: "%", derive: { op: "growth", of: ["sales", "sales_ly"] } },
  ];
}

const keyNumber = (block, figure, label) => ({ kind: "key-number", narration: [[block]], content: { figure, label } });

function minimalReport() {
  return {
    version: 1,
    preset: "report",
    title: "三季度销售汇报",
    music: "none",
    data: minimalData(),
    hook: { kind: "cover", narration: [["三季度销售汇报"]], content: { title: "三季度销售汇报", subject: "华东销售部", period: "2026年第三季度" } },
    chapters: [
      { name: "业绩", scenes: [keyNumber("销售额{sales}", "sales", "三季度销售额")] },
      { name: "增长", scenes: [keyNumber("同比增长{sales_growth}", "sales_growth", "同比增长")] },
    ],
    summary: { kind: "summary", narration: [["三季度业绩回顾"]], content: { points: ["销售额{sales}"] } },
    endCard: { kind: "end-card", content: { title: "谢谢观看" } },
  };
}

const IMAGE = `${"a".repeat(64)}.jpeg`;
const maxNarration = () => Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => han(16)));

// PR B's maximal report: five chapters of four key-number scenes, each with
// an image and four sentences of four blocks, every slot at its limits.
function maximalReport() {
  const scene = () => ({ kind: "key-number", narration: maxNarration(), image: IMAGE, content: { figure: "sales", label: han(12) } });
  return {
    version: 1,
    preset: "report",
    title: han(24),
    music: "calm-piano-02",
    data: minimalData().map((item) => ({ ...item, label: han(12) })),
    hook: { kind: "cover", narration: maxNarration(), image: IMAGE, content: { title: han(16), subject: han(12), period: han(12) } },
    chapters: Array.from({ length: 5 }, () => ({ name: han(6), scenes: Array.from({ length: 4 }, scene) })),
    summary: { kind: "summary", narration: maxNarration(), image: IMAGE, content: { points: Array(4).fill(han(16)) } },
    endCard: { kind: "end-card", narration: maxNarration(), image: IMAGE, content: { title: han(16), subtitle: han(24) } },
    voice: { id: "alloy", instructions: "语速放慢" },
  };
}

function report(edit = () => {}, base = minimalReport) {
  const raw = base();
  edit(raw);
  return raw;
}

const check = (raw, tables = TABLES, options = CANDIDATES) => validateScript(JSON.stringify(raw), tables, options);

// The errors of a rejected report; each has the five keys and the form.
function errorsOf(result) {
  assert.equal(result.ok, false, "expected the report to be rejected");
  for (const error of result.errors) {
    assert.deepEqual(Object.keys(error).sort(), ["chapter", "field", "limit", "message", "scene"]);
    assert.match(error.message, MESSAGE);
  }
  return result.errors;
}

const messagesOf = (raw, tables, options) => errorsOf(check(raw, tables, options)).map((error) => error.message);

function passes(raw, tables, options) {
  const result = check(raw, tables, options);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  return result;
}

// --- a preset key selects the report script ---------------------------------

test("a preset other than report gives exactly the preset error, with the candidate set and without", () => {
  for (const preset of ["course", "explainer", 5, null]) {
    const raw = report((r) => (r.preset = preset));
    assert.deepEqual(check(raw).errors, [PRESET_ERROR], String(preset));
    assert.deepEqual(validateScript(JSON.stringify(raw)).errors, [PRESET_ERROR], String(preset));
  }
});

test("a report under the production set or an unusable set gives exactly the not-approved error", () => {
  const text = JSON.stringify(minimalReport());
  assert.deepEqual(validateScript(text), { ok: false, errors: [NOT_APPROVED] });
  for (const reportKinds of [["cover", "summary", "end-card"], ["cover", "key-number", "end-card"]]) {
    assert.deepEqual(validateScript(text, TABLES, { reportKinds }), { ok: false, errors: [NOT_APPROVED] }, reportKinds.join(" "));
  }
});

test("validateScript checks its table map and kind set before anything else", () => {
  const text = JSON.stringify(minimalReport());
  for (const tables of [null, [], "x"]) {
    assert.throws(() => validateScript(text, tables), { name: "TypeError", message: "validateScript expects a table map" });
  }
  assert.throws(() => validateScript(text, {}, { reportKinds: ["pie"] }), { name: "RangeError", message: 'unknown report kind "pie"' });
  assert.throws(() => validateScript(text, {}, { reportKinds: ["cover", "cover"] }), {
    name: "RangeError",
    message: 'report kind "cover" is listed twice',
  });
  assert.throws(() => validateScript("", {}, { reportKinds: ["pie"] }), { name: "RangeError" });
});

test("a kind set is used in candidate order, whatever the caller's order, and its schema is memoized", () => {
  const reversed = { reportKinds: [...REPORT_CANDIDATES].reverse() };
  const bad = report((r) => (r.chapters[0].scenes[0].content.figure = "foo"));
  for (const raw of [minimalReport(), bad]) assert.deepEqual(check(raw, TABLES, reversed), check(raw));
  assert.equal(reportSchema(reversed.reportKinds), reportSchema(REPORT_CANDIDATES));
  assert.equal(reportSchema(["cover", "summary", "end-card"]), null);
});

// --- the report skeleton -----------------------------------------------------

test("the minimal report passes, unexpanded, with its resolved items", () => {
  const result = passes(minimalReport());
  const expected = minimalReport();
  expected.endCard.narration = [];
  expected.voice = { id: "", instructions: "" };
  assert.deepEqual(result.script, expected);
  assert.equal(result.script.chapters[0].scenes[0].narration[0][0], "销售额{sales}");
  assert.deepEqual(Object.keys(result.items), ["sales", "sales_ly", "sales_growth"]);
  assert.equal(result.items.sales_growth.display, "18%");
  assert.equal(schemaModule.playbackWhere(result.script, 2), FIRST_SCENE);
});

test("the maximal report passes", () => {
  passes(maximalReport());
});

test("a report holds 2–5 chapters of 1–4 scenes, with names of at most 6 characters", () => {
  const chapters = (n) => report((r) => (r.chapters = Array.from({ length: n }, () => structuredClone(r.chapters[0]))));
  assert.deepEqual(messagesOf(chapters(1)), ["script: chapters has too few entries (limit 2–5 chapters)"]);
  assert.deepEqual(messagesOf(chapters(6)), ["script: chapters has too many entries (limit 2–5 chapters)"]);
  passes(chapters(2));
  passes(chapters(5));
  const scenes = (n) => report((r) => (r.chapters[0].scenes = Array.from({ length: n }, () => structuredClone(r.chapters[0].scenes[0]))));
  assert.deepEqual(messagesOf(scenes(0)), ["chapter 1 业绩: scenes has too few entries (limit 1–4 scenes)"]);
  assert.deepEqual(messagesOf(scenes(5)), ["chapter 1 业绩: scenes has too many entries (limit 1–4 scenes)"]);
  assert.deepEqual(messagesOf(report((r) => (r.chapters[0].name = han(7)))), [
    `chapter 1 ${han(7)}: name is too long (limit 6 characters)`,
  ]);
});

test("an explainer-only kind in a report is not an allowed kind", () => {
  const raw = report((r) => (r.chapters[0].scenes[0] = { kind: "question", narration: [["为什么"]], content: { question: "为什么" } }));
  assert.deepEqual(messagesOf(raw), ["chapter 1 业绩, scene 1 (unknown kind): kind is not an allowed kind (limit key-number)"]);
});

test("a custom scene in a report gives exactly the no-custom error", () => {
  const raw = report((r) => (r.chapters[0].scenes[0] = { kind: "custom", narration: [["自定义"]], component: "lens" }));
  assert.deepEqual(check(raw).errors, [
    {
      chapter: "1 业绩",
      scene: 1,
      field: "kind",
      limit: "no custom scene",
      message: "chapter 1 业绩, scene 1 (custom): kind is not allowed in a report (limit no custom scene)",
    },
  ]);
});

test("the hook of a report is a cover", () => {
  assert.deepEqual(messagesOf(report((r) => (r.hook.kind = "hook"))), ["hook: kind has an invalid value (limit cover)"]);
});

test("a report holds 1–200 data items", () => {
  assert.deepEqual(messagesOf(report((r) => delete r.data)), ["script: data is missing (limit required)"]);
  assert.deepEqual(messagesOf(report((r) => (r.data = []))), ["script: data has too few entries (limit 1–200 items)"]);
  const many = report((r) => r.data.push(...Array.from({ length: 198 }, (_, i) => valueItem(`d${i}`, "项", "", "1", "1"))));
  assert.equal(many.data.length, 201);
  assert.deepEqual(messagesOf(many), ["script: data has too many entries (limit 1–200 items)"]);
});

test("version and unknown top-level keys fail as for the explainer", () => {
  assert.deepEqual(messagesOf(report((r) => (r.version = 2))), ["script: version has an invalid value (limit 1)"]);
  assert.deepEqual(messagesOf(report((r) => (r.extra = 1))), ["script: extra is not allowed (limit unknown key)"]);
});

test("the title and chapter names are not report strings", () => {
  passes(
    report((r) => {
      r.title = "2026年度汇报1068{x}";
      r.chapters[0].name = "Q3{x}";
    }),
  );
});

test("every report error has the five keys and the message form", () => {
  const broken = [
    report((r) => (r.chapters[0].scenes[0].content.figure = "foo")),
    report((r) => (r.data[0].quote = "1260亿元")),
    report((r) => (r.hook.narration[0][0] = "共1068万")),
    report((r) => (r.chapters[0].scenes[0] = { kind: "custom", narration: [["自定义"]], component: "Lens" })),
    report((r) => (r.data[2] = { id: "x", label: "x", unit: "" })),
  ];
  for (const raw of broken) assert.ok(errorsOf(check(raw)).length > 0);
});

// --- data items --------------------------------------------------------------

test("a data item's shape problems give exactly one error each", () => {
  const cases = [
    [(r) => (r.data[0].id = "Sales"), "script: data[0].id does not match (limit a-z first, then a-z, 0-9 or _, at most 32 characters)"],
    [(r) => (r.data[0].value = "1,260"), "script: data[0].value does not match (limit a decimal string: an optional -, digits, and an optional . and digits)"],
    ...["5万元", "万​元", "万͏元"].map((unit) => [
      (r) => (r.data[0].unit = unit),
      "script: data[0].unit does not match (limit no number, control, format or default-ignorable character, and no leading space, point or sign)",
    ]),
    [(r) => (r.data[0].label = "销售​额"), `script: data[0].label does not match (limit ${TEXT_LIMIT})`],
    [(r) => (r.data[0].quote = "三季度\n销售额1260万元"), "script: data[0].quote does not match (limit no control characters)"],
    [(r) => (r.data[0].quote = `1260万元${han(195)}`), "script: data[0].quote is too long (limit 200 characters)"],
    [(r) => (r.data[2].derive.op = "avg"), "script: data[2].derive.op has an invalid value (limit sum | diff | product | ratio | growth | pp-diff)"],
    [(r) => (r.data[2].derive.of = Array(51).fill("sales")), "script: data[2].derive.of has too many entries (limit at most 50 items)"],
    [(r) => (r.data[2].derive.of = "a"), "script: data[2].derive.of has the wrong type (limit array)"],
    [
      (r) => (r.data[0] = { id: "sales", label: "销售额", unit: "万元", from: { table: "q3-销售", row: "", column: "销售额" } }),
      "script: data[0].from.row is empty (limit non-empty)",
    ],
  ];
  for (const [edit, message] of cases) assert.deepEqual(messagesOf(report(edit)), [message]);
});

test("a quote holding U+200B inside the figure still holds it", () => {
  passes(report((r) => (r.data[0].quote = "三季度销售额1​260万元")));
});

test("a long row label and a column header holding a tab stay referencable", () => {
  const row = han(60);
  const tables = { long: { label_header: "项目", columns: ["销\t额"], rows: [{ label: row, cells: [cell("5")] }] } };
  const raw = report((r) => r.data.push({ id: "long", label: "长表", unit: "万元", from: { table: "long", row, column: "销\t额" } }));
  assert.equal(passes(raw, tables).items.long.display, "5万元");
});

test("a data item has exactly one source: value with quote, from or derive", () => {
  const item = { id: "sales_growth", label: "同比增长", unit: "%" };
  const cases = [
    [item, `script: data[2] has no source (limit ${SOURCE_LIMIT})`],
    [{ ...item, value: "18", derive: { op: "growth", of: ["sales", "sales_ly"] } }, `script: data[2] has more than one source (limit ${SOURCE_LIMIT})`],
    [{ ...item, value: "18" }, "script: data[2].quote is missing (limit required with value)"],
    [{ ...item, quote: "同比增长18%" }, "script: data[2].value is missing (limit required with quote)"],
  ];
  for (const [entry, message] of cases) assert.deepEqual(messagesOf(report((r) => (r.data[2] = entry))), [message]);
});

test("data items resolve after the shape passes, each problem at its data index", () => {
  assert.deepEqual(check(report((r) => (r.data[0].unit = "亿元"))).errors, [
    { chapter: null, scene: null, field: "data[0]", limit: null, message: "script: data item sales: 1260亿元 does not occur in its quote" },
  ]);
  const mismatch = report((r) => (r.data[0].unit = "亿元"));
  mismatch.data[1].unit = "亿元";
  assert.deepEqual(errorsOf(check(mismatch)), [
    { chapter: null, scene: null, field: "data[0]", limit: null, message: "script: data item sales: 1260亿元 does not occur in its quote" },
    { chapter: null, scene: null, field: "data[1]", limit: null, message: "script: data item sales_ly: 1068亿元 does not occur in its quote" },
  ]);
  const cycle = report((r) =>
    r.data.unshift(
      { id: "a", label: "甲", unit: "万元", derive: { op: "sum", of: ["b", "sales"] } },
      { id: "b", label: "乙", unit: "万元", derive: { op: "sum", of: ["a", "sales"] } },
    ),
  );
  assert.deepEqual(check(cycle).errors, [{ chapter: null, scene: null, field: "data[0]", limit: null, message: "script: data: cycle a → b → a" }]);
  const east = report((r) => r.data.push({ id: "east", label: "华东销售额", unit: "万元", from: { table: "q3-销售", row: "华东", column: "销售额" } }));
  const notImported = "script: data item east: table q3-销售 is not imported (imported: none)";
  assert.deepEqual(errorsOf(validateScript(JSON.stringify(east), undefined, CANDIDATES)).map((error) => error.message), [notImported]);
  assert.deepEqual(messagesOf(east, {}), [notImported]);
  assert.equal(passes(east).items.east.display, "630万元");
});

test("each stage runs only when every earlier stage passed, and returns all of its errors", () => {
  const shapeAndQuote = report((r) => {
    r.data[0].id = "Sales";
    r.data[1].quote = "去年同期1068亿元";
  });
  assert.deepEqual(messagesOf(shapeAndQuote), ["script: data[0].id does not match (limit a-z first, then a-z, 0-9 or _, at most 32 characters)"]);
  const quoteAndBare = report((r) => {
    r.data[1].quote = "去年同期1068亿元";
    r.hook.narration[0][0] = "共1068万";
  });
  assert.deepEqual(messagesOf(quoteAndBare), ["script: data item sales_ly: 1068万元 does not occur in its quote"]);
  const bareAndUnknown = report((r) => {
    r.hook.narration[0][0] = "共1068万";
    r.chapters[0].scenes[0].content.figure = "foo";
  });
  assert.deepEqual(messagesOf(bareAndUnknown), [`hook: narration[0][0] ${NO_SUGGESTION}`, `${FIRST_SCENE}: content.figure names unknown item foo`]);
});

// --- narration and on-screen text --------------------------------------------

const hookBlock = (block, edit = () => {}) =>
  report((r) => {
    edit(r);
    r.hook.narration[0][0] = block;
  });

test("a bare figure in narration names the placeholder that shows it", () => {
  const raw = report((r) => {
    r.data.push(valueItem("collection", "回款率", "%", "93", "回款率93%"));
    r.chapters[0].scenes[0].narration[0][0] = "回款率达到93%";
  });
  assert.deepEqual(check(raw).errors, [
    { chapter: "1 业绩", scene: 1, field: "narration[0][0]", limit: null, message: `${FIRST_SCENE}: narration[0][0] has the bare figure 93%; use {collection}` },
  ]);
});

test("a period on the cover passes", () => {
  assert.equal(passes(report((r) => (r.hook.content.period = "2026年第三季度"))).script.hook.content.period, "2026年第三季度");
});

test("a report string is measured after expansion", () => {
  const long = hookBlock("{sales}，同比增长{sales_growth}", (r) => {
    r.data = [valueItem("sales", "销售额", "万元", "12345.67", "销售额12345.67万元"), valueItem("sales_growth", "同比增长", "%", "18", "同比增长18%")];
  });
  assert.deepEqual(check(long).errors, [
    {
      chapter: null,
      scene: "hook",
      field: "narration[0][0]",
      limit: null,
      message: 'hook: narration[0][0] expands to "12345.67万元，同比增长18%", 18 characters; the limit is 16',
    },
  ]);
  passes(hookBlock("销售额{sales_total_q3}", (r) => r.data.push(valueItem("sales_total_q3", "三季度销售额", "万元", "1260", "销售额1260万元"))));
  assert.deepEqual(messagesOf(hookBlock(han(17))), [`hook: narration[0][0] expands to "${han(17)}", 17 characters; the limit is 16`]);
});

test("a report string may hold an imported table's label verbatim", () => {
  const stores = { label_header: "门店", columns: ["销售额"], rows: [{ label: "2号店", cells: [cell("5")] }] };
  const raw = hookBlock("2号店销售额{sales}");
  passes(raw, { ...TABLES, stores });
  assert.deepEqual(messagesOf(raw), ["hook: narration[0][0] has the bare figure 2; add it to data and use its placeholder"]);
});

// Every report string of PR B's kinds, as [path, chapter, scene, where, field].
const LAST_SCENE = `chapter 5 ${han(6)}, scene 4 (key-number)`;
const MAX_SCENE = `chapter 1 ${han(6)}, scene 1 (key-number)`;
const REPORT_STRINGS = [
  [["data", 0, "label"], null, null, "script", "data[0].label"],
  [["data", 2, "label"], null, null, "script", "data[2].label"],
  [["hook", "narration", 0, 0], null, "hook", "hook", "narration[0][0]"],
  [["hook", "narration", 3, 3], null, "hook", "hook", "narration[3][3]"],
  [["hook", "content", "title"], null, "hook", "hook", "content.title"],
  [["hook", "content", "subject"], null, "hook", "hook", "content.subject"],
  [["hook", "content", "period"], null, "hook", "hook", "content.period"],
  [["chapters", 0, "scenes", 0, "narration", 0, 0], `1 ${han(6)}`, 1, MAX_SCENE, "narration[0][0]"],
  [["chapters", 4, "scenes", 3, "narration", 3, 3], `5 ${han(6)}`, 4, LAST_SCENE, "narration[3][3]"],
  [["chapters", 0, "scenes", 0, "content", "label"], `1 ${han(6)}`, 1, MAX_SCENE, "content.label"],
  [["chapters", 4, "scenes", 3, "content", "label"], `5 ${han(6)}`, 4, LAST_SCENE, "content.label"],
  [["summary", "narration", 0, 0], null, "summary", "summary", "narration[0][0]"],
  [["summary", "content", "points", 0], null, "summary", "summary", "content.points[0]"],
  [["summary", "content", "points", 3], null, "summary", "summary", "content.points[3]"],
  [["endCard", "narration", 0, 0], null, "end-card", "end-card", "narration[0][0]"],
  [["endCard", "narration", 3, 3], null, "end-card", "end-card", "narration[3][3]"],
  [["endCard", "content", "title"], null, "end-card", "end-card", "content.title"],
  [["endCard", "content", "subtitle"], null, "end-card", "end-card", "content.subtitle"],
];

function setAt(raw, path, value) {
  const parent = path.slice(0, -1).reduce((node, key) => node[key], raw);
  parent[path.at(-1)] = value;
  return raw;
}

test("every report string refuses a bare figure, an invisible character and the empty string", () => {
  const values = [
    ["1068万", NO_SUGGESTION, null],
    ["一​二", `does not match (limit ${TEXT_LIMIT})`, TEXT_LIMIT],
    ["", "is empty (limit non-empty)", "non-empty"],
  ];
  for (const [path, chapter, scene, where, field] of REPORT_STRINGS) {
    for (const [value, problem, limit] of values) {
      const raw = setAt(maximalReport(), path, value);
      assert.deepEqual(check(raw).errors, [{ chapter, scene, field, limit, message: `${where}: ${field} ${problem}` }], `${path.join(".")} = ${JSON.stringify(value)}`);
    }
  }
});

test("a default-ignorable character between two placeholders is refused, and a bare emoji passes", () => {
  const twoItems = (r) => r.data.push(valueItem("a", "甲", "", "1", "共1"), valueItem("b", "乙", "", "260", "共260"));
  for (const x of ["͏", "️", "ㅤ", "ᅟ"]) {
    assert.deepEqual(messagesOf(hookBlock(`{a}${x}{b}`, twoItems)), [`hook: narration[0][0] does not match (limit ${TEXT_LIMIT})`], x.codePointAt(0).toString(16));
  }
  passes(hookBlock("销售额❤{sales}"));
  assert.deepEqual(messagesOf(hookBlock("销售额❤️{sales}")), [`hook: narration[0][0] does not match (limit ${TEXT_LIMIT})`]);
});

test("a placeholder naming no item and a sign before a figure are refused", () => {
  assert.deepEqual(messagesOf(hookBlock("{foo}")), ["hook: narration[0][0] {foo} names no data item"]);
  const sign = report((r) => (r.summary.content.points[0] = "同比 - {sales_growth}"));
  assert.deepEqual(messagesOf(sign), ["summary: content.points[0] {sales_growth} touches the figure next to it; put words or punctuation between them"]);
});

// --- key-number in a report --------------------------------------------------

test("a report key-number names a data item and holds no value or unit", () => {
  assert.deepEqual(check(report((r) => (r.chapters[0].scenes[0].content.figure = "foo"))).errors, [
    { chapter: "1 业绩", scene: 1, field: "content.figure", limit: null, message: `${FIRST_SCENE}: content.figure names unknown item foo` },
  ]);
  assert.deepEqual(messagesOf(report((r) => (r.chapters[0].scenes[0].content.value = 1260))), [`${FIRST_SCENE}: content.value is not allowed (limit unknown key)`]);
  assert.deepEqual(messagesOf(report((r) => (r.chapters[0].scenes[0].content.unit = "万元"))), [`${FIRST_SCENE}: content.unit is not allowed (limit unknown key)`]);
});

// --- kind sets ---------------------------------------------------------------

test("the report candidates, in order", () => {
  assert.deepEqual(REPORT_CANDIDATES, ["cover", "key-number", "summary", "end-card"]);
});

test("the slot kinds equal the report preset's required kinds", () => {
  assert.deepEqual(new Set(REPORT_SLOT_KINDS), new Set(PRESETS.report.requiredKinds));
});

test("LIMITS.report is the fixture's literal, and its reused entries are the explainer's", () => {
  assert.deepEqual(LIMITS.report, {
    chapters: { min: 2, max: 5 },
    data: { min: 1, max: 200 },
    label: 12,
    quote: 200,
    content: {
      cover: { title: 16, subject: 12, period: 12 },
      "kpi-grid": { items: { min: 2, max: 4 }, label: 8 },
      "target-progress": { label: 12 },
      share: { parts: { min: 2, max: 5 }, title: 12 },
      trend: { points: { min: 2, max: 8 }, title: 12 },
      ranking: { points: { min: 3, max: 8 }, title: 12 },
      table: { columns: { min: 1, max: 3 }, rows: { min: 1, max: 5 }, title: 12 },
      "key-number": { label: 12 },
      chart: { points: { min: 2, max: 8 }, title: 12 },
      comparison: { title: 8, points: { min: 1, max: 4 }, point: 12 },
      "concept-card": { kicker: 8, title: 12, points: { min: 1, max: 4 }, point: 16, conclusion: 20 },
      "process-steps": { steps: { min: 2, max: 5 }, label: 8, detail: 16 },
      timeline: { events: { min: 2, max: 6 }, year: 8, label: 12, detail: 16 },
      "image-callouts": { callouts: { min: 1, max: 3 }, label: 10 },
      summary: { points: { min: 1, max: 4 }, point: 16 },
      "end-card": { title: 16, subtitle: 24 },
    },
  });
  for (const kind of ["comparison", "concept-card", "process-steps", "timeline", "image-callouts", "summary", "end-card"]) {
    assert.equal(LIMITS.report.content[kind], LIMITS.content[kind], kind);
  }
});

// --- JSON Schema -------------------------------------------------------------

test("report.schema.json exists exactly when the production set can validate a report", () => {
  const schema = reportJsonSchema();
  assert.equal(existsSync(REPORT_SCHEMA_FILE), schema !== null);
  if (schema !== null) assert.equal(readFileSync(REPORT_SCHEMA_FILE, "utf8"), `${JSON.stringify(schema, null, 2)}\n`);
});

test("the candidate set's report JSON Schema states the skeleton and the text rule", () => {
  const schema = reportJsonSchema(REPORT_CANDIDATES);
  assert.equal(schema.properties.preset.const, "report");
  assert.deepEqual([...schema.required].sort(), ["chapters", "data", "endCard", "hook", "music", "preset", "summary", "title", "version"]);
  assert.deepEqual(
    schemaScenes(schema).map(({ kind }) => kind),
    ["cover", "key-number", "summary", "end-card"],
  );
  const block = schema.properties.hook.properties.narration.items.items;
  assert.equal(block.minLength, 1);
  assert.equal(block.pattern, "^[^\\p{Cc}\\p{Cf}\\p{Co}\\p{Cs}\\p{Default_Ignorable_Code_Point}]*$");
  assert.equal(Object.hasOwn(block, "maxLength"), false);
  assert.match(block.description, /\b16\b/);
  assert.match(schema.description, /placeholder/);
});

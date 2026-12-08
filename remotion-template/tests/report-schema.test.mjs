// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The report branch of script.json (issue #963): the `preset` dispatch,
// the kind sets, the report top level and data items, the three report
// stages (shape, data, references and text), the scene contents of every
// report kind and the report JSON Schema. Expected messages are the fixture's exact texts; limits are
// literals here, not read from LIMITS. `业绩` is the first chapter's name.
// The module is imported as a namespace, so a missing export fails its
// tests, not the file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as dataModule from "../bin/report-data.mjs";
import * as schemaModule from "../bin/script-schema.mjs";
import { PRESETS } from "../src/kit/presets.ts";
import { TEXT_BOX } from "../src/kit/scenes/boxes.ts";
import { HANG } from "../src/kit/text.ts";
import { themes } from "../src/kit/theme.ts";
import { rawScript } from "./render/fixtures/explainer/fixture.mjs";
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
const repeat = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const Q3_ROWS = ["华东", "华南", "华北", "华中", "西南"];
const PARTS = repeat(8, (i) => `p${i + 1}`);

// The items the scene kinds name: two % items and their pp-diff, a plan,
// and eight parts in 万元, each displaying 4 code points (11万元 to
// 18万元), the display limit of a line of 8 points (task 4.4).
function maximalData() {
  return [
    ...minimalData(),
    valueItem("rate", "回款率", "%", "93", "回款率93%"),
    valueItem("rate_ly", "去年回款率", "%", "88", "去年回款率88%"),
    { id: "rate_pp", label: "回款率提升", unit: "个百分点", derive: { op: "pp-diff", of: ["rate", "rate_ly"] } },
    valueItem("plan", "销售计划", "万元", "1500", "销售计划1500万元"),
    ...PARTS.map((id, i) => valueItem(id, "分项", "万元", `${11 + i}`, `分项${11 + i}万元`)),
  ];
}

// One scene of each of the 13 body kinds across four chapters (4, 4, 4, 1),
// every list at its maximum where the tables allow and every optional field
// present.
const MAXIMAL_CONTENT = {
  "kpi-grid": () => ({
    items: [
      { figure: "sales", label: han(8), compare: "sales_growth" },
      { figure: "rate", label: han(8), compare: "rate_pp" },
      { figure: "sales_ly", label: han(8), compare: "sales_growth" },
      { figure: "plan", label: han(8), compare: "rate_pp" },
    ],
  }),
  "target-progress": () => ({ actual: "sales", target: "plan", label: han(12) }),
  share: () => ({ whole: "sales", parts: PARTS.slice(0, 5), title: han(12) }),
  trend: () => ({ type: "line", series: [...PARTS], title: han(12) }),
  ranking: () => ({ series: { table: "q3-销售", column: "销售额", rows: [...Q3_ROWS] }, title: han(12) }),
  table: () => ({ table: "q3-销售", columns: ["销售额", "完成率", "备注"], rows: [...Q3_ROWS], title: han(12) }),
  "key-number": () => ({ figure: "sales", label: han(12) }),
  chart: () => ({ type: "bar", title: han(12), points: { table: "monthly", column: "销售额", rows: ["7月", "8月", "9月"] } }),
  comparison: () => ({ left: { title: han(8), points: repeat(4, () => han(12)) }, right: { title: han(8), points: repeat(4, () => han(12)) } }),
  "concept-card": () => ({ kicker: han(8), title: han(12), points: repeat(4, () => han(16)), conclusion: han(20) }),
  "process-steps": () => ({ steps: repeat(5, () => ({ label: han(8), detail: han(16) })) }),
  timeline: () => ({ events: repeat(6, () => ({ year: "1998年", label: han(12), detail: han(16) })) }),
  "image-callouts": () => ({ callouts: repeat(3, () => ({ x: 0.5, y: 0.5, label: han(10) })) }),
};
const BODY_KINDS = Object.keys(MAXIMAL_CONTENT);

// The kinds without an image layout (tasks 4.2–4.5), whose report schemas
// have no image.
const NO_IMAGE = ["kpi-grid", "target-progress", "share", "trend", "ranking", "table", "chart"];

function maximalReport() {
  const scene = (kind) => ({ kind, narration: maxNarration(), ...(NO_IMAGE.includes(kind) ? {} : { image: IMAGE }), content: MAXIMAL_CONTENT[kind]() });
  const chapter = (kinds) => ({ name: han(6), scenes: kinds.map(scene) });
  return {
    version: 1,
    preset: "report",
    title: han(24),
    music: "calm-piano-02",
    // Every label at its limit: 12, and a part's 4, the label limit of the
    // trend's line of 8 points (task 4.4).
    data: maximalData().map((item) => ({ ...item, label: PARTS.includes(item.id) ? han(4) : han(12) })),
    // A cover has no image layout, so its schema has no image (task 4.2).
    hook: { kind: "cover", narration: maxNarration(), content: { title: han(16), subject: han(12), period: han(12) } },
    chapters: [BODY_KINDS.slice(0, 4), BODY_KINDS.slice(4, 8), BODY_KINDS.slice(8, 12), BODY_KINDS.slice(12)].map(chapter),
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

test("a report under an unusable set gives exactly the not-approved error; the production set accepts it", () => {
  const text = JSON.stringify(minimalReport());
  // The production set is the approved one since task 4.2.
  assert.equal(validateScript(text).ok, true);
  for (const reportKinds of [["cover", "summary", "end-card"], REPORT_CANDIDATES.filter((kind) => kind !== "summary")]) {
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

// Issue #964: a malformed table map, options or kind set is the caller's
// TypeError, never a throw from inside allowedLabels or the kind-set builder.
test("validateScript refuses a malformed table map, null options and a non-array reportKinds with a TypeError", () => {
  const text = JSON.stringify(minimalReport());
  const refused = (tables, options, message) =>
    assert.throws(() => validateScript(text, tables, options), (thrown) => {
      assert.equal(thrown.constructor, TypeError);
      assert.equal(thrown.message, message);
      return true;
    });
  refused({ x: null }, CANDIDATES, "validateScript expects a table map: x is not a table");
  refused({ Q3: monthly }, CANDIDATES, "validateScript expects a table map: Q3 is not a table name");
  refused({}, null, "validateScript expects an options object");
  refused({}, [], "validateScript expects an options object");
  refused({}, { reportKinds: "cover" }, "validateScript expects reportKinds as an array");
});

test("tableMapProblem gives each of its three problems, in key order, and passes this file's tables", () => {
  const { tableMapProblem } = dataModule;
  const short = structuredClone(monthly);
  short.rows[1].cells.pop();
  const textValue = structuredClone(monthly);
  textValue.rows[0].cells[0].value = "5";
  assert.equal(tableMapProblem(null), "is not an object");
  assert.equal(tableMapProblem([]), "is not an object");
  assert.equal(tableMapProblem({ monthly, "Q\n3": monthly }), "Q\\n3 is not a table name");
  assert.equal(tableMapProblem({ monthly, short }), "short is not a table");
  assert.equal(tableMapProblem({ value: textValue, Q3: monthly }), "value is not a table");
  assert.equal(tableMapProblem({ x: null }), "x is not a table");
  // The other in-memory tables of this file (long, stores, big, pair) pass
  // too: validateScript checks every map, and their tests pass unchanged.
  assert.equal(tableMapProblem(TABLES), undefined);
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
  assert.deepEqual(messagesOf(raw), [`chapter 1 业绩, scene 1 (unknown kind): kind is not an allowed kind (limit ${BODY_KINDS.join(" | ")})`]);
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

// Every report string, as [path, chapter, scene, where, field, limit], with
// the first and last entry of each list.
const inScene = (c, s, kind, inner, field, limit) => [
  ["chapters", c - 1, "scenes", s - 1, ...inner],
  `${c} ${han(6)}`,
  s,
  `chapter ${c} ${han(6)}, scene ${s} (${kind})`,
  field,
  limit,
];
const content = (c, s, kind, inner, field, limit) => inScene(c, s, kind, ["content", ...inner], `content.${field}`, limit);
const REPORT_STRINGS = [
  [["data", 0, "label"], null, null, "script", "data[0].label", 12],
  [["data", 14, "label"], null, null, "script", "data[14].label", 12],
  [["hook", "narration", 0, 0], null, "hook", "hook", "narration[0][0]", 16],
  [["hook", "narration", 3, 3], null, "hook", "hook", "narration[3][3]", 16],
  [["hook", "content", "title"], null, "hook", "hook", "content.title", 16],
  [["hook", "content", "subject"], null, "hook", "hook", "content.subject", 12],
  [["hook", "content", "period"], null, "hook", "hook", "content.period", 12],
  inScene(1, 1, "kpi-grid", ["narration", 0, 0], "narration[0][0]", 16),
  content(1, 1, "kpi-grid", ["items", 0, "label"], "items[0].label", 8),
  content(1, 1, "kpi-grid", ["items", 3, "label"], "items[3].label", 8),
  content(1, 2, "target-progress", ["label"], "label", 12),
  content(1, 3, "share", ["title"], "title", 12),
  content(1, 4, "trend", ["title"], "title", 12),
  content(2, 1, "ranking", ["title"], "title", 12),
  content(2, 2, "table", ["title"], "title", 12),
  content(2, 3, "key-number", ["label"], "label", 12),
  content(2, 4, "chart", ["title"], "title", 12),
  content(3, 1, "comparison", ["left", "title"], "left.title", 8),
  content(3, 1, "comparison", ["right", "title"], "right.title", 8),
  content(3, 1, "comparison", ["left", "points", 0], "left.points[0]", 12),
  content(3, 1, "comparison", ["right", "points", 3], "right.points[3]", 12),
  content(3, 2, "concept-card", ["kicker"], "kicker", 8),
  content(3, 2, "concept-card", ["title"], "title", 12),
  content(3, 2, "concept-card", ["points", 0], "points[0]", 16),
  content(3, 2, "concept-card", ["points", 3], "points[3]", 16),
  content(3, 2, "concept-card", ["conclusion"], "conclusion", 20),
  content(3, 3, "process-steps", ["steps", 0, "label"], "steps[0].label", 8),
  content(3, 3, "process-steps", ["steps", 4, "detail"], "steps[4].detail", 16),
  content(3, 4, "timeline", ["events", 0, "year"], "events[0].year", 8),
  content(3, 4, "timeline", ["events", 5, "label"], "events[5].label", 12),
  content(3, 4, "timeline", ["events", 0, "detail"], "events[0].detail", 16),
  inScene(4, 1, "image-callouts", ["narration", 3, 3], "narration[3][3]", 16),
  content(4, 1, "image-callouts", ["callouts", 0, "label"], "callouts[0].label", 10),
  content(4, 1, "image-callouts", ["callouts", 2, "label"], "callouts[2].label", 10),
  [["summary", "narration", 0, 0], null, "summary", "summary", "narration[0][0]", 16],
  [["summary", "content", "points", 0], null, "summary", "summary", "content.points[0]", 16],
  [["summary", "content", "points", 3], null, "summary", "summary", "content.points[3]", 16],
  [["endCard", "narration", 0, 0], null, "end-card", "end-card", "narration[0][0]", 16],
  [["endCard", "narration", 3, 3], null, "end-card", "end-card", "narration[3][3]", 16],
  [["endCard", "content", "title"], null, "end-card", "end-card", "content.title", 16],
  [["endCard", "content", "subtitle"], null, "end-card", "end-card", "content.subtitle", 24],
];

function setAt(raw, path, value) {
  const parent = path.slice(0, -1).reduce((node, key) => node[key], raw);
  parent[path.at(-1)] = value;
  return raw;
}

test("every report string refuses a bare figure, an invisible character, the empty string and one character over its limit", () => {
  for (const [path, chapter, scene, where, field, max] of REPORT_STRINGS) {
    const values = [
      ["1068万", NO_SUGGESTION, null],
      ["一​二", `does not match (limit ${TEXT_LIMIT})`, TEXT_LIMIT],
      ["", "is empty (limit non-empty)", "non-empty"],
      [han(max + 1), `expands to "${han(max + 1)}", ${max + 1} characters; the limit is ${max}`, null],
    ];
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

// --- the cover (task 4.2) ---------------------------------------------------------

test("a cover holds no image: an image on it is refused at the cover scene as an unknown key", () => {
  const raw = report((r) => (r.hook.image = "photo.png"));
  assert.deepEqual(check(raw).errors, [
    { chapter: null, scene: "hook", field: "image", limit: "unknown key", message: "hook: image is not allowed (limit unknown key)" },
  ]);
  passes(report());
});

// --- key-number in a report --------------------------------------------------

test("a report key-number names a data item and holds no value or unit", () => {
  assert.deepEqual(check(report((r) => (r.chapters[0].scenes[0].content.figure = "foo"))).errors, [
    { chapter: "1 业绩", scene: 1, field: "content.figure", limit: null, message: `${FIRST_SCENE}: content.figure names unknown item foo` },
  ]);
  assert.deepEqual(messagesOf(report((r) => (r.chapters[0].scenes[0].content.value = 1260))), [`${FIRST_SCENE}: content.value is not allowed (limit unknown key)`]);
  assert.deepEqual(messagesOf(report((r) => (r.chapters[0].scenes[0].content.unit = "万元"))), [`${FIRST_SCENE}: content.unit is not allowed (limit unknown key)`]);
});

// --- report scene contents ---------------------------------------------------

// Items the references name, added to the minimal report.
const REFERENCE_DATA = [
  valueItem("rate", "回款率", "%", "93", "回款率93%"),
  valueItem("rate_ly", "去年回款率", "%", "88", "去年回款率88%"),
  { id: "rate_pp", label: "回款率提升", unit: "个百分点", derive: { op: "pp-diff", of: ["rate", "rate_ly"] } },
  { id: "total", label: "两年合计", unit: "万元", derive: { op: "sum", of: ["sales", "sales_ly"] } },
  valueItem("plan", "销售计划", "万元", "1500", "销售计划1500万元"),
  valueItem("a", "甲", "万元", "500", "甲500万元"),
  valueItem("b", "乙", "家", "3", "乙3家"),
  valueItem("c", "丙", "", "7", "丙7"),
];

// The minimal report with its first scene replaced by one of `kind`.
const withScene = (kind, sceneContent, edit = () => {}) =>
  report((r) => {
    r.data.push(...structuredClone(REFERENCE_DATA));
    r.chapters[0].scenes[0] = { kind, narration: [["本章内容"]], content: sceneContent };
    edit(r);
  });
const inFirst = (kind, problems) => problems.map((problem) => `chapter 1 业绩, scene 1 (${kind}): ${problem}`);
const sceneMessages = (kind, sceneContent, tables) => messagesOf(withScene(kind, sceneContent), tables);

test("a kpi-grid holds 2–4 items", () => {
  const items = (n) => repeat(n, () => ({ figure: "sales", label: "销售额" }));
  assert.deepEqual(sceneMessages("kpi-grid", { items: items(5) }), inFirst("kpi-grid", ["content.items has too many entries (limit 2–4 items)"]));
  assert.deepEqual(sceneMessages("kpi-grid", { items: items(1) }), inFirst("kpi-grid", ["content.items has too few entries (limit 2–4 items)"]));
  passes(withScene("kpi-grid", { items: items(2) }));
});

// --- batch B's kinds hold no image (task 4.3) -------------------------------------

test("a kpi-grid, target-progress, share, trend, ranking, table or report chart holds no image: an image on it is refused at its scene as an unknown key", () => {
  const contents = {
    "kpi-grid": { items: [{ figure: "sales", label: "销售额" }, { figure: "plan", label: "计划" }] },
    "target-progress": { actual: "sales", target: "plan", label: "计划完成" },
    share: { whole: "total", parts: ["sales", "sales_ly"], title: "两年构成" },
    trend: { type: "line", series: ["sales", "plan"], title: "趋势" },
    ranking: { series: ["sales", "plan", "a"], title: "排名" },
    table: { table: "q3-销售", columns: ["销售额"], rows: ["华东"], title: "明细" },
    chart: { type: "bar", title: "对比", points: ["sales", "plan"] },
  };
  for (const kind of NO_IMAGE) {
    passes(withScene(kind, contents[kind]));
    const raw = withScene(kind, contents[kind], (r) => (r.chapters[0].scenes[0].image = "photo.png"));
    assert.deepEqual(check(raw).errors, [
      { chapter: "1 业绩", scene: 1, field: "image", limit: "unknown key", message: `chapter 1 业绩, scene 1 (${kind}): image is not allowed (limit unknown key)` },
    ], kind);
  }
});

test("a trend reads a table column", () => {
  passes(withScene("trend", { type: "bar", series: { table: "monthly", column: "销售额" }, title: "月度销售额" }));
});

test("each kind's list one over its limit, on the maximal report", () => {
  const where = (c, s, kind) => `chapter ${c} ${han(6)}, scene ${s} (${kind})`;
  const cases = [
    [1, 1, "kpi-grid", ["items"], "content.items", "2–4 items"],
    [1, 3, "share", ["parts"], "content.parts", "2–5 parts"],
    [1, 4, "trend", ["series"], "content.series", "2–8 points"],
    [2, 1, "ranking", ["series", "rows"], "content.series.rows", "3–8 points"],
    [2, 2, "table", ["columns"], "content.columns", "1–3 columns"],
    [2, 2, "table", ["rows"], "content.rows", "1–5 rows"],
    [2, 4, "chart", ["points", "rows"], "content.points.rows", "2–8 points"],
    [3, 1, "comparison", ["left", "points"], "content.left.points", "1–4 points"],
    [3, 2, "concept-card", ["points"], "content.points", "1–4 points"],
    [3, 3, "process-steps", ["steps"], "content.steps", "2–5 steps"],
    [3, 4, "timeline", ["events"], "content.events", "2–6 events"],
    [4, 1, "image-callouts", ["callouts"], "content.callouts", "1–3 callouts"],
  ];
  for (const [c, s, kind, inner, field, limit] of cases) {
    const raw = maximalReport();
    const list = [...inner].reduce((node, key) => node[key], raw.chapters[c - 1].scenes[s - 1].content);
    const max = Number(limit.split(/[–\s]/)[1]);
    while (list.length <= max) list.push(structuredClone(list[0]));
    assert.deepEqual(messagesOf(raw), [`${where(c, s, kind)}: ${field} has too many entries (limit ${limit})`], `${kind} ${field}`);
  }
  const ranking = maximalReport();
  ranking.chapters[1].scenes[0].content.series = ["sales", "sales_ly"];
  assert.deepEqual(messagesOf(ranking), [`${where(2, 1, "ranking")}: content.series has too few entries (limit 3–8 points)`]);
});

test("a timeline year is a report string: a bare year fails, a year in 年 passes", () => {
  const raw = withScene("timeline", { events: [{ year: "1998", label: "成立" }, { year: "2026年", label: "上市" }] });
  assert.deepEqual(messagesOf(raw), inFirst("timeline", ["content.events[0].year has the bare figure 1998; add it to data and use its placeholder"]));
  passes(withScene("timeline", { events: [{ year: "1998年", label: "成立" }, { year: "2026年", label: "上市" }] }));
});

test("figure, whole and compare fields name data items", () => {
  const kpi = (figure, compare) => ({ items: [{ figure, label: "销售额", ...(compare === undefined ? {} : { compare }) }, { figure: "sales", label: "销售额" }] });
  assert.deepEqual(sceneMessages("kpi-grid", kpi("foo")), inFirst("kpi-grid", ["content.items[0].figure names unknown item foo"]));
  assert.deepEqual(sceneMessages("kpi-grid", kpi("sales", "foo")), inFirst("kpi-grid", ["content.items[0].compare names unknown item foo"]));
  assert.deepEqual(sceneMessages("kpi-grid", kpi("sales", "sales")), inFirst("kpi-grid", ["content.items[0].compare names sales, which is not a growth or pp-diff item"]));
  assert.deepEqual(sceneMessages("kpi-grid", kpi("sales", "total")), inFirst("kpi-grid", ["content.items[0].compare names total, which is not a growth or pp-diff item"]));
  passes(withScene("kpi-grid", kpi("sales", "sales_growth")));
  passes(withScene("kpi-grid", kpi("rate", "rate_pp")));
  assert.deepEqual(sceneMessages("share", { whole: "foo", parts: ["a", "b"], title: "构成" }), inFirst("share", ["content.whole names unknown item foo"]));
});

test("a target-progress names its actual and target, and the target is not zero", () => {
  const tp = (actual, target) => ({ actual, target, label: "计划完成率" });
  assert.deepEqual(sceneMessages("target-progress", tp("foo", "plan")), inFirst("target-progress", ["content.actual names unknown item foo"]));
  assert.deepEqual(sceneMessages("target-progress", tp("sales", "foo")), inFirst("target-progress", ["content.target names unknown item foo"]));
  assert.deepEqual(sceneMessages("target-progress", tp("foo", "bar")), inFirst("target-progress", ["content.actual names unknown item foo"]));
  const zero = withScene("target-progress", tp("sales", "plan"), (r) => {
    const plan = r.data.find((item) => item.id === "plan");
    plan.value = "0";
    plan.quote = "销售计划0万元";
  });
  assert.deepEqual(messagesOf(zero), inFirst("target-progress", ["content.target target-progress divides by plan, which is 0"]));
  passes(withScene("target-progress", tp("sales", "plan")));
  const wide = withScene("target-progress", tp("sales", "plan"), (r) => {
    Object.assign(r.data[0], { value: "99999999", quote: "三季度销售额99999999万元" });
    Object.assign(r.data.find((item) => item.id === "plan"), { value: "0.01", quote: "销售计划0.01万元" });
  });
  assert.deepEqual(check(wide).errors, [
    {
      chapter: "1 业绩",
      scene: 1,
      field: "content",
      limit: null,
      message: "chapter 1 业绩, scene 1 (target-progress): content shows 999999990000%, 13 characters; the limit is 12, so ask the user for a larger unit",
    },
  ]);
});

test("share parts name distinct items in the whole's unit", () => {
  const share = (parts, whole = "sales") => ({ whole, parts, title: "构成" });
  assert.deepEqual(sceneMessages("share", share(["a", "foo"])), inFirst("share", ["content.parts[1] names unknown item foo"]));
  assert.deepEqual(sceneMessages("share", share(["a", "a"])), inFirst("share", ["content.parts[1] repeats a"]));
  assert.deepEqual(sceneMessages("share", share(["a", "b"])), inFirst("share", ["content.parts[1] names b in 家, not the whole's unit 万元"]));
  assert.deepEqual(
    sceneMessages("share", share(["b", "a", "c"])),
    inFirst("share", ["content.parts[0] names b in 家, not the whole's unit 万元", "content.parts[2] names c in no unit, not the whole's unit 万元"]),
  );
  assert.deepEqual(sceneMessages("share", share(["a", "b"], "foo")), inFirst("share", ["content.whole names unknown item foo"]));
  passes(withScene("share", share(["a", "sales_ly"], "total")));
});

const SERIES_KINDS = [
  ["trend", "series", (value) => ({ type: "line", series: value, title: "趋势" })],
  ["ranking", "series", (value) => ({ series: value, title: "排名" })],
  ["chart", "points", (value) => ({ type: "bar", title: "对比", points: value })],
];

test("trend, ranking and chart series name items or a table column", () => {
  const big = { label_header: "月份", columns: ["销售额"], rows: repeat(9, (i) => ({ label: `${i + 1}月`, cells: [cell(`${400 + i}`)] })) };
  const pair = { label_header: "地区", columns: ["销售额"], rows: [{ label: "华东", cells: [cell("630")] }, { label: "华南", cells: [cell("250")] }] };
  for (const [kind, key, make] of SERIES_KINDS) {
    const at = (value, problem, tables) => assert.deepEqual(sceneMessages(kind, make(value), tables), inFirst(kind, [`content.${key}${problem}`]), `${kind} ${JSON.stringify(value)}`);
    const min = kind === "ranking" ? 3 : 2;
    at(["sales", "sales_ly", "sales"], "[2] repeats sales");
    at(["sales", "sales_ly", "foo"], "[2] names unknown item foo");
    at({ table: "x", column: "销售额" }, ".table table x is not imported (imported: q3-销售, monthly)");
    at({ table: "monthly", column: "回款" }, ".column 回款 is not a column of monthly (columns: 销售额)");
    at({ table: "monthly", column: "销售额", rows: ["7月", "10月", "8月"] }, ".rows[1] 10月 is not a row of monthly (rows: 7月, 8月, 9月)");
    at({ table: "monthly", column: "销售额", rows: ["7月", "7月", "8月"] }, ".rows[1] repeats 7月");
    at({ table: "big", column: "销售额" }, ` takes 9 rows from big; the limit is ${min}–8 points`, { ...TABLES, big });
    at({ table: "q3-销售", column: "备注" }, " q3-销售 row 华东, column 备注 is text, not a number");
    at({ table: "q3-销售", column: "备注", rows: ["华南", "华东", "华北"] }, ".rows[0] q3-销售 row 华南, column 备注 is empty");
    passes(withScene(kind, make({ table: "monthly", column: "销售额" })));
    // Labels of at most 6 code points (task 4.4): 三季度销售额, 销售计划 and 甲.
    passes(withScene(kind, make(["sales", "plan", "a"])));
    if (kind === "ranking") at({ table: "pair", column: "销售额" }, " takes 2 rows from pair; the limit is 3–8 points", { ...TABLES, pair });
  }
});

test("a table names its table, columns and rows; text and empty cells pass", () => {
  const table = (name, columns, rows) => ({ table: name, columns, rows, title: "分区明细" });
  const rows = "(rows: 华东, 华南, 华北, 华中, 西南, 合计)";
  assert.deepEqual(sceneMessages("table", table("x", ["销售额"], ["华东"])), inFirst("table", ["content.table table x is not imported (imported: q3-销售, monthly)"]));
  assert.deepEqual(
    sceneMessages("table", table("q3-销售", ["销售额", "回款"], ["华东"])),
    inFirst("table", ["content.columns[1] 回款 is not a column of q3-销售 (columns: 销售额, 完成率, 备注)"]),
  );
  assert.deepEqual(sceneMessages("table", table("q3-销售", ["销售额"], ["东北"])), inFirst("table", [`content.rows[0] 东北 is not a row of q3-销售 ${rows}`]));
  assert.deepEqual(sceneMessages("table", table("q3-销售", ["销售额", "销售额"], ["华东"])), inFirst("table", ["content.columns[1] repeats 销售额"]));
  passes(withScene("table", table("q3-销售", ["销售额", "备注"], ["华东", "华南", "西南"])));
});

test("a scene's reference and text errors interleave in field order", () => {
  const cases = [
    ["chart", { type: "bar", title: "1068万", points: ["sales", "sales_ly", "foo"] }, [`content.title ${NO_SUGGESTION}`, "content.points[2] names unknown item foo"]],
    ["trend", { type: "line", series: ["sales", "sales_ly", "foo"], title: "1068万" }, ["content.series[2] names unknown item foo", `content.title ${NO_SUGGESTION}`]],
    [
      "kpi-grid",
      { items: [{ figure: "foo", label: "1068万", compare: "sales" }, { figure: "sales", label: "销售额" }] },
      ["content.items[0].figure names unknown item foo", `content.items[0].label ${NO_SUGGESTION}`, "content.items[0].compare names sales, which is not a growth or pp-diff item"],
    ],
    ["target-progress", { actual: "sales", target: "foo", label: "1068万" }, ["content.target names unknown item foo", `content.label ${NO_SUGGESTION}`]],
  ];
  for (const [kind, sceneContent, problems] of cases) assert.deepEqual(sceneMessages(kind, sceneContent), inFirst(kind, problems), kind);
});

test("a series is a list of item ids or {table, column, rows}", () => {
  const trend = (series) => ({ type: "line", ...(series === undefined ? {} : { series }), title: "趋势" });
  const cases = [
    [undefined, "content.series is missing (limit required)"],
    [5, "content.series has the wrong type (limit a list of item ids or {table, column, rows})"],
    [{ table: "monthly" }, "content.series.column is missing (limit required)"],
    [{ table: "monthly", column: "销售额", extra: 1 }, "content.series.extra is not allowed (limit unknown key)"],
    [["sales"], "content.series has too few entries (limit 2–8 points)"],
  ];
  for (const [series, problem] of cases) assert.deepEqual(sceneMessages("trend", trend(series)), inFirst("trend", [problem]), JSON.stringify(series));
});

test("a report key-number, chart and image-callouts refuse the explainer's fields", () => {
  const chart = { type: "bar", title: "对比", points: ["sales", "sales_ly"] };
  assert.deepEqual(sceneMessages("chart", { ...chart, unit: "万元" }), inFirst("chart", ["content.unit is not allowed (limit unknown key)"]));
  const callouts = { callouts: [{ x: 0.5, y: 0.5, label: "重点" }] };
  assert.deepEqual(sceneMessages("image-callouts", callouts), inFirst("image-callouts", ["image is missing (limit required)"]));
  passes(withScene("image-callouts", callouts, (r) => (r.chapters[0].scenes[0].image = "a.png")));
});

// --- the report check rules (task 5.1, issue #971) ---------------------------------
//
// Every expected tail is the fixture's pinned text, the sums worked out by
// hand in exact decimals.

// A share of whole `w` over parts p1, p2, …, every item in `unit`.
function shareOver(whole, parts, unit) {
  const ids = parts.map((_, i) => `p${i + 1}`);
  return withScene("share", { whole: "w", parts: ids, title: "构成" }, (r) =>
    r.data.push(valueItem("w", "整体", unit, whole, `整体${whole}${unit}`), ...parts.map((value, i) => valueItem(ids[i], "分项", unit, value, `分项${value}${unit}`))),
  );
}

test("share parts summing to more than the whole fail at content.parts, stating the exact sum and the whole", () => {
  assert.deepEqual(messagesOf(shareOver("100", ["70", "50"], "万元")), inFirst("share", ["content.parts parts sum to 120万元, more than the whole w (100万元)"]));
  assert.deepEqual(messagesOf(shareOver("0.3", ["0.1", "0.21"], "万元")), inFirst("share", ["content.parts parts sum to 0.31万元, more than the whole w (0.3万元)"]));
  assert.deepEqual(messagesOf(shareOver("100", ["70", "50"], "")), inFirst("share", ["content.parts parts sum to 120, more than the whole w (100)"]));
});

// Characterization: green before task 5.1 too.
test("share parts summing exactly to the whole pass, where a float sum would not; a part in another unit gives only the unit error", () => {
  passes(shareOver("0.3", ["0.1", "0.2"], "万元"));
  passes(shareOver("100", ["70", "30"], ""));
  // The numbers 1260 and 3 sum to more than a's 500, yet only the unit error is reported.
  const share = (parts) => ({ whole: "a", parts, title: "构成" });
  assert.deepEqual(sceneMessages("share", share(["sales", "b"])), inFirst("share", ["content.parts[1] names b in 家, not the whole's unit 万元"]));
});

// A table column whose stored cells carry % and no unit.
const pct = (text) => ({ value: Number(text), text, unit: "%" });
const MIXED = {
  label_header: "地区",
  columns: ["完成率"],
  rows: [
    { label: "华东", cells: [pct("93")] },
    { label: "华南", cells: [cell("87")] },
    { label: "华北", cells: [pct("78")] },
  ],
};

test("a trend, ranking or chart series whose points mix units fails at the field, naming each unit once by its first point", () => {
  for (const [kind, key, make] of SERIES_KINDS) {
    assert.deepEqual(sceneMessages(kind, make(["sales", "b", "plan"])), inFirst(kind, [`content.${key} mixes units: sales (万元), b (家)`]), kind);
    assert.deepEqual(
      sceneMessages(kind, make(["b", "sales", "c", "plan", "a"])),
      inFirst(kind, [`content.${key} mixes units: b (家), sales (万元), c (no unit)`]),
      kind,
    );
    assert.deepEqual(
      sceneMessages(kind, make({ table: "mixed", column: "完成率" }), { ...TABLES, mixed: MIXED }),
      inFirst(kind, [`content.${key} mixes units: 华东 (%), 华南 (no unit)`]),
      kind,
    );
  }
});

// Characterization: green before task 5.1 too.
test("a trend, ranking or chart series in one unit passes, a list or a table column", () => {
  for (const [kind, , make] of SERIES_KINDS) {
    passes(withScene(kind, make(["a", "plan", "sales"])));
    passes(withScene(kind, make({ table: "q3-销售", column: "完成率", rows: ["华东", "华南", "华北"] })));
  }
});

test("a target-progress whose actual and target differ in unit fails at content.target", () => {
  const tp = (actual, target) => ({ actual, target, label: "计划完成率" });
  assert.deepEqual(sceneMessages("target-progress", tp("sales", "b")), inFirst("target-progress", ["content.target names b in 家, not the actual's unit 万元"]));
  assert.deepEqual(sceneMessages("target-progress", tp("c", "plan")), inFirst("target-progress", ["content.target names plan in 万元, not the actual's unit no unit"]));
});

// Characterization: green before task 5.1 too.
test("a target-progress with mixed units still reports an unknown item first", () => {
  const tp = (actual, target) => ({ actual, target, label: "计划完成率" });
  assert.deepEqual(sceneMessages("target-progress", tp("foo", "b")), inFirst("target-progress", ["content.actual names unknown item foo"]));
  assert.deepEqual(sceneMessages("target-progress", tp("b", "foo")), inFirst("target-progress", ["content.target names unknown item foo"]));
});

// Characterization: green before task 5.1 too. Validation stops at the
// shape stage, so a kind outside the set gets no data check.
test("a share whose parts exceed its whole, under a kind set without share, reports only the unapproved kind", () => {
  const reportKinds = REPORT_CANDIDATES.filter((kind) => kind !== "share");
  const others = BODY_KINDS.filter((kind) => kind !== "share").join(" | ");
  assert.deepEqual(messagesOf(shareOver("100", ["70", "50"], "万元"), TABLES, { reportKinds }), [
    `chapter 1 业绩, scene 1 (share): kind is not an allowed kind (limit ${others})`,
  ]);
});

// --- the placeholder rule in batch E's kinds (task 4.6) ----------------------------

// The reused text kinds of batch E (task 4.6): one minimal content each,
// and the scene edit that the kind needs (image-callouts requires an image).
const REUSED = {
  comparison: [{ left: { title: "甲方", points: ["优势"] }, right: { title: "乙方", points: ["劣势"] } }],
  "concept-card": [{ title: "口碑", points: ["推荐"] }],
  "process-steps": [{ steps: [{ label: "签约" }, { label: "回款" }] }],
  timeline: [{ events: [{ year: "7月", label: "启动" }, { year: "9月", label: "完成" }] }],
  "image-callouts": [{ callouts: [{ x: 0.5, y: 0.5, label: "重点" }] }, (r) => (r.chapters[0].scenes[0].image = "a.png")],
};

// One text field of each reused kind, to hold a placeholder or a bare
// figure: its path under content, and its field name.
const REUSED_FIELDS = [
  ["comparison", ["left", "points", 0], "left.points[0]"],
  ["concept-card", ["points", 0], "points[0]"],
  ["process-steps", ["steps", 0, "label"], "steps[0].label"],
  ["timeline", ["events", 0, "label"], "events[0].label"],
  ["image-callouts", ["callouts", 0, "label"], "callouts[0].label"],
];

test("in each of comparison, concept-card, process-steps, timeline and image-callouts a placeholder in a text field expands in the playback copy, and a bare figure there fails at that field", () => {
  for (const [kind, path, field] of REUSED_FIELDS) {
    const [base, edit] = REUSED[kind];
    const withText = (text) => {
      const sceneContent = structuredClone(base);
      setAt(sceneContent, path, text);
      return withScene(kind, sceneContent, edit);
    };
    const result = passes(withText("销售{sales}"));
    const shown = path.reduce((node, key) => node[key], result.playback.chapters[0].scenes[0].content);
    assert.equal(shown, "销售1260万元", kind);
    assert.equal(path.reduce((node, key) => node[key], result.script.chapters[0].scenes[0].content), "销售{sales}", kind);
    assert.deepEqual(check(withText("销售1260万元")).errors, [
      {
        chapter: "1 业绩",
        scene: 1,
        field: `content.${field}`,
        limit: null,
        message: `chapter 1 业绩, scene 1 (${kind}): content.${field} has the bare figure 1260万元; use {sales}`,
      },
    ], kind);
  }
});

// --- the series fit (task 4.4) ------------------------------------------------

// The fit table as the fixture states it: for a line of n points, the
// largest label and display, in code points.
const FIT_TABLE = {
  2: { label: 6, display: 12 },
  3: { label: 6, display: 12 },
  4: { label: 6, display: 10 },
  5: { label: 6, display: 7 },
  6: { label: 6, display: 6 },
  7: { label: 4, display: 4 },
  8: { label: 4, display: 4 },
};

test("the fit table derives from TEXT_BOX's width, the report theme's caption size and HANG", () => {
  const caption = themes["report-light"].type.sizes.caption;
  assert.equal(TEXT_BOX.width, 1728);
  assert.equal(caption, 36);
  assert.equal(HANG, 2);
  const derived = {};
  for (let n = 2; n <= 8; n++) {
    const fit = Math.floor(TEXT_BOX.width / n / caption) - HANG;
    derived[n] = { label: Math.min(6, fit), display: Math.min(12, fit) };
  }
  assert.deepEqual(derived, FIT_TABLE);
  assert.deepEqual(schemaModule.LINE_FIT, derived);
});

// One error of the fit rule at point `i` of the first scene, whose series
// field is `key`.
const fitError = (kind, key, i, problem, limit) => ({
  chapter: "1 业绩",
  scene: 1,
  field: `content.${key}[${i}]`,
  limit,
  message: `chapter 1 业绩, scene 1 (${kind}): content.${key}[${i}] ${problem} (limit ${limit})`,
});

test("a series point's label of 7 code points is refused in each series kind, at its index in resolved order", () => {
  // 去年同期销售额, sales_ly's label, is 7 code points.
  const label = "label 去年同期销售额 is too long";
  for (const [kind, key, make] of SERIES_KINDS) {
    assert.deepEqual(check(withScene(kind, make(["sales", "sales_ly", "plan"]))).errors, [fitError(kind, key, 1, label, "6 code points")], kind);
  }
  // A ranking's resolved order is its series order, not its drawn order.
  assert.deepEqual(check(withScene("ranking", { series: ["plan", "sales", "sales_ly"], title: "排名" })).errors, [fitError("ranking", "series", 2, label, "6 code points")]);
});

test("a label is measured after its placeholders expand: {sales_ly} drawn as 1068万元 passes, and 上年{a} drawn as 上年500万元 is refused", () => {
  const relabel = (label) => (r) => (r.data[1].label = label);
  const trend = { type: "bar", series: ["sales", "sales_ly"], title: "对比" };
  const passed = passes(withScene("trend", trend, relabel("{sales_ly}")));
  assert.equal(passed.items.sales_ly.label, "1068万元");
  assert.deepEqual(check(withScene("trend", trend, relabel("上年{a}"))).errors, [
    fitError("trend", "series", 1, "label 上年500万元 is too long", "6 code points"),
  ]);
});

// n items q1…qn for a series, each labelled `label(i)` and displaying
// `digits(i)` digits in 万元 (2 more code points), pushed to the report.
const qIds = (n) => repeat(n, (i) => `q${i + 1}`);
const qItems = (n, label, digits) =>
  qIds(n).map((id, i) => {
    const text = "1".repeat(digits(i));
    return valueItem(id, label(i), "万元", text, `共${text}万元`);
  });
const qLine = (n, label, digits, kind = "trend") =>
  withScene(kind, kind === "chart" ? { type: "line", title: "走势", points: qIds(n) } : { type: "line", series: qIds(n), title: "走势" }, (r) =>
    r.data.push(...qItems(n, label, digits)),
  );

test("Line too dense for its figures: at 8 line points, a display of 1234.5万元, a 5-code-point display and a 5-code-point label are refused", () => {
  const dense = (edit) =>
    withScene("trend", { type: "line", series: qIds(8), title: "走势" }, (r) => {
      r.data.push(...qItems(8, () => "甲", () => 2));
      edit(r.data.slice(-8));
    });
  assert.deepEqual(check(dense((q) => Object.assign(q[5], { value: "1234.5", quote: "共1234.5万元" }))).errors, [
    fitError("trend", "series", 5, "1234.5万元 is too long for a line of 8 points", "4 code points"),
  ]);
  assert.deepEqual(check(dense((q) => Object.assign(q[2], { value: "111", quote: "共111万元" }))).errors, [
    fitError("trend", "series", 2, "111万元 is too long for a line of 8 points", "4 code points"),
  ]);
  assert.deepEqual(check(dense((q) => (q[7].label = "一二三四五"))).errors, [
    fitError("trend", "series", 7, "label 一二三四五 is too long for a line of 8 points", "4 code points"),
  ]);
  // One error per point, the label first; each point its own error.
  assert.deepEqual(check(dense((q) => {
    Object.assign(q[0], { label: "一二三四五", value: "111", quote: "共111万元" });
    Object.assign(q[1], { value: "111", quote: "共111万元" });
  })).errors, [
    fitError("trend", "series", 0, "label 一二三四五 is too long for a line of 8 points", "4 code points"),
    fitError("trend", "series", 1, "111万元 is too long for a line of 8 points", "4 code points"),
  ]);
});

test("at 8 bar points, labels of 6 and displays of 12 code points pass in each series kind", () => {
  const bars = {
    trend: { type: "bar", series: qIds(8), title: "趋势" },
    ranking: { series: qIds(8), title: "排名" },
    chart: { type: "bar", title: "对比", points: qIds(8) },
  };
  for (const [kind, content] of Object.entries(bars)) {
    passes(withScene(kind, content, (r) => r.data.push(...qItems(8, () => han(6), () => 10))));
  }
});

test("each row of the fit table holds at its limit and fails one past it, in a line trend and a line chart", () => {
  const LONG_DISPLAY = "script: data item q1: displays 11111111111万元, 13 characters; the limit is 12, so ask the user for a larger unit";
  for (const kind of ["trend", "chart"]) {
    const key = kind === "chart" ? "points" : "series";
    for (const [n, { label, display }] of Object.entries(FIT_TABLE).map(([n, row]) => [Number(n), row])) {
      const at = `${kind} n ${n}`;
      passes(qLine(n, () => han(label), () => display - 2, kind));
      const dense = label < 6 ? ` for a line of ${n} points` : "";
      assert.deepEqual(check(qLine(n, (i) => han(i === 0 ? label + 1 : label), () => display - 2, kind)).errors, [
        fitError(kind, key, 0, `label ${han(label + 1)} is too long${dense}`, `${label} code points`),
      ], `${at} label`);
      const over = qLine(n, () => han(label), (i) => (i === 0 ? display - 1 : display - 2), kind);
      if (display === 12) {
        // The figure limit: the data module refuses a 13-code-point display first.
        assert.deepEqual(check(over).errors.map(({ message }) => message), [LONG_DISPLAY], `${at} display`);
      } else {
        assert.deepEqual(check(over).errors, [
          fitError(kind, key, 0, `${"1".repeat(display - 1)}万元 is too long for a line of ${n} points`, `${display} code points`),
        ], `${at} display`);
      }
    }
  }
});

test("the explainer chart still accepts an image, and its schema still refuses highlight", () => {
  const chartScene = (edit = () => {}) => {
    const raw = rawScript();
    const content = { type: "bar", title: "对比", points: [{ label: "甲地", value: 36 }, { label: "乙地", value: 64 }] };
    raw.chapters[0].scenes[0] = { kind: "chart", narration: [["两地对比"]], image: "orbit.png", content };
    edit(raw.chapters[0].scenes[0]);
    return validateScript(JSON.stringify(raw));
  };
  assert.equal(chartScene().ok, true, JSON.stringify(chartScene().errors));
  assert.deepEqual(chartScene((scene) => (scene.content.highlight = 1)).errors.map(({ message }) => message), [
    "chapter 1 现象, scene 1 (chart): content.highlight is not allowed (limit unknown key)",
  ]);
});

// --- the table fit (task 4.5) -------------------------------------------------

// The table fit as the fixture states it: for a table of c columns, the
// largest label header, column header, row label and cell display, in code
// points.
const TABLE_FIT_TABLE = { 1: 12, 2: 10, 3: 7 };

test("the table fit derives from TEXT_BOX's width, the report theme's body size and HANG", () => {
  const body = themes["report-light"].type.sizes.body;
  assert.equal(TEXT_BOX.width, 1728);
  assert.equal(body, 48);
  assert.equal(HANG, 2);
  const derived = {};
  for (let c = 1; c <= 3; c++) derived[c] = Math.min(12, Math.floor(TEXT_BOX.width / (c + 1) / body) - HANG);
  assert.deepEqual(derived, TABLE_FIT_TABLE);
  assert.deepEqual(schemaModule.TABLE_FIT, derived);
});

const textCell = (text) => ({ value: null, text, unit: "" });
const numberCell = (text, unit = "") => ({ value: Number(text), text, unit });
// n code points, distinct per i: one of 甲乙丙丁戊 and n − 1 Han characters.
const named = (i, n) => `${"甲乙丙丁戊"[i]}${han(n - 1)}`;
// A table `wide` of `c` columns and `r` rows, every header, label and text
// cell n code points long; `edit` changes it. The scene names every column
// and row in table order.
function wideScene(c, r, n, edit = () => {}) {
  const wide = {
    label_header: han(n),
    columns: repeat(c, (j) => named(j, n)),
    rows: repeat(r, (i) => ({ label: named(i, n), cells: repeat(c, (j) => textCell(han(n).slice(0, n - 1) + "甲乙丙丁戊"[(i + j) % 5])) })),
  };
  edit(wide);
  const raw = withScene("table", { table: "wide", columns: [...wide.columns], rows: wide.rows.map((row) => row.label), title: "明细" });
  return { raw, tables: { ...TABLES, wide } };
}
const columnsOf = (c) => (c === 1 ? "1 column" : `${c} columns`);
// One error of the table fit at `field` of the first scene.
const tableError = (field, problem, c) => {
  const limit = `${TABLE_FIT_TABLE[c]} code points`;
  return {
    chapter: "1 业绩",
    scene: 1,
    field,
    limit,
    message: `chapter 1 业绩, scene 1 (table): ${field} ${problem} is too long for a table of ${columnsOf(c)} (limit ${limit})`,
  };
};
const fitOf = ({ raw, tables }) => check(raw, tables).errors;

test("each row of the table fit holds at its limit and fails one past it: the label header, a column header, a row label and a text cell", () => {
  for (const [c, k] of Object.entries(TABLE_FIT_TABLE).map(([c, k]) => [Number(c), k])) {
    const at = `c ${c}`;
    const atLimit = wideScene(c, 5, k);
    passes(atLimit.raw, atLimit.tables);
    const long = han(k + 1);
    assert.deepEqual(fitOf(wideScene(c, 5, k, (w) => (w.label_header = long))), [tableError("content.table", `label header ${long}`, c)], `${at} label header`);
    const header = `${"戊"}${han(k)}`;
    assert.deepEqual(fitOf(wideScene(c, 5, k, (w) => (w.columns[c - 1] = header))), [tableError(`content.columns[${c - 1}]`, header, c)], `${at} column header`);
    assert.deepEqual(fitOf(wideScene(c, 5, k, (w) => (w.rows[4].label = header))), [tableError("content.rows[4]", header, c)], `${at} row label`);
    const cell = han(k + 1);
    const column = named(c - 1, k);
    assert.deepEqual(fitOf(wideScene(c, 5, k, (w) => (w.rows[2].cells[c - 1] = textCell(cell)))), [tableError("content.rows[2]", `${column} cell ${cell}`, c)], `${at} text cell`);
  }
});

test("a number cell over the limit fails with the fit rule's message at 2 and 3 columns, and with resolveTable's at 1 column", () => {
  for (const [c, text, unit] of [[2, "1234567890", "%"], [3, "1234567", "%"], [3, "12345678", ""]]) {
    const k = TABLE_FIT_TABLE[c];
    const shown = `${text}${unit}`;
    assert.equal(Array.from(shown).length, k + 1);
    const atLimit = wideScene(c, 1, k, (w) => (w.rows[0].cells[0] = numberCell(shown.slice(0, k - unit.length), unit)));
    passes(atLimit.raw, atLimit.tables);
    assert.deepEqual(
      fitOf(wideScene(c, 1, k, (w) => (w.rows[0].cells[0] = numberCell(text, unit)))),
      [tableError("content.rows[0]", `${named(0, k)} cell ${shown}`, c)],
      `c ${c} ${shown}`,
    );
  }
  // At 1 column the limit is the figure limit, which resolveTable holds first.
  const over = wideScene(1, 1, 12, (w) => (w.rows[0].cells[0] = numberCell("1234567890123")));
  assert.deepEqual(fitOf(over), [
    {
      chapter: "1 业绩",
      scene: 1,
      field: "content.rows[0]",
      limit: null,
      message: `chapter 1 业绩, scene 1 (table): content.rows[0] wide row ${named(0, 12)}, column ${named(0, 12)} shows 1234567890123, 13 characters; the limit is 12, so ask the user for a larger unit`,
    },
  ]);
  const twelve = wideScene(1, 1, 12, (w) => (w.rows[0].cells[0] = numberCell("12345678901", "%")));
  passes(twelve.raw, twelve.tables);
});

test("the table fit gives one error per row, its label first, else its first cell over the limit, after the label header and each column header", () => {
  const long = han(8);
  const errors = fitOf(
    wideScene(3, 4, 7, (w) => {
      w.label_header = long;
      w.columns[0] = `甲${han(7)}`;
      w.columns[2] = `丙${han(7)}`;
      w.rows[0].label = `甲${han(7)}`;
      w.rows[0].cells[0] = textCell(`子${han(7)}`);
      w.rows[1].cells[1] = textCell(`丑${han(7)}`);
      w.rows[1].cells[2] = textCell(`寅${han(7)}`);
      w.rows[3].cells[2] = numberCell("12345678");
    }),
  );
  assert.deepEqual(errors, [
    tableError("content.table", `label header ${long}`, 3),
    tableError("content.columns[0]", `甲${han(7)}`, 3),
    tableError("content.columns[2]", `丙${han(7)}`, 3),
    tableError("content.rows[0]", `甲${han(7)}`, 3),
    tableError("content.rows[1]", `${named(1, 7)} cell 丑${han(7)}`, 3),
    tableError("content.rows[3]", `丙${han(7)} cell 12345678`, 3),
  ]);
});

test("Table cell too wide for its column: at 3 columns the text cell 华东区重点客户回款 is refused at its row, naming the column and the limit of 7 code points", () => {
  const q3 = structuredClone(Q3);
  q3.rows[0].cells[2] = textCell("华东区重点客户回款");
  const raw = withScene("table", { table: "q3-销售", columns: ["销售额", "完成率", "备注"], rows: ["华南", "华东"], title: "明细" });
  assert.deepEqual(check(raw, { ...TABLES, "q3-销售": q3 }).errors, [tableError("content.rows[1]", "备注 cell 华东区重点客户回款", 3)]);
  // The echoed text is escaped: U+2028 is no control character, so the cell
  // still gets the fit error.
  q3.rows[0].cells[2] = textCell("华东 重点客户回款");
  assert.deepEqual(check(raw, { ...TABLES, "q3-销售": q3 }).errors.map(({ message }) => message), [
    "chapter 1 业绩, scene 1 (table): content.rows[1] 备注 cell 华东\\u2028重点客户回款 is too long for a table of 3 columns (limit 7 code points)",
  ]);
  // A tab is a control character, which wins over the fit (issue #1012).
  q3.rows[0].cells[2] = textCell("华东\t重点客户回款");
  assert.deepEqual(check(raw, { ...TABLES, "q3-销售": q3 }).errors.map(({ message }) => message), [
    "chapter 1 业绩, scene 1 (table): content.rows[1] 备注 cell 华东\\t重点客户回款 holds a control character (limit no control characters)",
  ]);
});

// --- control characters in drawn table strings (issue #1012) ------------------

// One control-character error at `field` of the first scene, a `kind`
// scene; `shown` is the string as the message escapes it.
const controlError = (field, shown, kind = "table") => ({
  chapter: "1 业绩",
  scene: 1,
  field,
  limit: "no control characters",
  message: `chapter 1 业绩, scene 1 (${kind}): ${field} ${shown} holds a control character (limit no control characters)`,
});

test("a table scene refuses a line break in its label header at content.table", () => {
  assert.deepEqual(fitOf(wideScene(3, 5, 7, (w) => (w.label_header = "地区\n指标"))), [controlError("content.table", "label header 地区\\n指标")]);
});

test("a table scene refuses a line break in a column header at content.columns[j]", () => {
  assert.deepEqual(fitOf(wideScene(3, 5, 7, (w) => (w.columns[1] = "销售\n额"))), [controlError("content.columns[1]", "销售\\n额")]);
});

test("a table scene refuses a line break in a row label at content.rows[i]", () => {
  assert.deepEqual(fitOf(wideScene(3, 5, 7, (w) => (w.rows[2].label = "华东\n区"))), [controlError("content.rows[2]", "华东\\n区")]);
});

test("a table scene refuses a line break in a text cell at content.rows[i], naming the column header and the cell", () => {
  assert.deepEqual(fitOf(wideScene(3, 5, 7, (w) => (w.rows[1].cells[2] = textCell("多\n行")))), [controlError("content.rows[1]", `${named(2, 7)} cell 多\\n行`)]);
});

test("a table scene refuses a tab and a U+0007 in a row label", () => {
  assert.deepEqual(fitOf(wideScene(3, 5, 7, (w) => (w.rows[0].label = "华东\t区"))), [controlError("content.rows[0]", "华东\\t区")]);
  assert.deepEqual(fitOf(wideScene(3, 5, 7, (w) => (w.rows[3].label = "华东\u0007区"))), [controlError("content.rows[3]", "华东\\u0007区")]);
});

test("a row label over the table fit that also holds a line break gets only the control-character error", () => {
  const label = `华东\n${han(7)}`;
  assert.deepEqual(fitOf(wideScene(3, 5, 7, (w) => (w.rows[0].label = label))), [controlError("content.rows[0]", `华东\\n${han(7)}`)]);
});

test("within a row, cells are checked in column order: a cell with a line break before an over-long cell gives the control-character error", () => {
  const errors = fitOf(
    wideScene(3, 5, 7, (w) => {
      w.rows[1].cells[0] = textCell("多\n行");
      w.rows[1].cells[1] = textCell(`丑${han(7)}`);
    }),
  );
  assert.deepEqual(errors, [controlError("content.rows[1]", `${named(0, 7)} cell 多\\n行`)]);
});

// Passes before and after #1012: the first problem in a row is its label's.
test("a row whose label is over the table fit and whose cell holds a line break gets the label's fit error", () => {
  const label = `甲${han(7)}`;
  const errors = fitOf(
    wideScene(3, 5, 7, (w) => {
      w.rows[0].label = label;
      w.rows[0].cells[1] = textCell("多\n行");
    }),
  );
  assert.deepEqual(errors, [tableError("content.rows[0]", label, 3)]);
});

// monthly with its second row label `8\n月`.
const brokenMonthly = () => {
  const table = structuredClone(monthly);
  table.rows[1].label = "8\n月";
  return table;
};

for (const [kind, key, make] of SERIES_KINDS) {
  test(`a ${kind} over a table refuses a row label holding a line break at content.${key}[index]`, () => {
    const raw = withScene(kind, make({ table: "monthly", column: "销售额" }));
    assert.deepEqual(check(raw, { ...TABLES, monthly: brokenMonthly() }).errors, [fitError(kind, key, 1, "label 8\\n月 holds a control character", "no control characters")]);
  });
}

// A table of 7 one-column rows, each a 1- to 2-code-point label and a
// 3-digit cell, with row 3's label `label`.
const sevenRows = (label) => ({
  label_header: "地区",
  columns: ["数量"],
  rows: repeat(7, (i) => ({ label: i === 3 ? label : `${"甲乙丙丁戊己庚"[i]}地`, cells: [cell(`${100 + i}`)] })),
});
const sevenLine = () => withScene("trend", { type: "line", series: { table: "seven", column: "数量" }, title: "走势" });

// Passes before and after #1012: the label limit of a line of 7 points is 4.
test("a line trend of 7 points over a table refuses a 5-code-point row label with the label-length error", () => {
  assert.deepEqual(check(sevenLine(), { ...TABLES, seven: sevenRows("华东区域一") }).errors, [
    fitError("trend", "series", 3, "label 华东区域一 is too long for a line of 7 points", "4 code points"),
  ]);
});

test("a line trend of 7 points refuses the 5-code-point row label 华东\\n区域 with the control-character error, not the label-length error", () => {
  assert.deepEqual(check(sevenLine(), { ...TABLES, seven: sevenRows("华东\n区域") }).errors, [
    fitError("trend", "series", 3, "label 华东\\n区域 holds a control character", "no control characters"),
  ]);
});

// Passes before and after #1012: a string no scene draws is not checked.
test("an undrawn table string with a line break validates: a column, its cells and a row no table scene shows, and a label header under a series", () => {
  const q3 = structuredClone(Q3);
  q3.columns[2] = "备\n注";
  for (const row of q3.rows) row.cells[2] = textCell("多\n行");
  q3.rows[4].label = "西\n南";
  passes(withScene("table", { table: "q3-销售", columns: ["销售额", "完成率"], rows: ["华东", "华南"], title: "明细" }), { ...TABLES, "q3-销售": q3 });
  const headed = structuredClone(monthly);
  headed.label_header = "月\n份";
  for (const [kind, , make] of SERIES_KINDS) passes(withScene(kind, make({ table: "monthly", column: "销售额" })), { ...TABLES, monthly: headed });
});

// --- kind sets ---------------------------------------------------------------

test("the report candidates, in order", () => {
  assert.deepEqual(REPORT_CANDIDATES, [
    "cover",
    "kpi-grid",
    "target-progress",
    "share",
    "trend",
    "ranking",
    "table",
    "key-number",
    "chart",
    "comparison",
    "concept-card",
    "process-steps",
    "timeline",
    "image-callouts",
    "summary",
    "end-card",
  ]);
});

test("a kind set without ranking refuses a ranking scene and leaves it out of the JSON Schema", () => {
  const reportKinds = REPORT_CANDIDATES.filter((kind) => kind !== "ranking");
  const raw = withScene("ranking", { series: ["sales", "sales_ly", "plan"], title: "排名" });
  const others = BODY_KINDS.filter((kind) => kind !== "ranking").join(" | ");
  assert.deepEqual(messagesOf(raw, TABLES, { reportKinds }), [`chapter 1 业绩, scene 1 (ranking): kind is not an allowed kind (limit ${others})`]);
  assert.deepEqual(
    schemaScenes(reportJsonSchema(reportKinds)).map(({ kind }) => kind),
    ["cover", ...BODY_KINDS.filter((kind) => kind !== "ranking"), "summary", "end-card"],
  );
});

test("a kind set without one of comparison, concept-card, process-steps, timeline or image-callouts refuses a report holding it, while explainers still accept it", () => {
  const example = readFileSync(new URL("../script.json", import.meta.url), "utf8");
  for (const [kind, [sceneContent, edit]] of Object.entries(REUSED)) {
    const reportKinds = REPORT_CANDIDATES.filter((k) => k !== kind);
    const raw = withScene(kind, sceneContent, edit);
    passes(raw);
    const others = BODY_KINDS.filter((k) => k !== kind).join(" | ");
    assert.deepEqual(messagesOf(raw, TABLES, { reportKinds }), [`chapter 1 业绩, scene 1 (${kind}): kind is not an allowed kind (limit ${others})`], kind);
    // The explainer example holds the four text kinds; an image-callouts
    // with an image replaces the first scene of the render fixture.
    let explainer = example;
    if (kind === "image-callouts") {
      const fixture = rawScript();
      const [first] = fixture.chapters[0].scenes;
      fixture.chapters[0].scenes[0] = { kind, narration: first.narration, image: "a.png", content: sceneContent };
      explainer = JSON.stringify(fixture);
    }
    assert.ok(JSON.parse(explainer).chapters.some((chapter) => chapter.scenes.some((s) => s.kind === kind)), kind);
    assert.equal(validateScript(explainer, TABLES, { reportKinds }).ok, true, kind);
  }
});

// Task 4.6, stage 2: the user approved the five, so the production kind
// set (validateScript with no options) accepts a report holding each, the
// image-callouts with an image.
test("the production kind set accepts a report holding comparison, concept-card, process-steps, timeline or image-callouts", () => {
  for (const [kind, [sceneContent, edit]] of Object.entries(REUSED)) {
    const result = validateScript(JSON.stringify(withScene(kind, sceneContent, edit)), TABLES);
    assert.equal(result.ok, true, `${kind}: ${JSON.stringify(result.errors)}`);
    assert.equal(result.playback.chapters[0].scenes[0].kind, kind);
  }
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
    ["cover", ...BODY_KINDS, "summary", "end-card"],
  );
  const block = schema.properties.hook.properties.narration.items.items;
  assert.equal(block.minLength, 1);
  assert.equal(block.pattern, "^[^\\p{Cc}\\p{Cf}\\p{Co}\\p{Cs}\\p{Default_Ignorable_Code_Point}]*$");
  assert.equal(Object.hasOwn(block, "maxLength"), false);
  assert.match(block.description, /\b16\b/);
  assert.match(schema.description, /placeholder/);
});

// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// A report quote must occur in the saved request text (issue #1022): the
// model saves the user's request as request.txt, and every data item's
// quote must occur in it, both texts with the quote rule's invisible
// characters, thousands separators, whitespace and line breaks removed, on
// number boundaries. The expected messages are written out here from the
// change's design, never read from the module; the #1022 cases read their
// prompts from deploy/eval/requests.json, the evaluation's own copy. New
// exports are reached through namespaces, so a missing one fails its
// tests, not the file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runChecks } from "../bin/check-rules.mjs";
import { run } from "../bin/kit.mjs";
import * as io from "../bin/kit-io.mjs";
import * as data from "../bin/report-data.mjs";
import * as schema from "../bin/script-schema.mjs";
import { REQUEST_TEXT, TABLES, reportScript, reportSources, writeFiles } from "./fixtures/report/fixture.mjs";
import { rawScript } from "./render/fixtures/explainer/fixture.mjs";
import { kit as harnessKit } from "./kit-data-harness.mjs";

const { REPORT_CANDIDATES, REPORT_KINDS, validateScript } = schema;
const TEMPLATE = fileURLToPath(new URL("..", import.meta.url));
const REQUESTS = JSON.parse(readFileSync(new URL("../../deploy/eval/requests.json", import.meta.url), "utf8")).requests;
const CANDIDATES = { reportKinds: REPORT_CANDIDATES };
const NOT_IN_REQUEST = "quote does not occur in request.txt";
const MISSING = "script: request.txt is missing";
const EMPTY = "script: request.txt is empty";
const TOO_LONG = "script: request.txt is longer than 20000 code points (limit 20000 code points)";
const STAGE_TWO = "timeline.json: missing or not JSON; run node bin/kit.mjs timeline";

const textOf = (raw) => JSON.stringify(raw);
const codePoints = (text) => [...text].length;

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "report-quote-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const kit = (argv, root, extra = {}) => harnessKit(argv, root, { videos: join(root, "videos"), files: join(root, "files") }, run, extra);

// validateScript's one data error at data[index] for item id.
const dataError = (index, id, message) => ({ chapter: null, scene: null, field: `data[${index}]`, limit: null, message: `script: data item ${id}: ${message}` });
// A root error about request.txt.
const requestError = (message, limit = null) => ({ chapter: null, scene: null, field: "request.txt", limit, message });

// The fixture with its sales and sales_ly quotes replaced.
const quoting = (sales, salesLy) =>
  reportScript((raw) => {
    raw.data[0].quote = sales;
    raw.data[1].quote = salesLy;
  });

// The fixture with sales and sales_ly read from the q3-销售 table: a report
// with no quote item.
const quoteless = () =>
  reportScript((raw) => {
    raw.data[0] = { id: "sales", label: "三季度销售额", unit: "万元", from: { table: "q3-销售", row: "华东", column: "销售额" } };
    raw.data[1] = { id: "sales_ly", label: "去年同期销售额", unit: "万元", from: { table: "q3-销售", row: "华南", column: "销售额" } };
  });

const judged = (raw, request) => validateScript(textOf(raw), TABLES, { ...CANDIDATES, request });

// resolveData over one value item with the given quote, value and unit,
// against request.
const oneItem = (quote, value, unit, request) => data.resolveData([{ id: "x", label: "x", unit, value, quote }], {}, request);
const holds = (quote, value, unit, request) => oneItem(quote, value, unit, request).ok;

// --- the spec scenarios -----------------------------------------------------------

test("an invented quote fails at its item with quote does not occur in request.txt", () => {
  const raw = quoting("完成销售额1260万元", "上年同期销售额1068万元");
  assert.deepEqual(judged(raw, "完成销售额1260万元，同比增长18%"), { ok: false, errors: [dataError(1, "sales_ly", NOT_IN_REQUEST)] });
  // Both invented: one error each, in data order.
  assert.deepEqual(judged(raw, "同比增长18%").errors, [dataError(0, "sales", NOT_IN_REQUEST), dataError(1, "sales_ly", NOT_IN_REQUEST)]);
});

test("a quote's number must start and end on a number boundary of the request text", () => {
  const raw = quoting("60万元", "去年同期1068万元");
  raw.data[0].value = "60";
  assert.deepEqual(judged(raw, "完成销售额1260万元，去年同期1068万元").errors, [dataError(0, "sales", NOT_IN_REQUEST)]);
  for (const [quote, value, unit, request] of [
    ["60万元", "60", "万元", "完成销售额1260万元"],
    ["8人", "8", "人", "实际到岗48人"],
    ["2家", "2", "家", "有12家门店停业"],
    // A point, a sign or a grouped-number tail before it.
    ["5人", "5", "人", "平均到岗2.5人"],
    ["5%", "5", "%", "同比增长-5%"],
    ["5%", "5", "%", "同比下降−5%"],
    ["260人", "260", "人", "累计1'260人"],
    // A digit, or a point and a digit, after a quote that ends in one.
    ["编号12", "12", "", "编号123"],
    ["编号12", "12", "", "编号12.5"],
  ]) {
    assert.deepEqual(oneItem(quote, value, unit, request), { ok: false, errors: [{ index: 0, id: "x", message: `data item x: ${NOT_IN_REQUEST}` }] }, `${quote} in ${request}`);
  }
  for (const [quote, value, unit, request] of [
    ["60万元", "60", "万元", "完成销售额60万元"],
    ["8人", "8", "人", "实际到岗8人"],
    ["48人", "48", "人", "实际到岗48人"],
    ["12家", "12", "家", "有12家门店停业"],
    ["编号12", "12", "", "编号12。"],
    ["编号12", "12", "", "编号12.共"],
    // Not a digit at the quote's edge: no boundary applies there.
    ["到岗48人", "48", "人", "实际到岗48人"],
  ]) {
    assert.equal(holds(quote, value, unit, request), true, `${quote} in ${request}`);
  }
});

// The before-boundary is CLEAR_BEFORE in full: no digit followed by a run of
// `,`, `，`, `'` or `’` before a quote that starts with a digit, even when
// the comma is not a thousands separator the normalization deletes.
test("a quote that starts with a digit does not match after a grouped-number tail of the request", () => {
  const refused = { ok: false, errors: [{ index: 0, id: "x", message: `data item x: ${NOT_IN_REQUEST}` }] };
  for (const request of ["销售额1, 260万元", "销售额1，260万元", "销售额1， 260万元", "销售额1 ,260万元", "销售额1,,260万元", "销售额1’260万元"]) {
    assert.deepEqual(oneItem("260万元", "260", "万元", request), refused, request);
  }
  // Without the digit before the run, the quote holds.
  for (const request of ["销售额：, 260万元", "合计，260万元"]) assert.equal(holds("260万元", "260", "万元", request), true, request);
});

// The boundaries are judged on the request's intact form: separators and
// invisible characters gone, whitespace and line breaks kept, so a bullet,
// a list number or a line break never joins a number.
test("a bullet, a list number or a line break in the request is no number boundary", () => {
  const refused = { ok: false, errors: [{ index: 0, id: "x", message: `data item x: ${NOT_IN_REQUEST}` }] };
  for (const [quote, value, unit, request] of [
    ["2024年销售额1260万元", "1260", "万元", "- 2024年销售额1260万元"],
    ["1260万元", "1260", "万元", "1. 1260万元"],
    ["销售额：1260", "1260", "", "销售额：1260\n2024年目标1500"],
  ]) {
    assert.equal(holds(quote, value, unit, request), true, `${quote} in ${JSON.stringify(request)}`);
  }
  // A number after another number and a space keeps its grouping tail.
  assert.deepEqual(oneItem("1260万元", "1260", "万元", "Q3 1260万元"), refused);
  assert.deepEqual(oneItem("260万元", "260", "万元", "1 260万元"), refused);
});

// After a quote that ends with a digit, CLEAR_AFTER_BARE; after one that
// ends with a magnitude, CLEAR_AFTER_UNIT.
test("the request may not continue a quote's last number with a percent sign or a further magnitude", () => {
  const refused = { ok: false, errors: [{ index: 0, id: "x", message: `data item x: ${NOT_IN_REQUEST}` }] };
  assert.deepEqual(oneItem("同比增长18", "18", "", "同比增长18%"), refused);
  assert.deepEqual(oneItem("同比增长18", "18", "", "同比增长18 %"), refused);
  assert.deepEqual(oneItem("同比增长18", "18", "", "同比增长18万"), refused);
  assert.deepEqual(oneItem("市场规模5万", "5", "万", "市场规模5万亿元"), refused);
  assert.deepEqual(oneItem("市场规模5万", "5", "万", "市场规模5万 亿元"), refused);
  for (const [quote, value, unit, request] of [
    ["同比增长18%", "18", "%", "同比增长18%"],
    ["同比增长18", "18", "", "同比增长18，"],
    ["市场规模5万", "5", "万", "市场规模5万元"],
  ]) {
    assert.equal(holds(quote, value, unit, request), true, `${quote} in ${request}`);
  }
});

// A quote led by a sign and a digit is number-led: CLEAR_BEFORE holds at the sign.
test("a quote that starts with a sign and a digit gets the before-boundary at its sign", () => {
  const refused = { ok: false, errors: [{ index: 0, id: "x", message: `data item x: ${NOT_IN_REQUEST}` }] };
  assert.deepEqual(oneItem("-5%", "-5", "%", "预计增长3-5%"), refused);
  assert.deepEqual(oneItem("+5%", "5", "%", "预计增长3+5%"), refused);
  for (const [quote, value, unit, request] of [
    ["-5%", "-5", "%", "增长-5%"],
    ["-5%", "-5", "%", "增长率 -5%"],
    ["+5%", "5", "%", "增长+5%"],
  ]) {
    assert.equal(holds(quote, value, unit, request), true, `${quote} in ${request}`);
  }
});

// An accepted limit (design Risks): a list written with `，` between
// three-digit numbers normalizes as one grouped number, so one member does
// not occur in the request on its own. Only this failing half is pinned:
// the occurrence check has no exported seam, and through a full item the
// whole list 「630，250，180万元」 already fails the quote rule for 180.
test("a member of a list of three-digit numbers joined by ， does not occur in the request", () => {
  const request = "三个区域分别为630，250，180万元";
  assert.equal(holds("180万元", "180", "万元", undefined), true, "the quote rule alone accepts it");
  assert.deepEqual(oneItem("180万元", "180", "万元", request), { ok: false, errors: [{ index: 0, id: "x", message: `data item x: ${NOT_IN_REQUEST}` }] });
});

test("both texts drop the quote rule's separators and invisible characters, whitespace and line breaks before matching", () => {
  const raw = quoting("三季度销售额1260万元", "去年同期1068万元");
  for (const request of [
    "三季度销售额 1,260 万元，去年同期1068万元",
    "三季度销售额1，260万元\n去年同期\r\n1068万元",
    "三季度销售额​1260 万元，去年同期\t1068万元",
  ]) {
    assert.equal(judged(raw, request).ok, true, request);
  }
  assert.equal(holds("销售额 1,260 万元", "1260", "万元", "销售额1260万元"), true);
  assert.equal(holds("销售额1260万元", "1260", "万元", "销售额 1,260 万元"), true);
  // Digits are not folded: a full-width figure in the request is not the quote's.
  assert.equal(holds("销售额1260万元", "1260", "万元", "销售额１２６０万元"), false);
});

test("a report with a quote item and no request.txt fails once with request.txt is missing", () => {
  assert.deepEqual(judged(reportScript(), null), { ok: false, errors: [requestError(MISSING)] });
});

test("validateScript without options.request reads and requires no request text, for a report and an explainer", () => {
  const invented = textOf(quoting("完成销售额1260万元", "上年同期销售额1068万元"));
  assert.equal(validateScript(invented, TABLES, CANDIDATES).ok, true);
  assert.equal(validateScript(invented, TABLES, { ...CANDIDATES, request: undefined }).ok, true);
  // The renderer's call: no options at all.
  assert.equal(validateScript(invented, TABLES).ok, true);
  const explainer = textOf(rawScript());
  for (const request of [undefined, null, "", "无关的文字"]) {
    assert.deepEqual(validateScript(explainer, {}, { request }), validateScript(explainer), String(request));
  }
});

// --- the #1022 quotes ----------------------------------------------------------------

test("the four invented quotes of #1022 fail against their request's prompt, and a real quote of each passes", () => {
  const prompt = (id) => {
    const found = REQUESTS.find((request) => request.id === id);
    assert.ok(found, `deploy/eval/requests.json has no request ${id}`);
    return found.prompt;
  };
  for (const [id, invented, real] of [
    ["report-hr-h1", ["去年同期试用期通过率为85%", "85", "%"], ["试用期通过率为91%", "91", "%"]],
    ["report-sales-review", ["上年同期销售额1068万元", "1068", "万元"], ["完成销售额1260万元", "1260", "万元"]],
    ["report-sales-review", ["上季度回款率88%", "88", "%"], ["回款率达到93%", "93", "%"]],
    ["report-stores-q3", ["门店总数100家", "100", "家"], ["有12家门店停业6天", "12", "家"]],
  ]) {
    const request = prompt(id);
    // The quote rule alone accepts each: only the request check refuses it.
    assert.equal(holds(...invented, undefined), true, invented[0]);
    assert.deepEqual(oneItem(...invented, request), { ok: false, errors: [{ index: 0, id: "x", message: `data item x: ${NOT_IN_REQUEST}` }] }, `${id}: ${invented[0]}`);
    assert.equal(holds(...real, request), true, `${id}: ${real[0]}`);
  }
});

// --- the request text's own rules -------------------------------------------------------

test("an empty request.txt fails, with or without a quote item", () => {
  for (const request of ["", " \n\t\n"]) {
    assert.deepEqual(judged(reportScript(), request), { ok: false, errors: [requestError(EMPTY)] }, JSON.stringify(request));
    assert.deepEqual(judged(quoteless(), request), { ok: false, errors: [requestError(EMPTY)] }, JSON.stringify(request));
  }
});

test("request.txt of 20 000 code points passes and of 20 001 fails, counted in code points", () => {
  // 𠀀 is two UTF-16 code units and one code point.
  const at = (n) => `${REQUEST_TEXT}${"𠀀".repeat(n - codePoints(REQUEST_TEXT))}`;
  assert.equal(codePoints(at(20000)), 20000);
  assert.ok(at(20000).length > 20000);
  assert.equal(judged(reportScript(), at(20000)).ok, true);
  assert.deepEqual(judged(reportScript(), at(20001)), { ok: false, errors: [requestError(TOO_LONG, "20000 code points")] });
});

test("a report with no quote item and no request.txt passes", () => {
  assert.equal(judged(quoteless(), null).ok, true);
  assert.equal(judged(quoteless(), REQUEST_TEXT).ok, true);
});

test("options.request of any type but a string, null or undefined is a TypeError, for a report and an explainer", () => {
  for (const text of [textOf(reportScript()), textOf(rawScript())]) {
    for (const request of [0, false, {}, [], Buffer.from("销售额1260万元"), Symbol("r")]) {
      assert.throws(() => validateScript(text, TABLES, { ...CANDIDATES, request }), TypeError, String(typeof request));
    }
  }
});

// --- reading request.txt ------------------------------------------------------------------

test("readRequest gives request.txt's text and bytes, both null when it is absent", async (t) => {
  const root = tempRoot(t);
  assert.deepEqual(await io.readRequest(root), { text: null, bytes: null });
  const bytes = Buffer.from("三季度销售额1260万元\n");
  writeFileSync(join(root, "request.txt"), bytes);
  assert.deepEqual(await io.readRequest(root), { text: "三季度销售额1260万元\n", bytes });
});

test("readRequest refuses a symlink, a directory, a FIFO and invalid UTF-8", async (t) => {
  const cases = [
    ["a symlink", (root) => {
      writeFileSync(join(root, "real.txt"), REQUEST_TEXT);
      symlinkSync(join(root, "real.txt"), join(root, "request.txt"));
    }, "request.txt: is a symlink"],
    ["a directory", (root) => mkdirSync(join(root, "request.txt")), "request.txt: is not a regular file"],
    ["a FIFO", (root) => execFileSync("mkfifo", [join(root, "request.txt")]), "request.txt: is not a regular file"],
    ["invalid UTF-8", (root) => writeFileSync(join(root, "request.txt"), Buffer.from([0xe9, 0x94, 0x80, 0xff, 0x0a])), "request.txt: is not valid UTF-8; save it again as UTF-8 text"],
  ];
  for (const [name, plant, message] of cases) {
    const root = tempRoot(t);
    plant(root);
    await assert.rejects(io.readRequest(root), (thrown) => {
      assert.ok(thrown instanceof io.Refusal, `${name}: ${thrown}`);
      assert.equal(thrown.message, message, name);
      return true;
    });
  }
});

test("requestFor reads request.txt only for a report text", async (t) => {
  const root = tempRoot(t);
  writeFileSync(join(root, "request.txt"), REQUEST_TEXT);
  for (const text of [textOf(rawScript()), "{", '{"preset": "course"}']) {
    assert.deepEqual(await io.requestFor(root, text), { text: undefined, bytes: undefined }, text);
  }
  assert.deepEqual(await io.requestFor(root, textOf(reportScript())), await io.readRequest(root));
});

// --- every CLI path that validates -----------------------------------------------------------

// The report fixture's sources on disk, request.txt holding request.
function reportProject(t, raw = reportScript(), request = REQUEST_TEXT) {
  const root = tempRoot(t);
  writeFiles(root, reportSources(raw, TABLES, request));
  return root;
}

const NO_PROBE = { probe: async () => assert.fail("the probe must not run") };
const stageOne = async (root) => (await runChecks(root, { reportKinds: REPORT_CANDIDATES, ...NO_PROBE })).reasons;

test("voice, voice-import, timeline and the check's stage 1 refuse a quote the request does not hold", async (t) => {
  const root = reportProject(t, reportScript(), "三季度销售额 1,260 万元，同比增长18%。");
  const detail = `  script: data item sales_ly: ${NOT_IN_REQUEST}\n`;
  for (const command of ["voice", "voice-import", "timeline"]) {
    assert.deepEqual(await kit([command], root, CANDIDATES), { code: 1, out: "", err: `kit ${command}: script.json is invalid\n${detail}` }, command);
  }
  assert.deepEqual(await stageOne(root), [`script: data item sales_ly: ${NOT_IN_REQUEST}`]);
});

test("voice, timeline and the check's stage 1 refuse a report with no request.txt, or one that is not a regular UTF-8 file", async (t) => {
  const missing = reportProject(t, reportScript(), null);
  assert.deepEqual(await kit(["voice"], missing, CANDIDATES), { code: 1, out: "", err: `kit voice: script.json is invalid\n  ${MISSING}\n` });
  assert.deepEqual(await stageOne(missing), [MISSING]);
  for (const [plant, message] of [
    [(root) => symlinkSync(join(root, "script.json"), join(root, "request.txt")), "request.txt: is a symlink"],
    [(root) => mkdirSync(join(root, "request.txt")), "request.txt: is not a regular file"],
    [(root) => writeFileSync(join(root, "request.txt"), Buffer.from([0xff])), "request.txt: is not valid UTF-8; save it again as UTF-8 text"],
  ]) {
    const root = reportProject(t, reportScript(), null);
    plant(root);
    for (const command of ["voice", "timeline"]) assert.deepEqual(await kit([command], root, CANDIDATES), { code: 1, out: "", err: `kit ${command}: ${message}\n` }, message);
    assert.deepEqual(await stageOne(root), [message]);
  }
});

test("the check's stage 1 passes the fixture with its request.txt and goes on to the timeline", async (t) => {
  const log = [];
  const { reasons } = await runChecks(reportProject(t), { reportKinds: REPORT_CANDIDATES, ...NO_PROBE, log: (line) => log.push(line) });
  assert.deepEqual(reasons, [STAGE_TWO]);
  assert.deepEqual(log, ["check: stage 1 schema", "check: stage 2 timeline"]);
});

test("an explainer with a stray request.txt runs voice, timeline and the check's stage 1 as without it", async (t) => {
  const root = tempRoot(t);
  writeFileSync(join(root, "script.json"), textOf(rawScript()));
  const outcomes = async () => ({ voice: await kit(["voice"], root), timeline: await kit(["timeline"], root), checked: await runChecks(root) });
  const without = await outcomes();
  for (const plant of [
    () => writeFileSync(join(root, "request.txt"), "无关的文字"),
    () => writeFileSync(join(root, "request.txt"), Buffer.from([0xff])),
    () => symlinkSync(join(root, "script.json"), join(root, "request.txt")),
    () => mkdirSync(join(root, "request.txt")),
  ]) {
    rmSync(join(root, "request.txt"), { recursive: true, force: true });
    plant();
    assert.deepEqual(await outcomes(), without);
  }
});

// --- the example ---------------------------------------------------------------------------

// examples/report as kit new --preset report leaves it, with the example's
// request.txt copied in when `request` is set.
function exampleProject(t, request) {
  const root = tempRoot(t);
  const example = join(TEMPLATE, "examples", "report");
  cpSync(join(example, "script.json"), join(root, "script.json"));
  cpSync(join(example, "data"), join(root, "data"), { recursive: true });
  if (request) cpSync(join(example, "request.txt"), join(root, "request.txt"));
  return root;
}

test("examples/report/request.txt holds every quote of the example, which passes the check's stage 1 with it and only with it", async (t) => {
  const example = join(TEMPLATE, "examples", "report");
  const text = readFileSync(join(example, "script.json"), "utf8");
  const request = readFileSync(join(example, "request.txt"), "utf8");
  const { tables } = await io.readTables(example);
  assert.equal(validateScript(text, tables, { reportKinds: REPORT_KINDS, request }).ok, true);
  for (const quote of JSON.parse(text).data.flatMap((item) => (Object.hasOwn(item, "quote") ? [item.quote] : []))) {
    const without = request.replaceAll(quote, "");
    assert.equal(validateScript(text, tables, { reportKinds: REPORT_KINDS, request: without }).ok, false, quote);
  }
  const log = [];
  assert.deepEqual((await runChecks(exampleProject(t, true), { ...NO_PROBE, log: (line) => log.push(line) })).reasons, [STAGE_TWO]);
  assert.deepEqual(log, ["check: stage 1 schema", "check: stage 2 timeline"]);
  assert.deepEqual((await runChecks(exampleProject(t, false), NO_PROBE)).reasons, [MISSING]);
});

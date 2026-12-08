// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The gallery's catalog rules, contentSchema, the bundle-side import lists
// and the CLI refusals that run before any bundle (task 4.1). Expected
// messages are the fixture's ten ordered rule texts; the content schema is
// compared with the scene schemas inside scriptJsonSchema().

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { expandText, resolveProgress } from "../bin/report-data.mjs";
import { BODY_KINDS, contentSchema, reportPropsSchema, scriptJsonSchema } from "../bin/script-schema.mjs";
import * as catalogModule from "../src/kit/gallery/catalog.ts";

const { candidates, validateCatalog } = catalogModule;

const TEMPLATE = fileURLToPath(new URL("..", import.meta.url));
const GALLERY = join(TEMPLATE, "bin", "gallery.mjs");
const OK_CATALOG = join(TEMPLATE, "tests", "render", "fixtures", "gallery", "ok", "catalog.ts");
const RULES = join(TEMPLATE, "src", "kit", "gallery", "catalog-rules.ts");
const USAGE = "kit gallery: usage: node bin/gallery.mjs --out <dir> [--preset <name>]\n";

// The fixture's ok catalog.ts imports ./catalog-rules.ts, which exists only
// once it is copied over src/kit/gallery/catalog.ts. Loaded here beside a
// shim that re-exports the real rules module.
async function okCatalog(t) {
  const dir = mkdtempSync(join(tmpdir(), "gallery-ok-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(OK_CATALOG, join(dir, "catalog.ts"));
  writeFileSync(join(dir, "catalog-rules.ts"), `export * from ${JSON.stringify(pathToFileURL(RULES).href)};\n`);
  return import(pathToFileURL(join(dir, "catalog.ts")).href);
}

const timing = () => ({
  durationInFrames: 60,
  narrationEndFrame: 30,
  sentences: [{ blocks: [{ text: "为什么", startFrame: 0, endFrame: 12 }, { text: "会这样", startFrame: 14, endFrame: 30 }] }],
});

function candidate(overrides = {}) {
  return {
    id: "quiz",
    kind: "question",
    source: "written for the kit",
    minFrames: 60,
    entranceFrames: 10,
    samples: [{ id: "max", content: { question: "筷子为何看起来折断" }, image: null, timing: timing() }],
    ...overrides,
  };
}

function rejects(list, message) {
  assert.throws(() => validateCatalog(list), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, `kit gallery: ${message}`);
    return true;
  });
}

const withSample = (change) => {
  const c = candidate();
  change(c.samples[0]);
  return [c];
};
const withTiming = (change) => withSample((s) => change(s.timing));

// --- validateCatalog ----------------------------------------------------------

test("the tracked catalog passes validateCatalog", () => {
  assert.equal(validateCatalog(candidates), undefined);
});

test("the ok fixture catalog passes: one placeholder question with max and overflow", async (t) => {
  const ok = await okCatalog(t);
  assert.equal(ok.validateCatalog(ok.candidates), undefined);
  assert.deepEqual(
    ok.candidates.map(({ id, kind, minFrames, entranceFrames, samples }) => [id, kind, minFrames, entranceFrames, samples.map((s) => s.id)]),
    [["placeholder", "question", 60, 10, ["max", "overflow"]]],
  );
  for (const sample of ok.candidates[0].samples) {
    assert.equal(Array.from(sample.content.question).length, 24, sample.id);
    assert.deepEqual(sample.timing.sentences.map((s) => s.blocks.map((b) => [b.startFrame, b.endFrame])), [[[0, 30]]]);
    assert.equal(sample.timing.durationInFrames, 60);
  }
});

test("a valid catalog of several candidates and kinds passes", () => {
  const hook = candidate({ id: "hook-a", kind: "hook", samples: [{ id: "s1", content: { title: "光的折射" }, image: "photo.png", timing: timing() }] });
  assert.equal(validateCatalog([candidate(), hook]), undefined);
});

test("rule 1: the catalog is an array", () => {
  rejects({}, "catalog: is not an array");
  rejects(null, "catalog: is not an array");
});

test("rule 2: an invalid, reserved or repeated id", () => {
  const problem = "id is invalid, reserved or repeated";
  rejects([candidate({ id: "Quiz" })], `Quiz: ${problem}`);
  rejects([candidate({ id: "a--b" })], `a--b: ${problem}`);
  rejects([candidate({ id: "-a" })], `-a: ${problem}`);
  rejects([candidate({ id: "a".repeat(41) })], `${"a".repeat(41)}: ${problem}`);
  rejects([candidate({ id: "theme" })], `theme: ${problem}`);
  rejects([candidate(), candidate()], `quiz: ${problem}`);
  rejects([candidate({ id: 7 })], `7: ${problem}`);
  assert.equal(validateCatalog([candidate({ id: "a".repeat(40) })]), undefined);
});

test("rule 3: the kind is a scene kind", () => {
  rejects([candidate({ kind: "custom" })], "quiz: kind is not a scene kind");
  rejects([candidate({ kind: "poster" })], "quiz: kind is not a scene kind");
});

test("rule 4: the source is one non-empty line", () => {
  rejects([candidate({ source: "" })], "quiz: source must be one non-empty line");
  rejects([candidate({ source: "  " })], "quiz: source must be one non-empty line");
  rejects([candidate({ source: "a\nb" })], "quiz: source must be one non-empty line");
  rejects([candidate({ source: null })], "quiz: source must be one non-empty line");
});

test("rule 5: integer frames with 0 ≤ entranceFrames < minFrames", () => {
  const problem = "quiz: needs integers 0 ≤ entranceFrames < minFrames";
  rejects([candidate({ entranceFrames: 60 })], problem);
  rejects([candidate({ entranceFrames: -1 })], problem);
  rejects([candidate({ minFrames: 60.5 })], problem);
  rejects([candidate({ entranceFrames: "10" })], problem);
});

test("rule 6: at least one sample", () => {
  rejects([candidate({ samples: [] })], "quiz: has no samples");
  rejects([candidate({ samples: null })], "quiz: has no samples");
});

test("rule 7: a sample id is valid and unique within its candidate", () => {
  const sample = candidate().samples[0];
  rejects([candidate({ samples: [{ ...sample, id: "a--b" }] })], "quiz/a--b: id is invalid or repeated");
  rejects([candidate({ samples: [{ ...sample, id: "a".repeat(21) }] })], `quiz/${"a".repeat(21)}: id is invalid or repeated`);
  rejects([candidate({ samples: [sample, { ...sample }] })], "quiz/max: id is invalid or repeated");
  assert.equal(validateCatalog([candidate(), candidate({ id: "other" })]), undefined);
});

test("rule 8: the content passes contentSchema(kind), naming the first issue", () => {
  rejects(withSample((s) => (s.content = { question: "光".repeat(25) })), "quiz/max: content: question: 24 characters");
  rejects(withSample((s) => (s.content = { question: "光", extra: 1 })), 'quiz/max: content: Unrecognized key: "extra"');
});

test("rule 9: the image is null or a plain image name", () => {
  rejects(withSample((s) => (s.image = "../x.png")), "quiz/max: image is invalid");
  rejects(withSample((s) => delete s.image), "quiz/max: image is invalid");
});

test("rule 10: the timing durations, sentences, block texts and frames", () => {
  rejects(withTiming((t) => (t.durationInFrames = 59)), "quiz/max: timing.durationInFrames must be an integer ≥ 60");
  rejects(withSample((s) => (s.timing = null)), "quiz/max: timing.durationInFrames must be an integer ≥ 60");
  rejects(withTiming((t) => (t.narrationEndFrame = 61)), "quiz/max: timing.narrationEndFrame is out of range");
  rejects(withTiming((t) => (t.narrationEndFrame = -1)), "quiz/max: timing.narrationEndFrame is out of range");
  const shape = "quiz/max: timing.sentences must hold 0–4 sentences of 1–4 blocks";
  rejects(withTiming((t) => (t.sentences = Array.from({ length: 5 }, () => ({ blocks: [{ text: "光", startFrame: 0, endFrame: 1 }] })))), shape);
  rejects(withTiming((t) => (t.sentences = [{ blocks: [] }])), shape);
  rejects(withTiming((t) => t.sentences[0].blocks.push(...Array.from({ length: 3 }, () => ({ text: "光", startFrame: 29, endFrame: 30 })))), shape);
  rejects(withTiming((t) => (t.sentences[0].blocks[1].text = "光".repeat(17))), "quiz/max: timing block 1.2 text must be 1–16 characters");
  rejects(withTiming((t) => (t.sentences[0].blocks[0].text = "")), "quiz/max: timing block 1.1 text must be 1–16 characters");
  const order = "quiz/max: timing block 1.2 frames are out of order or range";
  rejects(withTiming((t) => (t.sentences[0].blocks[1].startFrame = 11)), order);
  rejects(withTiming((t) => (t.sentences[0].blocks[1].endFrame = 31)), order);
  rejects(withTiming((t) => (t.sentences[0].blocks[1].endFrame = 14)), order);
  rejects(withTiming((t) => (t.sentences[0].blocks[0].startFrame = -1)), "quiz/max: timing block 1.1 frames are out of order or range");
  assert.equal(validateCatalog(withTiming((t) => (t.sentences = []))), undefined);
  assert.equal(validateCatalog(withTiming((t) => (t.sentences[0].blocks[1].startFrame = 12))), undefined);
});

// --- the report catalog (task 4.2) ----------------------------------------------

function rejectsIn(preset, list, message) {
  assert.throws(() => validateCatalog(list, preset), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, `kit gallery: ${message}`);
    return true;
  });
}

const REPORT_SAMPLES = [
  ["cover", "cover", ["max", "min"]],
  ["kpi-grid", "kpi-grid", ["max", "min"]],
  ["target-progress", "target-progress", ["max", "min", "over", "zero", "negative"]],
  ["share", "share", ["max", "min", "over-whole", "whole-zero", "whole-negative"]],
  ["trend", "trend", ["bar-max", "line-max", "line-6", "min", "bar-near", "negative"]],
  ["ranking", "ranking", ["max", "min", "near", "negative"]],
  ["table", "table", ["max", "min", "two", "one"]],
  ["key-number", "key-number", ["max", "image", "min", "long"]],
  ["chart", "chart", ["bar-max", "line-max", "min", "near"]],
  ["comparison", "comparison", ["max", "image", "min"]],
  ["concept-card", "concept-card", ["max", "image", "min"]],
  ["process-steps", "process-steps", ["max", "image", "min"]],
  ["timeline", "timeline", ["max", "image", "min"]],
  ["image-callouts", "image-callouts", ["max", "image", "min"]],
  ["summary", "summary", ["max", "image", "min"]],
  ["end-card", "end-card", ["max", "image", "min"]],
];

test("the report catalog passes validateCatalog under the report props schema: cover, kpi-grid, target-progress, share, trend, ranking, table, key-number, chart, comparison, concept-card, process-steps, timeline, image-callouts, summary and end-card with their samples", () => {
  const report = catalogModule.catalogs?.report;
  assert.ok(Array.isArray(report), "catalog.ts exports no catalogs.report");
  assert.deepEqual(
    report.map(({ id, kind, samples }) => [id, kind, samples.map((s) => s.id)]),
    REPORT_SAMPLES,
  );
  assert.equal(validateCatalog(report, "report"), undefined);
  for (const c of report) {
    // image-callouts requires an image, so all three of its samples carry it.
    for (const s of c.samples) assert.equal(s.image, s.id === "image" || c.id === "image-callouts" ? "sample.png" : null, `${c.id}/${s.id}`);
  }
  const long = report.find((c) => c.id === "key-number").samples.find((s) => s.id === "long");
  assert.deepEqual(Object.keys(long.content).sort(), ["display", "label"]);
  assert.equal(long.content.display, "-1234567.8万元");
  assert.equal(Array.from(long.content.display).length, 12);
});

test("the report props schema refuses a 13-code-point display and an explainer key-number; the explainer schema refuses a cover", () => {
  const keyNumber = (content) => [candidate({ id: "key-number", kind: "key-number", samples: [{ id: "long", content, image: null, timing: timing() }] })];
  assert.equal(validateCatalog(keyNumber({ display: "-1234567.8万元", label: "年度净利润" }), "report"), undefined);
  rejectsIn("report", keyNumber({ display: "-12345678.9万元", label: "年度净利润" }), "key-number/long: content: display: 12 characters");
  rejectsIn("report", keyNumber({ value: 12345, label: "人数" }), "key-number/long: content: display: Invalid input: expected string, received undefined");
  const cover = [candidate({ id: "cover", kind: "cover", samples: [{ id: "min", content: { title: "汇报", subject: "销售", period: "三季" }, image: null, timing: timing() }] })];
  assert.equal(validateCatalog(cover, "report"), undefined);
  rejectsIn("explainer", cover, "cover: kind is not a scene kind");
  rejects(cover, "cover: kind is not a scene kind");
});

// --- batch B's samples (task 4.3) ---------------------------------------------------

const points = (text) => Array.from(text).length;
const HAN = /^\p{Script=Han}+$/u;
const isHan = (text, n) => HAN.test(text) && points(text) === n;
const reportSample = (id, sample) => catalogModule.catalogs.report.find((c) => c.id === id).samples.find((s) => s.id === sample).content;
// A sample's percent as the data module shows it: resolveProgress over
// items whose number text is each side's value as written.
const progressOf = ({ actual, target }) =>
  resolveProgress("actual", "target", { actual: { text: String(actual.value) }, target: { text: String(target.value) } }).display;

test("batch B's samples hold the fixture's cases: kpi-grid max and min", () => {
  const max = reportSample("kpi-grid", "max");
  assert.equal(max.items.length, 4);
  for (const item of max.items) {
    assert.ok(isHan(item.label, 8), item.label);
    assert.equal(points(item.display), 12, item.display);
    assert.ok(isHan(item.compare.label, 12), item.compare.label);
    assert.equal(points(item.compare.display), 12, item.compare.display);
  }
  assert.equal(max.items.filter((item) => item.compare.display.startsWith("-")).length, 1);
  const min = reportSample("kpi-grid", "min");
  assert.equal(min.items.length, 2);
  for (const item of min.items) assert.deepEqual(Object.keys(item).sort(), ["display", "label"]);
});

test("batch B's samples hold the fixture's cases: target-progress max, min, over, zero and negative, each percent resolveProgress's", () => {
  const ids = ["max", "min", "over", "zero", "negative"];
  for (const id of ids) {
    const content = reportSample("target-progress", id);
    assert.equal(content.percent, progressOf(content), id);
  }
  const max = reportSample("target-progress", "max");
  assert.ok(isHan(max.label, 12), max.label);
  for (const side of [max.actual, max.target]) {
    assert.ok(isHan(side.label, 12), side.label);
    assert.equal(points(side.display), 12, side.display);
  }
  assert.equal(max.percent, "100.7%");
  const over = reportSample("target-progress", "over");
  assert.equal(over.percent, "106.4%");
  assert.ok(over.actual.value > over.target.value);
  const zero = reportSample("target-progress", "zero");
  assert.equal(zero.actual.value, 0);
  assert.equal(zero.percent, "0%");
  const negative = reportSample("target-progress", "negative");
  assert.ok(negative.actual.value < 0);
  assert.ok(negative.percent.startsWith("-") && negative.percent !== "0%", negative.percent);
});

test("batch B's samples hold the fixture's cases: share max, min, over-whole, whole-zero and whole-negative", () => {
  const max = reportSample("share", "max");
  assert.ok(isHan(max.title, 12), max.title);
  assert.equal(points(max.whole.display), 12, max.whole.display);
  assert.equal(max.parts.length, 5);
  for (const part of max.parts) {
    assert.ok(isHan(part.label, 12), part.label);
    assert.equal(points(part.display), 12, part.display);
  }
  assert.equal(reportSample("share", "min").parts.length, 2);
  const over = reportSample("share", "over-whole");
  assert.equal(over.parts.filter((part) => part.value > over.whole.value).length, 1);
  assert.equal(reportSample("share", "whole-zero").whole.value, 0);
  assert.equal(reportSample("share", "whole-negative").whole.value, -1);
});

test("batch B's samples: every text within a sample is distinct, so each marks once", () => {
  const strings = (value) => (typeof value === "string" ? [value] : typeof value === "object" ? Object.values(value).flatMap(strings) : []);
  for (const id of ["kpi-grid", "target-progress", "share"]) {
    for (const s of catalogModule.catalogs.report.find((c) => c.id === id).samples) {
      const texts = strings(s.content);
      assert.equal(new Set(texts).size, texts.length, `${id}/${s.id}: ${JSON.stringify(texts)}`);
    }
  }
});

test("the report props schema refuses a 13-code-point display in each batch-B kind and a 9-character kpi-grid label", () => {
  const one = (kind, content) => [candidate({ id: kind, kind, samples: [{ id: "max", content, image: null, timing: timing() }] })];
  const kpi = (item) => ({ items: [item, { label: "回款", display: "8万元" }] });
  const progress = (display) => ({
    label: "销售计划完成",
    percent: "106.4%",
    actual: { label: "实际销售额", display, value: 1064 },
    target: { label: "计划销售额", display: "1000万元", value: 1000 },
  });
  const share = (display) => ({ title: "回款构成", whole: { display: "100万元", value: 100 }, parts: [{ label: "华东回款", display, value: 70 }, { label: "华南回款", display: "30万元", value: 30 }] });
  assert.equal(validateCatalog(one("kpi-grid", kpi({ label: "全年累计销售金额", display: "-1234567.8万元" })), "report"), undefined);
  assert.equal(validateCatalog(one("target-progress", progress("-1234567.8万元")), "report"), undefined);
  assert.equal(validateCatalog(one("share", share("-1234567.8万元")), "report"), undefined);
  rejectsIn("report", one("kpi-grid", kpi({ label: "销售", display: "-12345678.9万元" })), "kpi-grid/max: content: items[0].display: 12 characters");
  rejectsIn("report", one("kpi-grid", kpi({ label: "全年累计销售金额总", display: "9万元" })), "kpi-grid/max: content: items[0].label: 8 characters");
  rejectsIn("report", one("target-progress", progress("-12345678.9万元")), "target-progress/max: content: actual.display: 12 characters");
  rejectsIn("report", one("share", share("-12345678.9万元")), "share/max: content: parts[0].display: 12 characters");
});

// --- batch C's samples (task 4.4) ---------------------------------------------------

// A point as the data module resolves it, from its display: the number
// text before the unit, and that text's number.
const NUMBER_TEXT = /^-?[0-9]+(\.[0-9]+)?/;
const resolvedAs = ({ display, value }) => Number(NUMBER_TEXT.exec(display)[0]) === value;
const descending = (shown) => shown.every((p, i) => i === 0 || p.value <= shown[i - 1].value);
const lastIsLargest = (shown) => shown.at(-1).value === Math.max(...shown.map((p) => p.value));
const BATCH_C = ["trend", "ranking", "chart"];

test("batch C's samples hold the fixture's cases: every point resolved from its display, a trend highlighting its last point, a ranking descending", () => {
  for (const id of BATCH_C) {
    for (const s of catalogModule.catalogs.report.find((c) => c.id === id).samples) {
      const at = `${id}/${s.id}`;
      const { type, points: shown } = s.content;
      assert.equal(s.image, null, at);
      assert.ok(shown.every(resolvedAs), at);
      if (id === "trend") assert.equal(s.content.highlight, shown.length - 1, at);
      else assert.equal(Object.hasOwn(s.content, "highlight"), false, at);
      if (id === "ranking") {
        assert.equal(type, "bar", at);
        assert.ok(descending(shown), at);
      }
    }
  }
  const sample = (id, sampleId) => reportSample(id, sampleId);
  const atLimit = (content, n, label, shown) => {
    assert.equal(content.points.length, n);
    for (const p of content.points) {
      assert.ok(isHan(p.label, label), p.label);
      assert.equal(points(p.display), shown, p.display);
    }
  };
  // trend
  for (const [id, type, n, label, shown] of [["bar-max", "bar", 8, 6, 12], ["line-max", "line", 8, 4, 4], ["line-6", "line", 6, 6, 6]]) {
    const content = sample("trend", id);
    assert.equal(content.type, type, id);
    atLimit(content, n, label, shown);
    assert.equal(lastIsLargest(content.points), false, `trend/${id}: the latest point is the largest`);
  }
  assert.ok(isHan(sample("trend", "bar-max").title, 12));
  assert.deepEqual([sample("trend", "min").type, sample("trend", "min").points.length], ["line", 2]);
  const near = sample("trend", "bar-near");
  assert.deepEqual([near.type, near.points.map((p) => p.value)], ["bar", [980, 1000, 990]]);
  const negative = sample("trend", "negative");
  assert.equal(negative.type, "bar");
  assert.ok(negative.points.some((p) => p.value > 0) && negative.points.at(-1).value < 0);
  // ranking
  atLimit(sample("ranking", "max"), 8, 6, 12);
  assert.ok(isHan(sample("ranking", "max").title, 12));
  assert.equal(sample("ranking", "min").points.length, 3);
  assert.deepEqual(sample("ranking", "near").points.map((p) => p.value), [1000, 990, 980]);
  const mixed = sample("ranking", "negative").points.map((p) => p.value);
  assert.ok(mixed.some((v) => v > 0) && mixed.some((v) => v < 0));
  // chart
  assert.equal(sample("chart", "bar-max").type, "bar");
  atLimit(sample("chart", "bar-max"), 8, 6, 12);
  assert.ok(isHan(sample("chart", "bar-max").title, 12));
  assert.equal(sample("chart", "line-max").type, "line");
  atLimit(sample("chart", "line-max"), 8, 4, 4);
  assert.equal(sample("chart", "min").points.length, 2);
  assert.deepEqual([sample("chart", "near").type, sample("chart", "near").points.map((p) => p.value)], ["bar", [1000, 990, 980]]);
});

test("batch C's samples: every text within a sample is distinct, so each marks once", () => {
  const strings = (value) => (typeof value === "string" ? [value] : typeof value === "object" ? Object.values(value).flatMap(strings) : []);
  for (const id of BATCH_C) {
    for (const s of catalogModule.catalogs.report.find((c) => c.id === id).samples) {
      const { type, ...drawn } = s.content;
      const texts = strings(drawn);
      assert.equal(new Set(texts).size, texts.length, `${id}/${s.id}: ${JSON.stringify(texts)}`);
    }
  }
});

test("the report props schema refuses a ranking out of descending order, a trend highlight that is not the last index and a line past the fit table", () => {
  const one = (kind, content) => [candidate({ id: kind, kind, samples: [{ id: "max", content, image: null, timing: timing() }] })];
  const p = (label, text) => ({ label, display: `${text}万元`, value: Number(text) });
  const eight = (label, text) => Array.from({ length: 8 }, (_, i) => p(i === 0 ? label : `${"甲乙丙丁戊己庚辛"[i]}地`, i === 0 ? text : `${20 + i}`));
  const trend = (type, shown, highlight = shown.length - 1) => ({ type, title: "走势", points: shown, highlight });
  assert.equal(validateCatalog(one("ranking", { type: "bar", title: "排名", points: [p("甲地", "30"), p("乙地", "30"), p("丙地", "10")] }), "report"), undefined);
  rejectsIn("report", one("ranking", { type: "bar", title: "排名", points: [p("甲地", "30"), p("乙地", "10"), p("丙地", "20")] }), "ranking/max: content: points[2]: descending order: at most the value before it");
  rejectsIn("report", one("ranking", { type: "line", title: "排名", points: [p("甲地", "30"), p("乙地", "20"), p("丙地", "10")] }), 'ranking/max: content: type: Invalid input: expected "bar"');
  assert.equal(validateCatalog(one("trend", trend("bar", [p("甲地", "30"), p("乙地", "20")])), "report"), undefined);
  rejectsIn("report", one("trend", trend("bar", [p("甲地", "30"), p("乙地", "20")], 0)), "trend/max: content: highlight: the last point's index, 1");
  assert.equal(validateCatalog(one("trend", trend("line", eight("一二三四", "11"))), "report"), undefined);
  rejectsIn("report", one("trend", trend("line", eight("一二三四五", "11"))), "trend/max: content: points[0]: label 一二三四五 is too long for a line of 8 points (limit 4 code points)");
  rejectsIn("report", one("chart", { type: "line", title: "对比", points: eight("甲地", "111") }), "chart/max: content: points[0]: 111万元 is too long for a line of 8 points (limit 4 code points)");
  rejectsIn("report", one("chart", { type: "bar", title: "对比", points: [p("一二三四五六七", "1"), p("乙地", "2")] }), "chart/max: content: points[0].label: 6 characters");
  rejectsIn("report", one("chart", { type: "bar", title: "对比", points: [p("甲地", "12345678901"), p("乙地", "2")] }), "chart/max: content: points[0].display: 12 characters");
});

// --- batch D's samples (task 4.5) ---------------------------------------------------

// Every string a table draws in its grid, an empty cell (null) included.
const gridOf = (c) => [c.labelHeader, ...c.columns, ...c.rows.flatMap((row) => [row.label, ...row.cells])];
const PERCENT_CELL = /^-?[0-9]+(\.[0-9]+)?%$/;

test("the table's samples hold the fixture's cases: max 3 × 5 at 7 code points with a % number, a text cell and one empty cell; two 2 × 5 at 10; one 1 × 5 at 12; min 1 × 1", () => {
  for (const [id, c, r, k] of [["max", 3, 5, 7], ["two", 2, 5, 10], ["one", 1, 5, 12], ["min", 1, 1, null]]) {
    const content = reportSample("table", id);
    assert.equal(content.columns.length, c, id);
    assert.equal(content.rows.length, r, id);
    for (const row of content.rows) assert.equal(row.cells.length, c, `${id} ${row.label}`);
    if (k === null) continue;
    assert.equal(points(content.title), 12, `${id} title`);
    for (const text of gridOf(content).filter((cell) => cell !== null)) assert.equal(points(text), k, `${id}: ${text}`);
  }
  const cells = reportSample("table", "max").rows.flatMap((row) => row.cells);
  assert.equal(cells.filter((cell) => cell === null).length, 1);
  assert.ok(cells.some((cell) => cell !== null && PERCENT_CELL.test(cell)), "max holds no % number");
  assert.ok(cells.some((cell) => cell !== null && HAN.test(cell)), "max holds no text cell");
});

test("the table's samples: every drawn string within a sample is distinct, so each marks once", () => {
  for (const s of catalogModule.catalogs.report.find((c) => c.id === "table").samples) {
    const texts = [s.content.title, ...gridOf(s.content).filter((cell) => cell !== null)];
    assert.equal(new Set(texts).size, texts.length, `table/${s.id}: ${JSON.stringify(texts)}`);
  }
});

test("the report props schema refuses a table cell past the fit table and a row whose cell count differs from the column count", () => {
  const one = (content) => [candidate({ id: "table", kind: "table", samples: [{ id: "max", content, image: null, timing: timing() }] })];
  const table = (rows) => ({ title: "明细", labelHeader: "地区", columns: ["销售额", "完成率", "备注"], rows });
  assert.equal(validateCatalog(one(table([{ label: "华南", cells: ["250", "87.5%", null] }, { label: "华东", cells: ["630", "93%", "重点区域稳增长"] }])), "report"), undefined);
  rejectsIn(
    "report",
    one(table([{ label: "华南", cells: ["250", "87.5%", null] }, { label: "华东", cells: ["630", "93%", "华东区重点客户回款"] }])),
    "table/max: content: rows[1]: 备注 cell 华东区重点客户回款 is too long for a table of 3 columns (limit 7 code points)",
  );
  rejectsIn(
    "report",
    one(table([{ label: "华南", cells: ["250", "87.5%", null] }, { label: "华东", cells: ["630", "93%"] }])),
    "table/max: content: rows[1].cells: 3 cells, one per column",
  );
});

// Issue #1012: each drawn table string refuses a control character.
for (const [field, edit] of [
  ["labelHeader", (c) => (c.labelHeader = "地\n区")],
  ["columns[1]", (c) => (c.columns[1] = "完成\n率")],
  ["rows[0].label", (c) => (c.rows[0].label = "华\n南")],
  ["rows[0].cells[1]", (c) => (c.rows[0].cells[1] = "87\n%")],
]) {
  test(`the report props schema refuses a table's ${field} holding a line break, with no control characters`, () => {
    const content = { title: "明细", labelHeader: "地区", columns: ["销售额", "完成率", "备注"], rows: [{ label: "华南", cells: ["250", "87.5%", null] }] };
    const one = () => [candidate({ id: "table", kind: "table", samples: [{ id: "max", content, image: null, timing: timing() }] })];
    assert.equal(validateCatalog(one(), "report"), undefined);
    edit(content);
    rejectsIn("report", one(), `table/max: content: ${field}: no control characters`);
  });
}

// --- batch E's samples (task 4.6) ---------------------------------------------------

// The explainer kinds the report reuses, with each string field's limit and
// each list's count limit, as the fixture states them (LIMITS.content).
const BATCH_E = {
  comparison: { strings: { title: 8, points: 12 }, lists: { "left.points": "1–4 points", "right.points": "1–4 points" } },
  "concept-card": { strings: { kicker: 8, title: 12, points: 16, conclusion: 20 }, lists: { points: "1–4 points" } },
  "process-steps": { strings: { label: 8, detail: 16 }, lists: { steps: "2–5 steps" } },
  timeline: { strings: { year: 8, label: 12, detail: 16 }, lists: { events: "2–6 events" } },
  "image-callouts": { strings: { label: 10 }, lists: { callouts: "1–3 callouts" } },
};
const BATCH_E_KINDS = Object.keys(BATCH_E);
const batchE = (kind) => {
  const c = catalogModule.catalogs.report.find((candidate) => candidate.id === kind);
  assert.ok(c, `the report catalog has no ${kind}`);
  return c;
};
// Every string of a sample's content as [path, key, text], the key the
// field's own name (a list's for a list item), depth-first.
const stringFields = (value, path = [], key = null) =>
  typeof value === "string"
    ? [[path, key, value]]
    : value !== null && typeof value === "object"
      ? Object.entries(value).flatMap(([k, v]) => stringFields(v, [...path, Array.isArray(value) ? Number(k) : k], Array.isArray(value) ? key : k))
      : [];
const at = (content, path) => path.reduce((node, key) => node[key], content);
const dotted = (path) => path.reduce((text, key) => (typeof key === "number" ? `${text}[${key}]` : text === "" ? key : `${text}.${key}`), "");
const listCount = (limit) => limit.split(/[–\s]/).slice(0, 2).map(Number);

test("the report props schema accepts batch E's samples; at max each string one code point over and each list one entry over is refused with the zod message, and min holds every list at its minimum", () => {
  for (const kind of BATCH_E_KINDS) {
    const { strings, lists } = BATCH_E[kind];
    const schema = reportPropsSchema(kind);
    for (const s of batchE(kind).samples) assert.equal(schema.safeParse(s.content).success, true, `${kind}/${s.id}`);
    const sample = (id) => batchE(kind).samples.find((s) => s.id === id).content;
    const max = sample("max");
    const fields = stringFields(max);
    assert.deepEqual([...new Set(fields.map(([, key]) => key))].sort(), Object.keys(strings).sort(), `${kind}: max's fields`);
    for (const [path, key, text] of fields) {
      const limit = strings[key];
      assert.equal(points(text), limit, `${kind}/max ${dotted(path)}: ${text}`);
      const over = structuredClone(max);
      at(over, path.slice(0, -1))[path.at(-1)] = `${text}一`;
      const { success, error } = schema.safeParse(over);
      assert.equal(success, false, `${kind}/max ${dotted(path)} + 1`);
      assert.deepEqual(error.issues.map(({ path: p, message }) => [p, message]), [[path, `${limit} characters`]], `${kind}/max ${dotted(path)} + 1`);
    }
    for (const [name, limit] of Object.entries(lists)) {
      const [least, most] = listCount(limit);
      const path = name.split(".");
      assert.equal(at(max, path).length, most, `${kind}/max ${name}`);
      assert.equal(at(sample("min"), path).length, least, `${kind}/min ${name}`);
      const over = structuredClone(max);
      at(over, path).push(structuredClone(at(over, path)[0]));
      const { success, error } = schema.safeParse(over);
      assert.equal(success, false, `${kind}/max ${name} + 1`);
      assert.deepEqual(error.issues.map(({ path: p, message }) => [p, message]), [[path, limit]], `${kind}/max ${name} + 1`);
    }
  }
});

test("the report catalog refuses a batch-E sample one code point over a limit, as kit gallery: <id>/<sample>: content: <path>: <message>", () => {
  const cases = [
    ["comparison", ["right", "points", 3], "right.points[3]: 12 characters"],
    ["concept-card", ["conclusion"], "conclusion: 20 characters"],
    ["process-steps", ["steps", 4, "label"], "steps[4].label: 8 characters"],
    ["timeline", ["events", 0, "year"], "events[0].year: 8 characters"],
    ["image-callouts", ["callouts", 2, "label"], "callouts[2].label: 10 characters"],
  ];
  for (const [kind, path, problem] of cases) {
    const c = structuredClone(batchE(kind));
    assert.equal(validateCatalog([c], "report"), undefined, kind);
    const max = c.samples.find((s) => s.id === "max").content;
    at(max, path.slice(0, -1))[path.at(-1)] += "一";
    rejectsIn("report", [c], `${kind}/max: content: ${problem}`);
  }
});

test("batch E's samples obey the placeholder rule: every string passes expandText with no data and no tables, unchanged", () => {
  for (const kind of BATCH_E_KINDS) {
    for (const s of batchE(kind).samples) {
      for (const [path, , text] of stringFields(s.content)) {
        assert.deepEqual(expandText(text, {}, {}), { ok: true, text }, `${kind}/${s.id} ${dotted(path)}`);
      }
    }
  }
});

test("batch E's samples: every drawn string within a sample is distinct, so each marks once", () => {
  for (const kind of BATCH_E_KINDS) {
    for (const s of batchE(kind).samples) {
      const texts = stringFields(s.content).map(([, , text]) => text);
      assert.ok(texts.length > 0, `${kind}/${s.id}`);
      assert.equal(new Set(texts).size, texts.length, `${kind}/${s.id}: ${JSON.stringify(texts)}`);
    }
  }
});

// --- contentSchema ------------------------------------------------------------

function sceneContentSchemas() {
  const schema = scriptJsonSchema();
  const body = schema.properties.chapters.items.properties.scenes.items.oneOf;
  const byKind = new Map(body.map((scene) => [scene.properties.kind.const, scene.properties.content]));
  byKind.set("hook", schema.properties.hook.properties.content);
  byKind.set("summary", schema.properties.summary.properties.content);
  byKind.set("end-card", schema.properties.endCard.properties.content);
  byKind.delete("custom");
  return byKind;
}

test("contentSchema(kind) is the scene schema's content for every kind", () => {
  const scenes = sceneContentSchemas();
  assert.deepEqual([...scenes.keys()].sort(), [...BODY_KINDS, "hook", "summary", "end-card"].sort());
  for (const [kind, expected] of scenes) {
    const actual = z.toJSONSchema(contentSchema(kind));
    delete actual.$schema;
    assert.deepEqual(actual, expected, kind);
  }
  assert.equal(contentSchema("question").safeParse({ question: "光" }).success, true);
  assert.equal(contentSchema("question").safeParse({ question: "光", x: 1 }).success, false);
});

test("contentSchema refuses a kind without content", () => {
  assert.throws(() => contentSchema("custom"), { name: "RangeError", message: 'no content schema for kind "custom"' });
});

// --- bundle-side imports ------------------------------------------------------

// The specifiers of every static import, re-export and dynamic import.
function specifiers(path) {
  const source = readFileSync(join(TEMPLATE, path), "utf8");
  const found = [];
  for (const match of source.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']/gm)) found.push(match[1]);
  for (const match of source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) found.push(match[1]);
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)) found.push(match[1]);
  return found;
}

test("the gallery's bundle-side modules import no node: built-in", () => {
  const modules = [
    "src/kit/render/KitFrame.tsx",
    "src/kit/gallery/catalog.ts",
    "src/kit/gallery/catalog-rules.ts",
    "src/kit/gallery/components.tsx",
    "src/kit/gallery/ThemeSample.tsx",
    "src/kit/gallery/entry.tsx",
  ];
  for (const path of modules) {
    const found = specifiers(path);
    assert.ok(found.length > 0, path);
    assert.deepEqual(found.filter((s) => s.startsWith("node:")), [], path);
  }
  // Node imports the catalog through type stripping, so it reaches no TSX.
  for (const path of ["src/kit/gallery/catalog.ts", "src/kit/gallery/catalog-rules.ts"]) {
    for (const specifier of specifiers(path)) assert.match(specifier, /^\.{1,2}\/.*\.(mjs|ts)$/, `${path}: ${specifier}`);
  }
});

// --- the CLI before any bundle ------------------------------------------------

const runGallery = (args, cwd = TEMPLATE) => spawnSync(process.execPath, [GALLERY, ...args], { cwd, encoding: "utf8" });

test("any argument list but --out <dir> exits 2 with the usage line", () => {
  for (const args of [[], ["--out"], ["--out", ""], ["--out", "a", "b"], ["--dir", "a"], ["--out=a"], ["a", "--out"]]) {
    const result = runGallery(args);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.equal(result.stderr, USAGE, JSON.stringify(args));
    assert.equal(result.stdout, "", JSON.stringify(args));
  }
});

test("--preset: a missing --out, a repeated option, an option=value and an extra argument exit 2 with the usage line", () => {
  const cases = [
    ["--preset", "report"],
    ["--preset", "explainer"],
    ["--out", "a", "--out", "b"],
    ["--preset", "report", "--out", "a", "--preset", "report"],
    ["--preset=report", "--out", "a"],
    ["--out", "a", "--preset=report"],
    ["--out=a", "--preset", "report"],
    ["--out", "a", "--preset", "report", "x"],
    ["x", "--out", "a", "--preset", "report"],
    ["--out", "a", "--preset"],
    ["--out", "a", "--preset", ""],
  ];
  for (const args of cases) {
    const result = runGallery(args);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.equal(result.stderr, USAGE, JSON.stringify(args));
    assert.equal(result.stdout, "", JSON.stringify(args));
  }
});

test("an unknown preset exits 2 naming it, in either option order, and creates nothing", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "gallery-preset-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const out = join(parent, "gallery");
  for (const [args, name] of [
    [["--out", out, "--preset", "other"], "other"],
    [["--preset", "other", "--out", out], "other"],
    [["--out", out, "--preset", "constructor"], "constructor"],
    [["--out", out, "--preset", "Report"], "Report"],
  ]) {
    const result = runGallery(args);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.equal(result.stderr, `kit gallery: unknown preset ${name}\n`, JSON.stringify(args));
    assert.equal(result.stdout, "", JSON.stringify(args));
  }
  assert.deepEqual(readdirSync(parent), []);
});

// A copy of the template whose catalog.ts gives the report no candidates.
function emptyReportProject(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "gallery-report-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  for (const part of ["bin", "src"]) cpSync(join(TEMPLATE, part), join(project, part), { recursive: true });
  copyFileSync(join(TEMPLATE, "package.json"), join(project, "package.json"));
  symlinkSync(realpathSync(join(TEMPLATE, "node_modules")), join(project, "node_modules"));
  writeFileSync(
    join(project, "src", "kit", "gallery", "catalog.ts"),
    ["export {validateCatalog} from './catalog-rules.ts';", "export const candidates = [];", "export const catalogs = {explainer: candidates, report: []};", ""].join("\n"),
  );
  const parent = join(base, "runs");
  mkdirSync(parent);
  return { project, parent };
}

test("--preset report exits 1 when the report has no candidates, and creates neither --out nor a sibling", (t) => {
  const { project, parent } = emptyReportProject(t);
  const out = join(parent, "gallery");
  for (const args of [["--out", out, "--preset", "report"], ["--preset", "report", "--out", out]]) {
    const result = spawnSync(process.execPath, ["bin/gallery.mjs", ...args], { cwd: project, encoding: "utf8" });
    assert.equal(result.status, 1, JSON.stringify(args));
    assert.deepEqual(result.stderr.split("\n").filter((line) => line.startsWith("kit gallery: ")), ["kit gallery: preset report has no candidates"]);
    assert.equal(result.stdout, "");
    assert.deepEqual(readdirSync(parent), []);
  }
});

test("--preset explainer is the default, accepted before or after --out", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "gallery-explainer-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const out = join(parent, "gallery");
  mkdirSync(out);
  for (const args of [["--out", out, "--preset", "explainer"], ["--preset", "explainer", "--out", out]]) {
    const result = runGallery(args);
    assert.equal(result.status, 1, JSON.stringify(args));
    assert.equal(result.stderr, `kit gallery: ${out}: already exists\n`, JSON.stringify(args));
  }
  assert.deepEqual(readdirSync(parent), ["gallery"]);
});

test("an existing --out is refused with exit 1, untouched, and no sibling appears", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "gallery-out-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const out = join(parent, "gallery");
  mkdirSync(out);
  writeFileSync(join(out, "keep.txt"), "keep");
  const result = runGallery(["--out", out]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, `kit gallery: ${out}: already exists\n`);
  assert.deepEqual(readdirSync(parent), ["gallery"]);
  assert.deepEqual(readdirSync(out), ["keep.txt"]);
  assert.equal(readFileSync(join(out, "keep.txt"), "utf8"), "keep");
  const file = join(parent, "file");
  writeFileSync(file, "x");
  const onFile = runGallery(["--out", file]);
  assert.equal(onFile.status, 1);
  assert.equal(onFile.stderr, `kit gallery: ${file}: already exists\n`);
});

test("a relative --out resolves from the working directory", (t) => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "gallery-rel-")));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  mkdirSync(join(parent, "taken"));
  const result = runGallery(["--out", "taken"], parent);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, `kit gallery: ${join(parent, "taken")}: already exists\n`);
});

test("an invalid catalog exits 1 with its rule's message before any bundle, leaving nothing", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "gallery-invalid-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  for (const part of ["bin", "src"]) cpSync(join(TEMPLATE, part), join(project, part), { recursive: true });
  copyFileSync(join(TEMPLATE, "package.json"), join(project, "package.json"));
  symlinkSync(realpathSync(join(TEMPLATE, "node_modules")), join(project, "node_modules"));
  const sample = { id: "max", content: { question: "光" }, image: null, timing: timing() };
  const twin = { id: "dup", kind: "question", source: "written for the test", minFrames: 60, entranceFrames: 10, samples: [sample] };
  writeFileSync(
    join(project, "src", "kit", "gallery", "catalog.ts"),
    [
      "export {validateCatalog} from './catalog-rules.ts';",
      `export const candidates = ${JSON.stringify([twin, twin])};`,
      "",
    ].join("\n"),
  );
  const parent = join(base, "runs");
  mkdirSync(parent);
  const result = spawnSync(process.execPath, ["bin/gallery.mjs", "--out", join(parent, "gallery")], { cwd: project, encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  // Node's MODULE_TYPELESS_PACKAGE_JSON warning precedes the CLI's own line.
  const own = result.stderr.split("\n").filter((line) => line.startsWith("kit gallery: "));
  assert.deepEqual(own, ["kit gallery: dup: id is invalid, reserved or repeated"]);
  assert.equal(result.stdout, "");
  assert.deepEqual(readdirSync(parent), []);
});

// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
// Source: Vincentwei1021/anything2explainer 4f738189d866a8a1d1abd008456303617279a2c2 reference/narration-storyboard.md PolyForm-Noncommercial-1.0.0
//
// Version 1 of the explainer kit's script.json: a hook, 3–5 chapters of body
// scenes, a summary and an end card, with narration in caption blocks. Only
// the narration shape is borrowed from the source above, no code.
// validateScript is the one entry point for checking a script: it adds the
// rules that JSON Schema cannot express, the one-custom rule and the number
// rule (drawableNumber, a .refine that z.toJSONSchema leaves out), and maps
// every problem to the chapter, scene, field and limit. Each check's message
// is its limit, so the limit text sits beside the number it describes.
// String lengths use zod's .min()/.max(), which count code points and
// survive into the JSON Schema as minLength/maxLength.
// A script whose root holds `preset` is a report (issue #963): validateScript
// selects its object by that key before zod runs, so the explainer's
// messages stay as they are. A report validates only against an approved
// kind set, in three stages: shape, data (report-data.mjs) and references
// and text, where every report string is measured after its placeholders
// expand, and then the series and table fits, where every series point and
// every table string is measured as it is drawn. A valid report also gives
// its playback copy, every report string expanded, which is all that voice,
// timeline, scenes and the composition read (issue #964). Given the user's
// request text (request.txt), the data stage also requires every quote to
// occur in it (issue #1022); without it, as in the renderer, it does not.

import { z } from "zod";
import { ECHO_LIMIT, echoLine, escapeLine } from "./escape-line.mjs";
import {
  DATA_LIMIT,
  FIGURE_LIMIT,
  ITEM_ID,
  OF_LIMIT,
  OPS,
  UNIT,
  VALUE_TEXT,
  expandText,
  partsOverWhole,
  resolveData,
  resolveProgress,
  resolveSeries,
  resolveTable,
  tableMapProblem,
} from "./report-data.mjs";

export { escapeLine };

export const VIDEO = { width: 1920, height: 1080, fps: 30 };

export const LIMITS = {
  title: 24,
  chapters: { min: 3, max: 5 },
  chapterName: 6,
  scenes: { min: 1, max: 4 },
  sentences: { min: 1, max: 4 },
  endCardSentences: { min: 0, max: 4 },
  blocks: { min: 1, max: 4 },
  block: 16,
  customScenes: 1,
  musicId: 40,
  voice: { id: 64, instructions: 200 },
  bytes: 1024 * 1024,
  echo: ECHO_LIMIT,
  content: {
    hook: { title: 16, subtitle: 24 },
    question: { question: 24 },
    "concept-card": { kicker: 8, title: 12, points: { min: 1, max: 4 }, point: 16, conclusion: 20 },
    "process-steps": { steps: { min: 2, max: 5 }, label: 8, detail: 16 },
    "cause-effect": { cause: 16, effect: 16, link: 8 },
    comparison: { title: 8, points: { min: 1, max: 4 }, point: 12 },
    timeline: { events: { min: 2, max: 6 }, year: 8, label: 12, detail: 16 },
    "key-number": { unit: 4, label: 12 },
    chart: { title: 12, unit: 4, points: { min: 2, max: 8 }, label: 6 },
    "image-callouts": { callouts: { min: 1, max: 3 }, label: 10 },
    "definition-quote": { term: 10, text: 40, source: 16 },
    summary: { points: { min: 1, max: 4 }, point: 16 },
    "end-card": { title: 16, subtitle: 24 },
  },
};

export const BODY_KINDS = [
  "question",
  "concept-card",
  "process-steps",
  "cause-effect",
  "comparison",
  "timeline",
  "key-number",
  "chart",
  "image-callouts",
  "definition-quote",
];

// The report kinds: the slot kinds (cover in the hook, summary, end-card)
// and the body kinds, in candidate order. REPORT_KINDS is the production
// set, the approved ones; a gate test binds it to gallery/approvals.json,
// which the renderer bundle cannot read.
export const REPORT_SLOT_KINDS = ["cover", "summary", "end-card"];
export const REPORT_CANDIDATES = [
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
];
export const REPORT_KINDS = [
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
];
const REPORT_BODY_KINDS = REPORT_CANDIDATES.filter((kind) => !REPORT_SLOT_KINDS.includes(kind));

// The kinds whose every string is text; the report reuses them, with the
// explainer's limit objects.
const TEXT_KINDS = ["comparison", "concept-card", "process-steps", "timeline", "image-callouts", "summary", "end-card"];

LIMITS.report = {
  chapters: { min: 2, max: 5 },
  data: { min: 1, max: DATA_LIMIT },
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
    ...Object.fromEntries(TEXT_KINDS.map((kind) => [kind, LIMITS.content[kind]])),
  },
};

export const IMAGE_NAME = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(png|jpg|jpeg|webp)$/;

const CUSTOM = "custom";
const CHAPTER_KINDS = [...BODY_KINDS, CUSTOM];
export const MUSIC_ID = new RegExp(`^[a-z0-9][a-z0-9-]{0,${LIMITS.musicId - 1}}$`);
const VOICE_ID = /^[A-Za-z0-9._-]*$/;
const COMPONENT = /^[A-Z][A-Za-z0-9]{0,39}$/;
const NON_EMPTY = "non-empty";
const SLOTS = { hook: "hook", summary: "summary", endCard: "end-card" };

// No control character in any text: the class src/kit/text.ts's units()
// refuses.
const NO_CONTROL = /^\P{Cc}*$/u;
const NO_CONTROL_LIMIT = "no control characters";

const chars = (max) => z.string().min(1, NON_EMPTY).max(max, `${max} characters`).regex(NO_CONTROL, NO_CONTROL_LIMIT);
const list = (item, { min, max }, noun) => {
  const limit = `${min}–${max} ${noun}`;
  return z.array(item).min(min, limit).max(max, limit);
};
const ratio = z.number().min(0, "0–1").max(1, "0–1");

// A key-number value or chart point fits the 8 code points its line holds
// (-9999.9万), and so does every count-up step towards it. Below 10000,
// formatCount draws String(value), and a step cut toward zero to the value's
// decimals is never longer. From 10000 the text is X.X万 or X.X亿, at most 8
// up to -9999.9亿, so below 1e12; with at most 2 decimals, the steps below
// 10000 draw at most sign, 4 digits, point and 2 decimals. Conservative:
// ±1e12, and a positive value from 10000 with 3 decimals, would fit but are
// refused; the limit text states the bounds, so the model rounds.
const NUMBER_POINTS = 8;
export function drawableNumber(value) {
  const size = Math.abs(value);
  // String(value) is ASCII, so its length counts code points.
  if (size < 1e4) return String(value).length <= NUMBER_POINTS;
  return size < 1e12 && Number(value.toFixed(2)) === value;
}
const NUMBER_LIMIT =
  `drawn in at most ${NUMBER_POINTS} characters: below 10000 in size, at most ${NUMBER_POINTS} characters as written, ` +
  "sign and point included; from 10000, below 1e12 with at most 2 decimals; round the number";
const optional = (max, text = chars) => text(max).optional();

const C = LIMITS.content;
const sentence = list(chars(LIMITS.block), LIMITS.blocks, "blocks");
const narration = list(sentence, LIMITS.sentences, "sentences");
const image = z.string().regex(IMAGE_NAME, "plain image name (.png, .jpg, .jpeg or .webp)");

// The fields of TEXT_KINDS for a text builder: chars for the explainer,
// reportText for the report, so each shape has one definition.
function textContent(text) {
  const points = (limits) => list(text(limits.point), limits.points, "points");
  const side = z.strictObject({ title: text(C.comparison.title), points: points(C.comparison) });
  return {
    "concept-card": {
      kicker: optional(C["concept-card"].kicker, text),
      title: text(C["concept-card"].title),
      points: points(C["concept-card"]),
      conclusion: optional(C["concept-card"].conclusion, text),
    },
    "process-steps": {
      steps: list(
        z.strictObject({ label: text(C["process-steps"].label), detail: optional(C["process-steps"].detail, text) }),
        C["process-steps"].steps,
        "steps",
      ),
    },
    comparison: { left: side, right: side },
    timeline: {
      events: list(
        z.strictObject({
          year: text(C.timeline.year),
          label: text(C.timeline.label),
          detail: optional(C.timeline.detail, text),
        }),
        C.timeline.events,
        "events",
      ),
    },
    "image-callouts": {
      callouts: list(
        z.strictObject({ x: ratio, y: ratio, label: text(C["image-callouts"].label) }),
        C["image-callouts"].callouts,
        "callouts",
      ),
    },
    summary: { points: points(C.summary) },
    "end-card": { title: text(C["end-card"].title), subtitle: optional(C["end-card"].subtitle, text) },
  };
}

const CONTENT = {
  hook: { title: chars(C.hook.title), subtitle: optional(C.hook.subtitle) },
  question: { question: chars(C.question.question) },
  "cause-effect": {
    cause: chars(C["cause-effect"].cause),
    effect: chars(C["cause-effect"].effect),
    link: optional(C["cause-effect"].link),
  },
  "key-number": { value: z.number().refine(drawableNumber, NUMBER_LIMIT), unit: optional(C["key-number"].unit), label: chars(C["key-number"].label) },
  chart: {
    type: z.enum(["bar", "line"]),
    title: chars(C.chart.title),
    unit: optional(C.chart.unit),
    points: list(
      z.strictObject({ label: chars(C.chart.label), value: z.number().refine(drawableNumber, NUMBER_LIMIT) }),
      C.chart.points,
      "points",
    ),
  },
  "definition-quote": {
    term: chars(C["definition-quote"].term),
    text: chars(C["definition-quote"].text),
    source: optional(C["definition-quote"].source),
  },
  ...textContent(chars),
};

// The content object of a scene kind, as the script's scene schema holds it.
export function contentSchema(kind) {
  if (!Object.hasOwn(CONTENT, kind)) throw new RangeError(`no content schema for kind ${JSON.stringify(kind)}`);
  return z.strictObject(CONTENT[kind]);
}

// A cover (task 4.2), a kpi-grid, a target-progress and a share (task 4.3),
// a trend and a ranking (task 4.4) and a table (task 4.5) have no image
// layout, so their scenes hold no image. The report chart has none either,
// but the explainer chart does, so reportScene drops its image alone.
const NO_IMAGE_KINDS = ["cover", "kpi-grid", "target-progress", "share", "trend", "ranking", "table"];
function scene(kind, sceneNarration = narration, content = contentSchema(kind)) {
  const shape = { kind: z.literal(kind), narration: sceneNarration, image: kind === "image-callouts" ? image : image.optional(), content };
  if (NO_IMAGE_KINDS.includes(kind)) delete shape.image;
  return z.strictObject(shape);
}

const customScene = z.strictObject({
  kind: z.literal(CUSTOM),
  narration,
  image: image.optional(),
  component: z
    .string()
    .regex(COMPONENT, "PascalCase name of up to 40 characters")
    .describe("Names src/custom/<component>.tsx."),
});

const chapter = (scenes) =>
  z.strictObject({
    name: chars(LIMITS.chapterName),
    scenes: list(z.discriminatedUnion("kind", scenes), LIMITS.scenes, "scenes"),
  });

const music = z
  .string()
  .regex(MUSIC_ID, `none or a track id: a-z or 0-9 first, then a-z, 0-9 or -, at most ${LIMITS.musicId} characters`)
  .describe('"none", or the id of a track in the music library.');
const voice = z
  .strictObject({
    id: z
      .string()
      .max(LIMITS.voice.id, `${LIMITS.voice.id} characters`)
      .regex(VOICE_ID, "letters, digits, . _ or -")
      .optional()
      .describe("generate_speech voice; empty or absent means the server's default voice."),
    instructions: z
      .string()
      .max(LIMITS.voice.instructions, `${LIMITS.voice.instructions} characters`)
      .regex(NO_CONTROL, NO_CONTROL_LIMIT)
      .optional()
      .describe("generate_speech instructions, the same for every block."),
  })
  .optional();

export const scriptSchema = z
  .strictObject({
    version: z.literal(1),
    title: chars(LIMITS.title),
    music,
    hook: scene("hook"),
    chapters: list(chapter([...BODY_KINDS.map((kind) => scene(kind)), customScene]), LIMITS.chapters, "chapters"),
    summary: scene("summary"),
    endCard: scene("end-card", list(sentence, LIMITS.endCardSentences, "sentences").optional()),
    voice,
  })
  .describe(
    "Explainer video script, version 1: a hook, 3–5 chapters, a summary and an end card. " +
      "A script holds at most one `custom` scene; JSON Schema cannot express this rule, and validateScript enforces it. " +
      "Every `key-number` value and chart point must draw in 8 characters (below 10000 in size, at most 8 characters as written; " +
      "from 10000 in size, below 1e12 with at most 2 decimals); JSON Schema cannot express this rule either, and validateScript enforces it.",
  );

export function scriptJsonSchema() {
  return z.toJSONSchema(scriptSchema);
}

// --- the report -------------------------------------------------------------

// The limit of each report string's schema, read by the stage-3 walk.
const TEXT_LIMITS = new WeakMap();
const REPORT_TEXT = /^[^\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}]*$/u;

// A report string: no raw .max, because stage 3 measures the text after
// every placeholder expands.
function reportText(max) {
  const schema = z
    .string()
    .min(1, NON_EMPTY)
    .regex(REPORT_TEXT, "no control, format or default-ignorable characters")
    .describe(`At most ${max} characters after every {<id>} expands; a figure only as a placeholder.`);
  TEXT_LIMITS.set(schema, max);
  return schema;
}

// Stage 3's check of each field that reads data, by its own schema
// instance: check(value, key, parent, context) gives [{path, problem}], with
// paths relative to the object holding the field. The walk does not descend
// into such a field, so it never meets the series' plain union.
const READS = new WeakMap();
function reads(schema, check) {
  READS.set(schema, check);
  return schema;
}
const failed = (result, prefix = []) => (result.ok ? [] : [{ path: [...prefix, ...result.path], problem: result.problem }]);
const unknownItem = (items, value) => (Object.hasOwn(items, value) ? undefined : `names unknown item ${escapeLine(value)}`);
const named = (key, problem) => (problem === undefined ? [] : [{ path: [key], problem }]);

const R = LIMITS.report;
const RC = R.content;
const id = z.string().regex(ITEM_ID, "a-z first, then a-z, 0-9 or _, at most 32 characters");
const figure = reads(id.clone(), (value, key, _, { items }) => named(key, unknownItem(items, value)));
const ref = z.string().min(1, NON_EMPTY);
const COMPARE_OPS = ["growth", "pp-diff"];
const compare = reads(id.clone(), (value, key, _, { items }) =>
  named(
    key,
    unknownItem(items, value) ??
      (COMPARE_OPS.includes(items[value].source.op) ? undefined : `names ${escapeLine(value)}, which is not a growth or pp-diff item`),
  ),
);
const unitText = (unit) => (unit === "" ? "no unit" : escapeLine(unit));

// A series' points in more than one unit (task 5.1): each unit once, in
// the order first seen, named by its first point, an item id or a row label.
function seriesUnits(points) {
  const first = new Map();
  for (const point of points) if (!first.has(point.unit)) first.set(point.unit, point.source.item ?? point.label);
  if (first.size === 1) return undefined;
  return `mixes units: ${[...first].map(([unit, name]) => `${escapeLine(name)} (${unitText(unit)})`).join(", ")}`;
}

// A list of item ids, or a strict {table, column, rows?}; resolveSeries
// reads it, and its points share one unit.
function series(limits) {
  const options = [list(id, limits, "points"), z.strictObject({ table: ref, column: ref, rows: list(ref, limits, "points").optional() })];
  return reads(z.union(options), (value, key, _, { items, tables }) => {
    const resolved = resolveSeries(value, items, tables, limits);
    return resolved.ok ? named(key, seriesUnits(resolved.points)) : failed(resolved, [key]);
  });
}

// Share parts resolve as a series, then each is in the whole's unit, then
// their sum is at most the whole (task 5.1).
const shareParts = reads(list(id, RC.share.parts, "parts"), (parts, key, { whole }, { items, tables }) => {
  const resolved = resolveSeries(parts, items, tables, RC.share.parts);
  if (!resolved.ok || !Object.hasOwn(items, whole)) return failed(resolved, [key]);
  const { unit } = items[whole];
  const units = resolved.points.flatMap((point, i) =>
    point.unit === unit ? [] : [{ path: [key, i], problem: `names ${escapeLine(parts[i])} in ${unitText(point.unit)}, not the whole's unit ${unitText(unit)}` }],
  );
  return units.length > 0 ? units : named(key, partsOverWhole(resolved.points, items[whole]));
});
const dataItem = z.strictObject({
  id,
  label: reportText(R.label),
  unit: z.string().regex(UNIT, "no number, control, format or default-ignorable character, and no leading space, point or sign"),
  value: z.string().regex(VALUE_TEXT, "a decimal string: an optional -, digits, and an optional . and digits").optional(),
  quote: chars(R.quote).optional(),
  from: z.strictObject({ table: ref, row: ref, column: ref }).optional(),
  derive: z.strictObject({ op: z.enum(OPS), of: z.array(id).max(OF_LIMIT, `at most ${OF_LIMIT} items`) }).optional(),
});

const REPORT_CONTENT = {
  cover: {
    title: reportText(RC.cover.title),
    subject: reportText(RC.cover.subject),
    period: reportText(RC.cover.period),
  },
  "kpi-grid": {
    items: list(
      z.strictObject({ figure, label: reportText(RC["kpi-grid"].label), compare: compare.optional() }),
      RC["kpi-grid"].items,
      "items",
    ),
  },
  "target-progress": {
    actual: reads(id.clone(), (_, __, { actual, target }, { items }) => failed(resolveProgress(actual, target, items))),
    target: id,
    label: reportText(RC["target-progress"].label),
  },
  share: { whole: figure, parts: shareParts, title: reportText(RC.share.title) },
  trend: { type: CONTENT.chart.type, series: series(RC.trend.points), title: reportText(RC.trend.title) },
  ranking: { series: series(RC.ranking.points), title: reportText(RC.ranking.title) },
  table: {
    table: reads(ref.clone(), (_, __, content, { tables }) => failed(resolveTable(content, tables))),
    columns: list(ref, RC.table.columns, "columns"),
    rows: list(ref, RC.table.rows, "rows"),
    title: reportText(RC.table.title),
  },
  "key-number": { figure, label: reportText(RC["key-number"].label) },
  chart: { type: CONTENT.chart.type, title: reportText(RC.chart.title), points: series(RC.chart.points) },
  ...textContent(reportText),
};

// --- the series fit (task 4.4) ------------------------------------------------

// Every point a trend, ranking or report chart shows stays on one line of
// Chart.tsx. A label is at most SERIES_LABEL code points, Chart's LABEL box;
// a bar's display is within the figure limit, its REPORT_VALUE box. A line
// of n points gives each point a column 1728 / n px wide (TEXT_BOX's
// width), whose label and value are caption text in a box of fit(column,
// caption) = floor(column / 36) − HANG em, so LINE_FIT[n] is min(6, that)
// for the label and min(12, that) for the display. A test derives the table
// from TEXT_BOX, the theme's caption size and HANG; this module, which the
// bundle imports, cannot import them.
const SERIES_LABEL = 6;
export const LINE_FIT = {
  2: { label: 6, display: 12 },
  3: { label: 6, display: 12 },
  4: { label: 6, display: 10 },
  5: { label: 6, display: 7 },
  6: { label: 6, display: 6 },
  7: { label: 4, display: 4 },
  8: { label: 4, display: 4 },
};
// The series field of each series kind, and the chart type a ranking draws.
const SERIES_FIELD = { trend: "series", ranking: "series", chart: "points" };
const typeOf = (kind, content) => (kind === "ranking" ? "bar" : content.type);
const codePoints = (text) => Array.from(text).length;

// A drawn string's control-character refusal (issue #1012), shown as
// `shown`; an imported table string reaches a scene unchecked.
const controlProblem = (text, shown) =>
  NO_CONTROL.test(text) ? undefined : { problem: `${shown} holds a control character`, limit: NO_CONTROL_LIMIT };

// The points of a `type` series that do not fit, as {index, problem, limit}:
// one per point, its label first (a control character, then its length),
// then (a line's) its display.
function unfitPoints(type, points) {
  const n = points.length;
  const line = type === "line";
  const labelLimit = line ? LINE_FIT[n].label : SERIES_LABEL;
  return points.flatMap(({ label, display }, index) => {
    const control = controlProblem(label, `label ${escapeLine(label)}`);
    if (control) return [{ index, ...control }];
    if (codePoints(label) > labelLimit) {
      const dense = labelLimit === SERIES_LABEL ? "" : ` for a line of ${n} points`;
      return [{ index, problem: `label ${escapeLine(label)} is too long${dense}`, limit: `${labelLimit} code points` }];
    }
    if (line && codePoints(display) > LINE_FIT[n].display) {
      return [{ index, problem: `${escapeLine(display)} is too long for a line of ${n} points`, limit: `${LINE_FIT[n].display} code points` }];
    }
    return [];
  });
}

// --- the table fit (task 4.5) -------------------------------------------------

// Every string a table scene draws in its grid stays on one line of
// Table.tsx. A table of c columns draws c + 1 equal columns, 1728 / (c + 1)
// px wide (TEXT_BOX's width), the row labels' first; each string is body
// text in a box of fit(column, body) = floor(column / 48) − HANG em, so
// TABLE_FIT[c] is min(12, that): 12, 10 and 7 code points. A test derives
// the table from TEXT_BOX, the theme's body size and HANG; this module,
// which the bundle imports, cannot import them.
export const TABLE_FIT = { 1: 12, 2: 10, 3: 7 };

// A cell as a table scene draws it: a number cell its stored text followed
// by its unit (93 and % give 93%), as resolveTable measures it, a text cell
// its text, and an empty cell null.
const cellDisplay = (cell) => (cell === null ? null : cell.value !== null && VALUE_TEXT.test(cell.text) ? `${cell.text}${cell.unit}` : cell.text);

// A table scene's grid, through resolveTable: the table's label header, the
// content's columns, and per content row its label and each cell's display,
// in content order. Gives resolveTable's refusal when it fails.
export function tableGrid(content, tables) {
  const resolved = resolveTable(content, tables);
  if (!resolved.ok) return resolved;
  const rows = content.rows.map((label, r) => ({ label, cells: resolved.cells[r].map(cellDisplay) }));
  return { ok: true, labelHeader: tables[content.table].label_header, columns: [...content.columns], rows };
}

// The strings of a grid that do not fit, as {path, problem, limit}: the
// label header (at headerKey), each column header in order, then one per
// row, its label first, else its first cell with a problem. A string's
// problem is a control character, else its length over the limit.
function unfitGrid({ labelHeader, columns, rows }, headerKey) {
  const k = TABLE_FIT[columns.length];
  const tail = ` is too long for a table of ${columns.length === 1 ? "1 column" : `${columns.length} columns`}`;
  const problemOf = (text, shown) =>
    controlProblem(text, shown) ?? (codePoints(text) > k ? { problem: `${shown}${tail}`, limit: `${k} code points` } : undefined);
  const errors = [];
  const add = (path, found) => found && errors.push({ path, ...found });
  add([headerKey], problemOf(labelHeader, `label header ${escapeLine(labelHeader)}`));
  columns.forEach((header, j) => add(["columns", j], problemOf(header, escapeLine(header))));
  rows.forEach(({ label, cells }, i) => {
    let found = problemOf(label, escapeLine(label));
    for (let j = 0; !found && j < cells.length; j++) {
      if (cells[j] !== null) found = problemOf(cells[j], `${escapeLine(columns[j])} cell ${escapeLine(cells[j])}`);
    }
    add(["rows", i], found);
  });
  return errors;
}

// The fit errors of a valid report's series and table scenes, over its
// playback copy and expanded items, so a label is measured as it is drawn.
// A drawn string holding a control character, which an imported table
// keeps, is refused before its length is measured. A point is named by its index in the series' resolved order; a table
// string by its content field: the label header at content.table.
function fitErrors(root, playback, items, tables) {
  return playback.chapters.flatMap((chapterValue, c) =>
    chapterValue.scenes.flatMap(({ kind, content }, s) => {
      const at = (path) => locate(root, ["chapters", c, "scenes", s, "content", ...path]);
      if (kind === "table") return unfitGrid(tableGrid(content, tables), "table").map(({ path, problem, limit }) => error(at(path), problem, limit));
      if (!Object.hasOwn(SERIES_FIELD, kind)) return [];
      const key = SERIES_FIELD[kind];
      const { points } = resolveSeries(content[key], items, tables, RC[kind].points);
      return unfitPoints(typeOf(kind, content), points).map(({ index, problem, limit }) =>
        error(locate(root, ["chapters", c, "scenes", s, "content", key, index]), problem, limit),
      );
    }),
  );
}

// The props a report scene component receives (task 4.2), which the report
// gallery's samples hold: a cover's three lines, a key-number's display (the
// data module's number text with its unit, up to the figure limit every
// figure-bearing scene fits) and label, and the explainer's summary and end
// card. Batch B's (task 4.3): a kpi-grid's rows, each the content's label
// with its figure's display and an optional compare item's own label and
// display; a target-progress's label and resolveProgress's percent with
// each side's item label, display and value; a share's title, its whole's
// display and value, and each part's item label, display and value. Every
// display and percent is up to the figure limit, every item label up to
// the report's label limit, and every value a finite number (z.number()
// refuses Infinity and NaN). Batch C's (task 4.4), Chart's props: a
// type, a title and the resolved points, each {label, display, value}
// within the series fit; a trend's highlight is its last point, and a
// ranking's points are bars in descending order. Batch D's (task 4.5), a
// table's title, label header, columns and rows, each row its label and one
// cell per column, a cell its display or null for an empty one, every grid
// string within the table fit. Batch E's (task 4.6), the explainer's
// comparison, concept-card, process-steps, timeline and image-callouts
// content, as a report scene's expanded content holds them. Lengths count
// code points.
const display = () => chars(FIGURE_LIMIT);
// A table grid string: any length the table fit allows, no control character.
const drawn = () => z.string().regex(NO_CONTROL, NO_CONTROL_LIMIT);
const itemLabel = () => chars(R.label);
const progressSide = z.strictObject({ label: itemLabel(), display: display(), value: z.number() });
const seriesPoints = (limits) =>
  list(z.strictObject({ label: chars(SERIES_LABEL), display: display(), value: z.number() }), limits, "points");
const REPORT_PROPS = {
  cover: { title: chars(RC.cover.title), subject: chars(RC.cover.subject), period: chars(RC.cover.period) },
  "kpi-grid": {
    items: list(
      z.strictObject({
        label: chars(RC["kpi-grid"].label),
        display: display(),
        compare: z.strictObject({ label: itemLabel(), display: display() }).optional(),
      }),
      RC["kpi-grid"].items,
      "items",
    ),
  },
  "target-progress": { label: chars(RC["target-progress"].label), percent: display(), actual: progressSide, target: progressSide },
  share: {
    title: chars(RC.share.title),
    whole: z.strictObject({ display: display(), value: z.number() }),
    parts: list(z.strictObject({ label: itemLabel(), display: display(), value: z.number() }), RC.share.parts, "parts"),
  },
  trend: {
    type: CONTENT.chart.type,
    title: chars(RC.trend.title),
    points: seriesPoints(RC.trend.points),
    highlight: z.number().int(),
  },
  ranking: { type: z.literal("bar"), title: chars(RC.ranking.title), points: seriesPoints(RC.ranking.points) },
  table: {
    title: chars(RC.table.title),
    labelHeader: drawn(),
    columns: list(drawn(), RC.table.columns, "columns"),
    rows: list(z.strictObject({ label: drawn(), cells: z.array(drawn().nullable()) }), RC.table.rows, "rows"),
  },
  "key-number": { display: chars(FIGURE_LIMIT), label: chars(RC["key-number"].label) },
  chart: { type: CONTENT.chart.type, title: chars(RC.chart.title), points: seriesPoints(RC.chart.points) },
  comparison: CONTENT.comparison,
  "concept-card": CONTENT["concept-card"],
  "process-steps": CONTENT["process-steps"],
  timeline: CONTENT.timeline,
  "image-callouts": CONTENT["image-callouts"],
  summary: CONTENT.summary,
  "end-card": CONTENT["end-card"],
};

export const REPORT_PROPS_KINDS = Object.keys(REPORT_PROPS);

// The rules across a series kind's props fields: the series fit at each
// point, a trend's highlight on its last point, and a ranking's descending
// order. Zod runs them after a field issue that does not stop parsing, so
// they read only well-formed points.
const isPoint = (point) => isObject(point) && typeof point.label === "string" && typeof point.display === "string" && typeof point.value === "number";
function seriesRules(kind) {
  return ({ type, points, highlight }, ctx) => {
    if (!Array.isArray(points) || !Object.hasOwn(LINE_FIT, points.length) || !points.every(isPoint)) return;
    const issue = (path, message) => ctx.addIssue({ code: "custom", path, message });
    for (const { index, problem, limit } of unfitPoints(typeOf(kind, { type }), points)) issue(["points", index], `${problem} (limit ${limit})`);
    if (kind === "trend" && highlight !== points.length - 1) issue(["highlight"], `the last point's index, ${points.length - 1}`);
    if (kind === "ranking") {
      points.forEach((point, i) => {
        if (i > 0 && point.value > points[i - 1].value) issue(["points", i], "descending order: at most the value before it");
      });
    }
  };
}

// The rules across a table's props fields: one cell per column in every
// row, then the table fit. Like seriesRules, they read only a well-formed
// grid.
const isRow = (row) => isObject(row) && typeof row.label === "string" && Array.isArray(row.cells) && row.cells.every((cell) => cell === null || typeof cell === "string");
function tableRules({ labelHeader, columns, rows }, ctx) {
  if (typeof labelHeader !== "string" || !Array.isArray(columns) || !Object.hasOwn(TABLE_FIT, columns.length)) return;
  if (!columns.every((header) => typeof header === "string") || !Array.isArray(rows) || !rows.every(isRow)) return;
  const issue = (path, message) => ctx.addIssue({ code: "custom", path, message });
  const uneven = rows.flatMap(({ cells }, i) => (cells.length === columns.length ? [] : [i]));
  for (const i of uneven) issue(["rows", i, "cells"], `${columns.length} cells, one per column`);
  if (uneven.length > 0) return;
  for (const { path, problem, limit } of unfitGrid({ labelHeader, columns, rows }, "labelHeader")) issue(path, `${problem} (limit ${limit})`);
}

// The props object of a report scene kind, as the report gallery checks it.
export function reportPropsSchema(kind) {
  if (!Object.hasOwn(REPORT_PROPS, kind)) throw new RangeError(`no report props schema for kind ${JSON.stringify(kind)}`);
  const schema = z.strictObject(REPORT_PROPS[kind]);
  if (kind === "table") return schema.superRefine(tableRules);
  return Object.hasOwn(SERIES_FIELD, kind) ? schema.superRefine(seriesRules(kind)) : schema;
}

const reportSentence = list(reportText(LIMITS.block), LIMITS.blocks, "blocks");
function reportScene(kind, sceneNarration = list(reportSentence, LIMITS.sentences, "sentences")) {
  const schema = scene(kind, sceneNarration, z.strictObject(REPORT_CONTENT[kind]));
  return kind === "chart" ? schema.omit({ image: true }) : schema;
}

function buildReport(kinds) {
  const body = kinds.filter((kind) => REPORT_BODY_KINDS.includes(kind));
  if (body.length === 0 || !REPORT_SLOT_KINDS.every((kind) => kinds.includes(kind))) return null;
  return z
    .strictObject({
      version: z.literal(1),
      preset: z.literal("report"),
      title: chars(LIMITS.title),
      music,
      data: list(dataItem, R.data, "items"),
      hook: reportScene("cover"),
      chapters: list(chapter(body.map((kind) => reportScene(kind))), R.chapters, "chapters"),
      summary: reportScene("summary"),
      endCard: reportScene("end-card", list(reportSentence, LIMITS.endCardSentences, "sentences").optional()),
      voice,
    })
    .describe(
      "Report video script, version 1: data items, a cover hook, 2–5 chapters, a summary and an end card. " +
        "JSON Schema cannot express these rules, and validateScript enforces them: each data item has exactly one source " +
        "(value with quote, from or derive) and resolves; every figure field and series names data; a figure in a report string " +
        "is written only as a {<id>} placeholder, and each length is measured after the placeholders expand; a report holds no custom scene.",
    );
}

// A kind set in candidate order; throws on an unknown or a repeated kind.
function kindSet(kinds) {
  kinds.forEach((kind, i) => {
    if (!REPORT_CANDIDATES.includes(kind)) throw new RangeError(`unknown report kind ${JSON.stringify(kind)}`);
    if (kinds.indexOf(kind) !== i) throw new RangeError(`report kind ${JSON.stringify(kind)} is listed twice`);
  });
  return REPORT_CANDIDATES.filter((kind) => kinds.includes(kind));
}

const REPORT_SCHEMAS = new Map();

// The report's strict object for a usable kind set (cover, summary,
// end-card and a body kind), or null; memoized per set.
export function reportSchema(kinds) {
  const set = kindSet(kinds);
  const key = set.join(" ");
  if (!REPORT_SCHEMAS.has(key)) REPORT_SCHEMAS.set(key, buildReport(set));
  return REPORT_SCHEMAS.get(key);
}

export function reportJsonSchema(kinds = REPORT_KINDS) {
  const schema = reportSchema(kinds);
  return schema === null ? null : z.toJSONSchema(schema);
}

// --- locating problems ------------------------------------------------------

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function valueAt(root, path) {
  let value = root;
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = value[key];
  }
  return value;
}

function isMissing(root, path) {
  if (path.length === 0) return false;
  const parent = valueAt(root, path.slice(0, -1));
  return parent === null || typeof parent !== "object" || !Object.hasOwn(parent, path.at(-1));
}

export function fieldPath(path) {
  return path.map((key, i) => (typeof key === "number" ? `[${key}]` : i === 0 ? key : `.${key}`)).join("");
}

function chapterLabel(root, index) {
  const name = valueAt(root, ["chapters", index, "name"]);
  return typeof name === "string" ? `${index + 1} ${echoLine(name, LIMITS.echo)}` : `${index + 1}`;
}

const REPORT_SCENE_KINDS = [...REPORT_BODY_KINDS, CUSTOM];

function sceneWhere(root, chapterIndex, sceneIndex) {
  const kind = valueAt(root, ["chapters", chapterIndex, "scenes", sceneIndex, "kind"]);
  const known = root.preset === "report" ? REPORT_SCENE_KINDS : CHAPTER_KINDS;
  const shown = known.includes(kind) ? kind : "unknown kind";
  return `chapter ${chapterLabel(root, chapterIndex)}, scene ${sceneIndex + 1} (${shown})`;
}

// Names the scene at a 1-based playback index (hook 1, the chapter scenes,
// the summary, the end card) as the messages above do; index is the s<n> of
// the scene's voice stems. Takes a script returned by validateScript.
export function playbackWhere(script, index) {
  const chapterScenes = script.chapters.flatMap((chapterValue, c) => chapterValue.scenes.map((_, s) => sceneWhere(script, c, s)));
  const names = [SLOTS.hook, ...chapterScenes, SLOTS.summary, SLOTS.endCard];
  if (!Number.isInteger(index) || index < 1 || index > names.length) throw new RangeError(`no scene at playback index ${index}`);
  return names[index - 1];
}

// Splits a path into where it lies (chapter, scene, <where>) and the field
// relative to that place.
function locate(root, path) {
  const [top, index, key, sceneIndex, ...inner] = path;
  if (top === "chapters" && typeof index === "number") {
    const chapterName = chapterLabel(root, index);
    if (key === "scenes" && typeof sceneIndex === "number") {
      return {
        chapter: chapterName,
        scene: sceneIndex + 1,
        where: sceneWhere(root, index, sceneIndex),
        field: inner.length ? fieldPath(inner) : "scene",
      };
    }
    const rest = path.slice(2);
    return { chapter: chapterName, scene: null, where: `chapter ${chapterName}`, field: rest.length ? fieldPath(rest) : "chapter" };
  }
  if (Object.hasOwn(SLOTS, top) && path.length > 1) {
    return { chapter: null, scene: SLOTS[top], where: SLOTS[top], field: fieldPath(path.slice(1)) };
  }
  return { chapter: null, scene: null, where: "script", field: fieldPath(path) };
}

const TOO_BIG = { string: "is too long", array: "has too many entries", number: "is too large" };
const TOO_SMALL = { string: "is empty", array: "has too few entries", number: "is too small" };

const SERIES_TYPE = "a list of item ids or {table, column, rows}";

// Returns [problem, limit] for one zod issue at a path that is not an
// unknown key.
function describe(issue, missing) {
  switch (issue.code) {
    case "invalid_type":
      return missing ? ["is missing", "required"] : ["has the wrong type", issue.expected];
    case "invalid_value":
      return missing ? ["is missing", "required"] : ["has an invalid value", issue.values.map(String).join(" | ")];
    case "invalid_union":
      return [missing ? "is missing" : "is not an allowed kind", issue.options.map(String).join(" | ")];
    case "too_big":
      return [TOO_BIG[issue.origin] ?? "is too large", issue.message];
    case "too_small":
      return [TOO_SMALL[issue.origin] ?? "is too small", issue.message];
    case "invalid_format":
      return ["does not match", issue.message];
    default:
      return ["is invalid", issue.message];
  }
}

// A null limit, for a data or text problem that states its own rule, adds
// no (limit …) suffix.
function error({ chapter, scene, where, field }, problem, limit) {
  return { chapter, scene, field, limit, message: `${where}: ${field} ${problem}${limit === null ? "" : ` (limit ${limit})`}` };
}

function issueErrors(root, issue) {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => error(locate(root, [...issue.path, echoLine(key, LIMITS.echo)]), "is not allowed", "unknown key"));
  }
  const missing = isMissing(root, issue.path);
  // A plain union (a series): zod reports a missing one with both branches
  // failing; otherwise the branch of the raw value's type holds the issues.
  if (issue.code === "invalid_union" && issue.options === undefined) {
    if (missing) return [error(locate(root, issue.path), "is missing", "required")];
    const value = valueAt(root, issue.path);
    const branch = Array.isArray(value) ? 0 : isObject(value) ? 1 : -1;
    if (branch === -1) return [error(locate(root, issue.path), "has the wrong type", SERIES_TYPE)];
    return issue.errors[branch].flatMap((inner) => issueErrors(root, { ...inner, path: [...issue.path, ...inner.path] }));
  }
  const [problem, limit] = describe(issue, missing);
  return [error(locate(root, issue.path), problem, limit)];
}

// The [chapter, scene] index of every custom chapter scene, in playback
// order, over the raw value; tolerates any malformed chapter or scene.
function customScenes(root) {
  if (!Array.isArray(root.chapters)) return [];
  const customs = [];
  root.chapters.forEach((chapterValue, c) => {
    if (!isObject(chapterValue) || !Array.isArray(chapterValue.scenes)) return;
    chapterValue.scenes.forEach((sceneValue, s) => {
      if (isObject(sceneValue) && sceneValue.kind === CUSTOM) customs.push([c, s]);
    });
  });
  return customs;
}

// The one-custom rule, over the raw value so it reports alongside other
// errors.
function customErrors(root) {
  const customs = customScenes(root);
  if (customs.length <= LIMITS.customScenes) return [];
  const [first] = customs;
  const firstWhere = `chapter ${chapterLabel(root, first[0])}, scene ${first[1] + 1}`;
  return customs.slice(LIMITS.customScenes).map(([c, s]) =>
    error(
      locate(root, ["chapters", c, "scenes", s, "kind"]),
      `is an extra custom scene after ${firstWhere}`,
      `${LIMITS.customScenes} custom scene`,
    ),
  );
}

const SOURCE_LIMIT = "exactly one of value with quote, from, derive";

// Each data item's source count, over the raw value so it reports alongside
// zod's issues: `value` and `quote` are one source, and need each other.
function sourceErrors(root) {
  if (!Array.isArray(root.data)) return [];
  return root.data.flatMap((item, i) => {
    if (!isObject(item)) return [];
    const has = (key) => Object.hasOwn(item, key);
    const at = (path, problem, limit) => [error(locate(root, ["data", i, ...path]), problem, limit)];
    const count = [has("value") || has("quote"), has("from"), has("derive")].filter(Boolean).length;
    if (count === 0) return at([], "has no source", SOURCE_LIMIT);
    if (count > 1) return at([], "has more than one source", SOURCE_LIMIT);
    if (has("value") && !has("quote")) return at(["quote"], "is missing", "required with value");
    if (has("quote") && !has("value")) return at(["value"], "is missing", "required with quote");
    return [];
  });
}

// Walks a report along its schema, in the schema's order: the data labels,
// the hook, the chapter scenes, the summary and the end card, each scene's
// narration before its content. visit(schema, value, path, parent) runs at
// each report string (a TEXT_LIMITS schema) and each field that reads data
// (a READS schema), which the walk does not descend into; `parent` is the
// object or array holding the value. Returns the visits' results, in order.
function walkReport(schema, value, visit, path = [], parent = undefined) {
  if (value === undefined) return [];
  if (TEXT_LIMITS.has(schema) || READS.has(schema)) return visit(schema, value, path, parent);
  const { def } = schema;
  const walk = (inner, innerValue, key) =>
    key === undefined ? walkReport(inner, innerValue, visit, path, parent) : walkReport(inner, innerValue, visit, [...path, key], value);
  if (def.type === "optional") return walk(def.innerType, value);
  if (def.type === "array") return value.flatMap((entry, i) => walk(def.element, entry, i));
  if (def.type === "object") return Object.entries(def.shape).flatMap(([key, field]) => walk(field, value[key], key));
  if (def.type === "union") return walk(def.options.find((option) => option.shape.kind.value === value.kind), value);
  return [];
}

// Stage 3 of a report: every report string expanded within its limit, and
// every field that reads data checked.
function textErrors(schema, script, context) {
  return walkReport(schema, script, (field, value, path, parent) => {
    const at = (problem, where = path) => error(locate(context.root, where), problem, null);
    if (READS.has(field)) {
      return READS.get(field)(value, path.at(-1), parent, context).map((found) => at(found.problem, [...path.slice(0, -1), ...found.path]));
    }
    const expanded = expandText(value, context.items, context.tables, TEXT_LIMITS.get(field));
    return expanded.ok ? [] : [at(expanded.problem)];
  });
}

// A report scene's content strings as written, in the order the kind's
// content schema declares its keys, depth first: every report string, and
// no field that reads data or a table. The figures file (task 5.3) reads
// their placeholders.
export function contentTexts(kind, content) {
  return walkReport(z.strictObject(REPORT_CONTENT[kind]), content, (field, value) => (TEXT_LIMITS.has(field) ? [value] : []));
}

// After stage 3 passed: a copy of the script with every report string
// replaced by its expansion, and the items with each label from it, in a
// null-prototype map as resolveData gives them.
function expandedCopy(schema, script, { items, tables }) {
  const playback = structuredClone(script);
  const expansions = walkReport(schema, script, (field, value, path) =>
    TEXT_LIMITS.has(field) ? [{ path, text: expandText(value, items, tables, TEXT_LIMITS.get(field)).text }] : [],
  );
  for (const { path, text } of expansions) valueAt(playback, path.slice(0, -1))[path.at(-1)] = text;
  const labels = new Map(playback.data.map((item) => [item.id, item.label]));
  const expanded = Object.create(null);
  for (const [id, item] of Object.entries(items)) expanded[id] = { ...item, label: labels.get(id) };
  return { playback, items: expanded };
}

const fileError = (problem, limit) =>
  error({ chapter: null, scene: null, where: "script", field: "script.json" }, problem, limit);

const tooLarge = () => ({ ok: false, errors: [fileError("is too large to validate", "size")] });

const NOT_APPROVED = "approved report:cover, report:summary, report:end-card and one report body kind";

// Stage 1: zod's issues, but those at a path `skip` drops, then `extra`'s
// errors over the raw value. Returns {errors, script}, or null when zod
// overflows the stack (above about 105,000 nested issues).
function shapeStage(root, schema, extra, skip = () => false) {
  try {
    const parsed = schema.safeParse(root);
    const issues = parsed.success ? [] : parsed.error.issues.filter((issue) => !skip(issue.path));
    return { errors: [...issues.flatMap((issue) => issueErrors(root, issue)), ...extra(root)], script: parsed.data };
  } catch (thrown) {
    if (thrown instanceof RangeError) return null;
    throw thrown;
  }
}

// request.txt's limit: the longest evaluation request is 871 code points.
const REQUEST_LIMIT = 20000;
const REQUEST_AT = { chapter: null, scene: null, where: "script", field: "request.txt" };

// The request text's root errors before the data stage: undefined is not
// judged; null is no file, missing only when a data item has a quote.
function requestErrors(request, data) {
  if (request === undefined) return [];
  if (request === null) return data.some((item) => Object.hasOwn(item, "quote")) ? [error(REQUEST_AT, "is missing", null)] : [];
  if (request.trim() === "") return [error(REQUEST_AT, "is empty", null)];
  if (codePoints(request) > REQUEST_LIMIT) return [error(REQUEST_AT, `is longer than ${REQUEST_LIMIT} code points`, `${REQUEST_LIMIT} code points`)];
  return [];
}

function normalized(script) {
  script.endCard.narration ??= [];
  script.voice = { id: script.voice?.id ?? "", instructions: script.voice?.instructions ?? "" };
  return script;
}

// The three report stages, then the series and table fits over the
// playback copy (tasks 4.4 and 4.5); each runs only when every earlier one
// passed. A custom scene gives only its no-custom error. request is
// validateScript's options.request.
function reportResult(root, schema, tables, request) {
  const customs = customScenes(root);
  const inCustom = ([top, c, key, s]) => top === "chapters" && key === "scenes" && customs.some((at) => at[0] === c && at[1] === s);
  const noCustom = customs.map(([c, s]) => error(locate(root, ["chapters", c, "scenes", s, "kind"]), "is not allowed in a report", "no custom scene"));
  const shape = shapeStage(root, schema, () => [...sourceErrors(root), ...noCustom], inCustom);
  if (shape === null) return tooLarge();
  if (shape.errors.length) return { ok: false, errors: shape.errors };
  const requestProblems = requestErrors(request, shape.script.data);
  if (requestProblems.length) return { ok: false, errors: requestProblems };
  const data = resolveData(shape.script.data, tables, request ?? undefined);
  if (!data.ok) {
    const errors = data.errors.map(({ index, message }) => ({
      chapter: null,
      scene: null,
      field: fieldPath(["data", index]),
      limit: null,
      message: `script: ${message}`,
    }));
    return { ok: false, errors };
  }
  const errors = textErrors(schema, shape.script, { root, items: data.items, tables });
  if (errors.length) return { ok: false, errors };
  const script = normalized(shape.script);
  const { playback, items } = expandedCopy(schema, script, { items: data.items, tables });
  const unfit = fitErrors(root, playback, items, tables);
  if (unfit.length) return { ok: false, errors: unfit };
  return { ok: true, script, items, playback };
}

// Checks the text of a script.json against the explainer object, or, when
// its root holds `preset`, the report object of the kind set
// options.reportKinds with the table map tables. options.request is the
// text of a report's request.txt, null when there is none, or undefined
// (absent) to skip the check that every quote occurs in it. Returns {ok:
// true, script} (a report also items, resolveData's with expanded labels,
// and playback) with the end card's narration always an array and voice
// always {id, instructions}, or {ok: false, errors}. A malformed table map,
// options, kind set or request is a TypeError. TextEncoder, not Buffer,
// because the renderer imports this module inside the Remotion bundle.
export function validateScript(text, tables = {}, options = {}) {
  if (typeof text !== "string") throw new TypeError("validateScript expects the text of script.json");
  if (!isObject(tables)) throw new TypeError("validateScript expects a table map");
  const problem = tableMapProblem(tables);
  if (problem !== undefined) throw new TypeError(`validateScript expects a table map: ${problem}`);
  if (!isObject(options)) throw new TypeError("validateScript expects an options object");
  const { reportKinds = REPORT_KINDS, request } = options;
  if (!Array.isArray(reportKinds)) throw new TypeError("validateScript expects reportKinds as an array");
  if (!(request === undefined || request === null || typeof request === "string")) throw new TypeError("validateScript expects request as a string or null");
  const report = reportSchema(reportKinds);
  if (new TextEncoder().encode(text).length > LIMITS.bytes) return tooLarge();
  if (text.trim() === "") return { ok: false, errors: [fileError("is empty", NON_EMPTY)] };
  let root;
  try {
    root = JSON.parse(text);
  } catch (parseError) {
    return { ok: false, errors: [fileError(`is not valid JSON (${escapeLine(parseError.message)})`, "JSON")] };
  }
  if (!isObject(root)) return { ok: false, errors: [fileError("is not a JSON object", "object")] };
  if (Object.hasOwn(root, "preset")) {
    const at = locate(root, ["preset"]);
    if (root.preset !== "report") return { ok: false, errors: [error(at, "has an invalid value", "report")] };
    if (report === null) return { ok: false, errors: [error(at, "report is not approved yet", NOT_APPROVED)] };
    return reportResult(root, report, tables, request);
  }
  const shape = shapeStage(root, scriptSchema, customErrors);
  if (shape === null) return tooLarge();
  if (shape.errors.length) return { ok: false, errors: shape.errors };
  return { ok: true, script: normalized(shape.script) };
}

// What every caller plays back: a report's playback copy, else the script.
export const playbackOf = (result) => result.playback ?? result.script;

// The Explainer composition's data props of a valid result: a report's
// playback copy, items and tables, an explainer's script.
export function playbackProps(result, tables) {
  return Object.hasOwn(result, "playback") ? { script: result.playback, items: result.items, tables } : { script: result.script };
}

// The sorted, de-duplicated names of the tables a validated script (raw or
// playback) names: data items' from, table scenes and table series.
export function referencedTables(script) {
  if (script.preset !== "report") return [];
  const names = new Set(script.data.flatMap((item) => (Object.hasOwn(item, "from") ? [item.from.table] : [])));
  for (const { kind, content } of script.chapters.flatMap((chapter) => chapter.scenes)) {
    const table = { table: content.table, trend: content.series?.table, ranking: content.series?.table, chart: content.points?.table }[kind];
    if (typeof table === "string") names.add(table);
  }
  return [...names].sort();
}

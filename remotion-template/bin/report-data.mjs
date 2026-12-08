// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The report data module: every report figure's number text comes from
// here and nowhere else. A `value` item shows its string as written, a
// `from` item its table cell's text, and a derived item the exact decimal
// result of its operation, rounded for display. All arithmetic is exact
// rational arithmetic on BigInt, from the operands' displayed number texts;
// no float takes part in any text, and `value` (Number(text)) is only for
// magnitude and sorting. expandText puts those figures into a report
// string by placeholder and refuses any figure written there by hand;
// resolveSeries, resolveTable and resolveProgress give a series' points, a
// table scene's cells and a target-progress percent; placeholderIds lists a
// string's placeholders. Every
// lookup is an own-property or Map lookup, so no id, table, row or column is
// inherited, and every echoed string is escaped onto one line. The renderer bundle imports this module, so it
// imports no node: built-in and no package.

import { ECHO_LIMIT, echoLine, escapeLine } from "./escape-line.mjs";

export const ITEM_ID = /^[a-z][a-z0-9_]{0,31}$/;
export const VALUE_TEXT = /^-?[0-9]+(\.[0-9]+)?$/;
export const OPS = ["sum", "diff", "product", "ratio", "growth", "pp-diff"];
export const FIGURE_LIMIT = 12;
export const UNIT = /^(?![\s.．+\p{Pd}−±])[^\p{N}\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}]*$/u;
// Items in data and entries in one `of`, so the walk's depth and every
// argument list stay bounded.
export const DATA_LIMIT = 200;
export const OF_LIMIT = 50;

const PERCENT = "%";
const POINTS = "个百分点";
// Pattern pieces shared by the quote rule and the placeholder rules: the
// contents of the whitespace, grouping (the quote rule adds `,` and `，`),
// magnitude and percent-sign classes, and exactly three ASCII digits with no
// fourth.
const SPACE = String.raw`\p{Zs}\t`;
const GROUPING = `${SPACE}'’`;
const MAGNITUDE = "十百千万亿兆";
const PERCENT_SIGN = "%％‰";
const THREE_DIGITS = "[0-9]{3}(?![0-9])";
// A `,` or `，` with an ASCII digit before it and exactly three after it.
const SEPARATOR = new RegExp(`(?<=[0-9])[,，](?=${THREE_DIGITS})`, "g");
// Format and default-ignorable characters (zero-width space, soft hyphen,
// word joiner, BOM, combining grapheme joiner, Hangul fillers …), deleted
// from a quote before anything else.
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

const unitName = (unit) => (unit === "" ? "no unit" : escapeLine(unit));
const isPercentLike = (unit) => unit === PERCENT || unit === POINTS;

// --- the quote rule ---------------------------------------------------------

// Sticky patterns, tried at one position. A digit is \p{Nd}, whitespace is
// \p{Zs} or a tab, and a grouping character is whitespace, `,`, `，`, `'`
// or `’`.
// Before the match: no digit, point or sign (a sign the user wrote is never
// dropped), and no run of grouping characters after a digit (the tail of a
// grouped number: `1 260`, `1, 260`, `1,26`, `1'260`). The quote source
// rule uses it too.
const CLEAR_BEFORE = new RegExp(`(?<![\\p{Nd}.．\\p{Pd}−⁻₋±负])(?<!\\p{Nd}[${GROUPING},，]+)`, "uy");
const SPACE_RUN = new RegExp(`[${SPACE}]*`, "uy");
// After a non-empty unit, no magnitude, even after whitespace (`3万 亿元`).
const CLEAR_AFTER_UNIT = new RegExp(`(?![${SPACE}]*[${MAGNITUDE}])`, "uy");
// With no unit, the value must not run on into a longer number or carry a
// magnitude or percent sign.
const CLEAR_AFTER_BARE = new RegExp(`(?!\\p{Nd}|[.．]\\p{Nd}|[${SPACE}]+\\p{Nd}|[${SPACE}]*[${MAGNITUDE}${PERCENT_SIGN}])`, "uy");

function holdsAt(pattern, text, at) {
  pattern.lastIndex = at;
  return pattern.test(text);
}

function spacesEnd(text, at) {
  SPACE_RUN.lastIndex = at;
  SPACE_RUN.test(text);
  return SPACE_RUN.lastIndex;
}

function quoteHolds(quote, value, unit) {
  if (!VALUE_TEXT.test(value)) return false;
  const cleaned = quote.replace(INVISIBLE, "");
  if (unit === PERCENT && value === "50" && cleaned.includes("一半")) return true;
  const text = cleaned.replace(SEPARATOR, "");
  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
    if (!holdsAt(CLEAR_BEFORE, text, at)) continue;
    const end = at + value.length;
    if (unit === "") {
      if (holdsAt(CLEAR_AFTER_BARE, text, end)) return true;
      continue;
    }
    const unitAt = spacesEnd(text, end);
    if (text.startsWith(unit, unitAt) && holdsAt(CLEAR_AFTER_UNIT, text, unitAt + unit.length)) return true;
  }
  return false;
}

// --- the quote source (issue #1022) ------------------------------------------

// A quote is found in the request text with both in the quote rule's form
// (invisible characters and thousands separators deleted) and then every
// whitespace character and line break deleted; digits are not folded. Its
// boundaries are judged on the request's intact form, the quote rule's form
// with whitespace and line breaks kept, as quoteHolds judges them inside a
// quote: a bullet, a list number or a line break never joins a number.
const BLANK = new RegExp(`[${SPACE}\\r\\n]`, "u");
const BLANKS = new RegExp(BLANK.source, "gu");
const quoteForm = (text) => text.replace(INVISIBLE, "").replace(SEPARATOR, "");
const searchForm = (text) => quoteForm(text).replace(BLANKS, "");
// Number-led: a digit, or a sign and a digit, first.
const NUMBER_LED = /^[-−±+]?\p{Nd}/u;
const DIGIT_LAST = /\p{Nd}$/u;
const MAGNITUDE_LAST = new RegExp(`[${MAGNITUDE}]$`, "u");

// The request text as {intact, text, at}: its intact form, its search form,
// and for each code unit of the search form its offset in the intact form.
function requestForm(request) {
  const intact = quoteForm(request);
  let text = "";
  const at = [];
  for (let i = 0; i < intact.length; i++) {
    if (BLANK.test(intact[i])) continue;
    text += intact[i];
    at.push(i);
  }
  return { intact, text, at };
}

// True when quote occurs in request, a requestForm, where the quote rule's
// boundaries hold on the intact form: CLEAR_BEFORE at the start of a
// number-led quote, CLEAR_AFTER_BARE after one that ends with a digit, and
// CLEAR_AFTER_UNIT after one that ends with a magnitude.
function occursIn(quote, request) {
  const text = searchForm(quote);
  const led = NUMBER_LED.test(text);
  const digit = DIGIT_LAST.test(text);
  const magnitude = MAGNITUDE_LAST.test(text);
  for (let found = request.text.indexOf(text); found !== -1; found = request.text.indexOf(text, found + 1)) {
    const start = request.at[found];
    const end = request.at[found + text.length - 1] + 1;
    if (led && !holdsAt(CLEAR_BEFORE, request.intact, start)) continue;
    if (digit && !holdsAt(CLEAR_AFTER_BARE, request.intact, end)) continue;
    if (magnitude && !holdsAt(CLEAR_AFTER_UNIT, request.intact, end)) continue;
    return true;
  }
  return false;
}

// --- exact decimals ---------------------------------------------------------

// A number text as an exact rational n / d, with its decimal count.
function rational(text) {
  const [whole, fraction = ""] = text.split(".");
  return { n: BigInt(whole + fraction), d: 10n ** BigInt(fraction.length), places: fraction.length };
}

const subtract = (a, b) => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const add = (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
// a × 100 ÷ b, for b not zero.
const percentOf = (a, b) => ({ n: a.n * 100n * b.d, d: a.d * b.n });

// Half away from zero to `places` decimals; a zero result has no sign.
function decimalText({ n, d }, places) {
  if (d < 0n) [n, d] = [-n, -d];
  const negative = n < 0n;
  const units = (2n * (negative ? -n : n) * 10n ** BigInt(places) + d) / (2n * d);
  let digits = units.toString();
  if (places > 0) {
    digits = digits.padStart(places + 1, "0");
    digits = `${digits.slice(0, -places)}.${digits.slice(-places)}`;
  }
  return negative && units !== 0n ? `-${digits}` : digits;
}

// The percent rounding: 1 decimal, a `.0` dropped. ratio, growth, pp-diff
// and resolveProgress share it, so their figures cannot drift.
function percentText(exact) {
  const text = decimalText(exact, 1);
  return text.endsWith(".0") ? text.slice(0, -2) : text;
}

// The figure limit's message tail for a display, or undefined within it.
function overFigureLimit(display) {
  const length = [...display].length;
  return length > FIGURE_LIMIT ? `${escapeLine(display)}, ${length} characters; the limit is ${FIGURE_LIMIT}, so ask the user for a larger unit` : undefined;
}

// --- operations -------------------------------------------------------------

function mixedUnits(op, operands) {
  if (new Set(operands.map((o) => o.unit)).size === 1) return undefined;
  const seen = new Map(operands.map((o) => [o.id, o]));
  return `${op} mixes units: ${[...seen.values()].map((o) => `${escapeLine(o.id)} (${unitName(o.unit)})`).join(", ")}`;
}

function additiveRule(op, operands) {
  const percent = operands.find((o) => isPercentLike(o.unit));
  if (percent) return `${op} cannot take ${percent.unit} items; use pp-diff`;
  return mixedUnits(op, operands);
}

function productRule(op, [item, percent]) {
  if (isPercentLike(item.unit)) return `product cannot take a % or 个百分点 item first; ${escapeLine(item.id)} is in ${unitName(item.unit)}`;
  if (percent.unit !== PERCENT) return `product takes a % item second; ${escapeLine(percent.id)} is in ${unitName(percent.unit)}`;
  return undefined;
}

function percentsRule(op, operands) {
  const other = operands.find((o) => o.unit !== PERCENT);
  return other ? `pp-diff takes two % items; ${escapeLine(other.id)} is in ${unitName(other.unit)}` : undefined;
}

const firstUnit = ([first]) => first.unit;

// Each operation's operand rule, result unit, divisor (by operand
// position) and exact result.
const OPERATIONS = new Map([
  ["sum", { rule: additiveRule, unit: firstUnit, compute: (q) => q.reduce(add) }],
  ["diff", { rule: additiveRule, unit: firstUnit, compute: ([a, b]) => subtract(a, b) }],
  ["product", { rule: productRule, unit: firstUnit, compute: ([a, p]) => ({ n: a.n * p.n, d: a.d * p.d * 100n }) }],
  ["ratio", { rule: mixedUnits, unit: () => PERCENT, divisor: 1, compute: ([part, whole]) => percentOf(part, whole) }],
  ["growth", { rule: mixedUnits, unit: () => PERCENT, divisor: 1, compute: ([now, base]) => percentOf(subtract(now, base), base) }],
  ["pp-diff", { rule: percentsRule, unit: () => POINTS, compute: ([a, b]) => subtract(a, b) }],
]);

function countProblem(op, of) {
  if (of.length > OF_LIMIT) return `${escapeLine(op)} takes at most ${OF_LIMIT} items, got ${of.length}`;
  if (op === "sum") return of.length >= 2 ? undefined : `sum takes 2 or more items, got ${of.length}`;
  return of.length === 2 ? undefined : `${escapeLine(op)} takes 2 items, got ${of.length}`;
}

// Steps 4–6 and the result: a message, or the number text.
function derive(item, operands) {
  const { op } = item.derive;
  const operation = OPERATIONS.get(op);
  const problem = operation.rule(op, operands);
  if (problem) return { problem };
  const unit = operation.unit(operands);
  if (item.unit !== unit) return { problem: `its unit is ${unitName(item.unit)}, but ${op} gives ${unitName(unit)}` };
  const values = operands.map((o) => rational(o.text));
  if (operation.divisor !== undefined && values[operation.divisor].n === 0n) {
    return { problem: `${op} divides by ${escapeLine(operands[operation.divisor].id)}, which is 0` };
  }
  const exact = operation.compute(values);
  if (isPercentLike(unit)) return { text: percentText(exact) };
  return { text: decimalText(exact, values.reduce((most, v) => (v.places > most ? v.places : most), 0)) };
}

// --- the table format -------------------------------------------------------

// A table's name: what kit data's tableName produces, at most 40 code points
// (kit.mjs TABLE_NAME).
export const TABLE_KEY = /^[a-z0-9\p{Script=Han}-]{1,40}$/u;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasKeys = (value, keys) => isObject(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const isString = (value) => typeof value === "string";

function tableCell(cell) {
  if (cell === null) return null;
  if (!hasKeys(cell, ["value", "text", "unit"])) return undefined;
  const { value, text, unit } = cell;
  if (!(value === null || Number.isFinite(value)) || !isString(text) || !(unit === "" || unit === "%")) return undefined;
  return { value, text, unit };
}

// A table's label_header, columns and rows rebuilt, or null when they are
// not the version 1 table format's.
function tableBody(value) {
  if (!isObject(value)) return null;
  const { label_header: labelHeader, columns, rows } = value;
  if (!isString(labelHeader)) return null;
  if (!Array.isArray(columns) || columns.length === 0 || !columns.every(isString) || !Array.isArray(rows)) return null;
  const body = { label_header: labelHeader, columns: [...columns], rows: [] };
  for (const row of rows) {
    if (!hasKeys(row, ["label", "cells"]) || !isString(row.label) || !Array.isArray(row.cells)) return null;
    if (row.cells.length !== columns.length) return null;
    const cells = row.cells.map(tableCell);
    if (cells.includes(undefined)) return null;
    body.rows.push({ label: row.label, cells });
  }
  return body.rows.length === 0 ? null : body;
}

// A stored table (kit data's output, data/<table>.json) rebuilt in the
// pinned key order, or null when its shape is not the version 1 table
// format; source.sheet is null for a CSV and a non-empty string for an
// xlsx, and either when xlsx is undefined.
export function tableFrom(value, xlsx) {
  if (!hasKeys(value, ["version", "source", "label_header", "columns", "rows"]) || value.version !== 1) return null;
  const { source } = value;
  if (!hasKeys(source, ["file", "sheet", "sha256"]) || !isString(source.file)) return null;
  const sheet = isString(source.sheet) && source.sheet !== "";
  if (xlsx === undefined ? !sheet && source.sheet !== null : xlsx ? !sheet : source.sheet !== null) return null;
  if (!isString(source.sha256) || !/^[0-9a-f]{64}$/.test(source.sha256)) return null;
  const body = tableBody(value);
  return body === null ? null : { version: 1, source: { file: source.file, sheet: source.sheet, sha256: source.sha256 }, ...body };
}

// The first problem of a table map, in key order, or undefined. Each value
// is checked as a table body only, so an in-memory table needs no version
// or source.
export function tableMapProblem(tables) {
  if (!isObject(tables)) return "is not an object";
  for (const [name, table] of Object.entries(tables)) {
    if (!TABLE_KEY.test(name)) return `${escapeLine(name)} is not a table name`;
    if (tableBody(table) === null) return `${escapeLine(name)} is not a table`;
  }
  return undefined;
}

// --- sources ----------------------------------------------------------------

// The table lookups that cellText, resolveSeries and resolveTable share,
// each giving its problem or undefined. A table is an own property of the
// map, a row its first row of that label.
function notImported(tables, table) {
  if (Object.hasOwn(tables, table)) return undefined;
  const names = Object.keys(tables);
  return `table ${escapeLine(table)} is not imported (imported: ${names.length === 0 ? "none" : names.map(escapeLine).join(", ")})`;
}

const notRow = ({ rows }, table, row) =>
  rows.some((r) => r.label === row) ? undefined : `${escapeLine(row)} is not a row of ${escapeLine(table)} (rows: ${rows.map((r) => escapeLine(r.label)).join(", ")})`;

const notColumn = ({ columns }, table, column) =>
  columns.includes(column) ? undefined : `${escapeLine(column)} is not a column of ${escapeLine(table)} (columns: ${columns.map(escapeLine).join(", ")})`;

// The cell of a known row and column, or null for an empty one.
const cellAt = ({ rows, columns }, row, column) => rows.find((r) => r.label === row).cells[columns.indexOf(column)] ?? null;

const cellPlace = (table, row, column) => `${escapeLine(table)} row ${escapeLine(row)}, column ${escapeLine(column)}`;

function notNumber(cell, table, row, column) {
  if (cell === null) return `${cellPlace(table, row, column)} is empty`;
  if (cell.value === null || !VALUE_TEXT.test(cell.text)) return `${cellPlace(table, row, column)} is text, not a number`;
  return undefined;
}

// A number cell shown over the figure limit, as a series point or a table
// scene shows it: its text plus its unit.
function shownTooLong(cell, table, row, column) {
  const over = overFigureLimit(`${cell.text}${cell.unit}`);
  return over ? `${cellPlace(table, row, column)} shows ${over}` : undefined;
}

// A `from` item's cell text, or the message of its first failing check.
function cellText({ table, row, column }, unit, tables) {
  const problem = notImported(tables, table) ?? notRow(tables[table], table, row) ?? notColumn(tables[table], table, column);
  if (problem) return { problem };
  const cell = cellAt(tables[table], row, column);
  const refused = notNumber(cell, table, row, column);
  if (refused) return { problem: refused };
  if (cell.unit === PERCENT && cell.unit !== unit) return { problem: `${cellPlace(table, row, column)} is in %, but the item's unit is ${unitName(unit)}` };
  return { text: cell.text };
}

// Step 2 for a derive item: the operand count, then the first unknown id.
function operandsProblem({ op, of }, firstIndex) {
  const count = countProblem(op, of);
  if (count) return count;
  const unknown = of.find((id) => !firstIndex.has(id));
  return unknown === undefined ? undefined : `names unknown item ${escapeLine(unknown)}`;
}

// --- resolveData ------------------------------------------------------------

// request: undefined skips the quote source check; a string is the request
// text every quote must occur in.
export function resolveData(data, tables, request) {
  if (data.length > DATA_LIMIT) {
    return { ok: false, errors: [{ index: DATA_LIMIT, id: data[DATA_LIMIT].id, message: `data: has ${data.length} items; the limit is ${DATA_LIMIT}` }] };
  }
  const firstIndex = new Map();
  data.forEach((item, index) => {
    if (!firstIndex.has(item.id)) firstIndex.set(item.id, index);
  });
  const source = request === undefined ? undefined : requestForm(request);
  const messages = new Map();
  // undefined: not yet resolved; null: failed; else the resolved item.
  const results = new Array(data.length);
  const refs = data.map((item) => (Object.hasOwn(item, "derive") ? item.derive.of.map((id) => firstIndex.get(id)) : []));
  const fail = (index, message) => {
    messages.set(index, `data item ${escapeLine(data[index].id)}: ${message}`);
    results[index] = null;
  };

  // Step 7, for every item that resolved.
  const finish = (index, text, source) => {
    const item = data[index];
    const display = `${text}${item.unit}`;
    const over = overFigureLimit(display);
    if (over) {
      fail(index, `displays ${over}`);
      return;
    }
    results[index] = { id: item.id, label: item.label, unit: item.unit, value: Number(text), text, display, source };
  };

  // Steps 1 and 2; a value or from item that passes resolves here.
  data.forEach((item, index) => {
    if (firstIndex.get(item.id) !== index) {
      fail(index, `is listed twice, at data[${firstIndex.get(item.id)}] and data[${index}]`);
    } else if (!UNIT.test(item.unit)) {
      fail(index, `unit ${escapeLine(item.unit)} holds a number, control, format or default-ignorable character, or starts with a space, a point or a sign`);
    } else if (Object.hasOwn(item, "derive")) {
      const problem = operandsProblem(item.derive, firstIndex);
      if (problem) fail(index, problem);
    } else if (Object.hasOwn(item, "from")) {
      const { problem, text } = cellText(item.from, item.unit, tables);
      if (problem) fail(index, problem);
      else finish(index, text, { table: item.from.table, row: item.from.row, column: item.from.column });
    } else if (!quoteHolds(item.quote, item.value, item.unit)) {
      fail(index, `${escapeLine(`${item.value}${item.unit}`)} does not occur in its quote`);
    } else if (source !== undefined && !occursIn(item.quote, source)) {
      fail(index, "quote does not occur in request.txt");
    } else {
      finish(index, item.value, { quote: item.quote });
    }
  });

  // Step 3: walk `of` depth first. An item that failed is not walked, and a
  // loop sharing an item with one already found is not reported again.
  const walkable = (index) => results[index] === undefined && Object.hasOwn(data[index], "derive");
  const cyclic = new Set();
  const state = new Array(data.length);
  const path = [];
  const loop = (members) => {
    const known = members.some((m) => cyclic.has(m));
    for (const m of members) {
      cyclic.add(m);
      results[m] = null;
    }
    if (known) return;
    const start = members.indexOf(members.reduce((least, m) => (m < least ? m : least)));
    const ids = [...members.slice(start), ...members.slice(0, start)].map((m) => escapeLine(data[m].id));
    messages.set(members[start], `data: cycle ${[...ids, ids[0]].join(" → ")}`);
  };
  const walk = (index) => {
    state[index] = "path";
    path.push(index);
    for (const ref of refs[index]) {
      if (state[ref] === "path") loop(path.slice(path.indexOf(ref)));
      else if (state[ref] === undefined && walkable(ref)) walk(ref);
    }
    path.pop();
    state[index] = "done";
  };
  data.forEach((_, index) => {
    if (state[index] === undefined && walkable(index)) walk(index);
  });

  // Steps 4–7. Every remaining cycle passes through a cyclic item, which is
  // already null, so the recursion ends; an item over a failed operand is
  // not reported.
  const resolve = (index) => {
    if (results[index] !== undefined) return results[index];
    results[index] = null;
    const operands = refs[index].map(resolve);
    if (operands.includes(null)) return null;
    const item = data[index];
    const { problem, text } = derive(item, operands);
    if (problem) fail(index, problem);
    else finish(index, text, { op: item.derive.op, of: [...item.derive.of], operands: operands.map((o) => o.display) });
    return results[index];
  };
  data.forEach((_, index) => resolve(index));

  if (messages.size > 0) {
    const errors = [...messages.keys()].sort((a, b) => a - b).map((index) => ({ index, id: data[index].id, message: messages.get(index) }));
    return { ok: false, errors };
  }
  const items = Object.create(null);
  data.forEach((item, index) => {
    items[item.id] = results[index];
  });
  return { ok: true, items };
}

// The derived-item listing: `<id> = <op>(<operand display>, …) = <display>`.
export function derivedLines(items) {
  return Object.values(items)
    .filter((item) => Object.hasOwn(item.source, "op"))
    .map((item) => escapeLine(`${item.id} = ${item.source.op}(${item.source.operands.join(", ")}) = ${item.display}`));
}

// --- series, tables and progress (issue #963) -------------------------------

// Each returns its result with ok: true, or {ok: false, path, problem} for
// the first failing check, path relative to its argument. They run on
// shape-valid input, after resolveData.
const refusal = (path, problem) => ({ ok: false, path, problem });
const unknownItem = (items, id) => (Object.hasOwn(items, id) ? undefined : `names unknown item ${escapeLine(id)}`);

// The first entry of `list` that `unknown` refuses, that repeats an earlier
// one, or that `after` refuses, as [index, problem].
function listProblem(list, unknown, after = () => undefined) {
  for (const [i, entry] of list.entries()) {
    const problem = unknown(entry) ?? (list.indexOf(entry) !== i ? `repeats ${escapeLine(entry)}` : undefined) ?? after(entry);
    if (problem) return [i, problem];
  }
  return undefined;
}

// A series: a list of item ids, or {table, column, rows?}, whose row count
// without rows must lie within {min, max}. Each point carries its label,
// number text, unit, display, value and source.
export function resolveSeries(series, items, tables, { min, max }) {
  if (Array.isArray(series)) {
    const problem = listProblem(series, (id) => unknownItem(items, id));
    if (problem) return refusal([problem[0]], problem[1]);
    const points = series.map((id) => {
      const { label, text, unit, display, value } = items[id];
      return { label, text, unit, display, value, source: { item: id } };
    });
    return { ok: true, points };
  }
  const { table, column } = series;
  const imported = notImported(tables, table);
  if (imported) return refusal(["table"], imported);
  const source = tables[table];
  const missing = notColumn(source, table, column);
  if (missing) return refusal(["column"], missing);
  const numberAt = (row) => {
    const cell = cellAt(source, row, column);
    return notNumber(cell, table, row, column) ?? shownTooLong(cell, table, row, column);
  };
  let rows = series.rows;
  if (rows === undefined) {
    rows = source.rows.map((r) => r.label);
    if (rows.length < min || rows.length > max) return refusal([], `takes ${rows.length} rows from ${escapeLine(table)}; the limit is ${min}–${max} points`);
    const refused = rows.map(numberAt).find(Boolean);
    if (refused) return refusal([], refused);
  } else {
    const problem = listProblem(rows, (row) => notRow(source, table, row), numberAt);
    if (problem) return refusal(["rows", problem[0]], problem[1]);
  }
  const points = rows.map((row) => {
    const { text, unit } = cellAt(source, row, column);
    return { label: row, text, unit, display: `${text}${unit}`, value: Number(text), source: { table, row, column } };
  });
  return { ok: true, points };
}

// A table scene's cells, cells[r][c] the table's cell or null, in rows ×
// columns order; a text or an empty cell is allowed, and a number cell is
// shown within the figure limit.
export function resolveTable({ table, columns, rows }, tables) {
  const imported = notImported(tables, table);
  if (imported) return refusal(["table"], imported);
  const source = tables[table];
  const column = listProblem(columns, (name) => notColumn(source, table, name));
  if (column) return refusal(["columns", column[0]], column[1]);
  const row = listProblem(rows, (name) => notRow(source, table, name));
  if (row) return refusal(["rows", row[0]], row[1]);
  const cells = rows.map((r) => columns.map((c) => cellAt(source, r, c)));
  for (const [r, row] of rows.entries()) {
    // A text or an empty cell is no figure, so it has no figure limit.
    const over = columns.map((c, i) => (notNumber(cells[r][i], table, row, c) ? undefined : shownTooLong(cells[r][i], table, row, c))).find(Boolean);
    if (over) return refusal(["rows", r], over);
  }
  return { ok: true, cells };
}

// A target-progress percent: actual × 100 ÷ target, exact, rounded as
// ratio's. Paths are relative to the scene's content. The two items share
// one unit (task 5.1), checked before the zero target and the figure limit.
export function resolveProgress(actual, target, items) {
  for (const [key, id] of [["actual", actual], ["target", target]]) {
    const unknown = unknownItem(items, id);
    if (unknown) return refusal([key], unknown);
  }
  const { unit } = items[actual];
  if (items[target].unit !== unit) {
    return refusal(["target"], `names ${escapeLine(target)} in ${unitName(items[target].unit)}, not the actual's unit ${unitName(unit)}`);
  }
  const plan = rational(items[target].text);
  if (plan.n === 0n) return refusal(["target"], `target-progress divides by ${escapeLine(target)}, which is 0`);
  const text = percentText(percentOf(rational(items[actual].text), plan));
  const display = `${text}${PERCENT}`;
  const over = overFigureLimit(display);
  return over ? refusal([], `shows ${over}`) : { ok: true, text, display };
}

// Share parts over their whole (task 5.1): the message tail when the parts'
// exact sum is greater than the whole item's value, else undefined. The
// sum keeps the parts' largest decimal count; the parts are in the whole's
// unit, checked before this.
export function partsOverWhole(points, whole) {
  const parts = points.map((point) => rational(point.text));
  const sum = parts.reduce(add);
  const limit = rational(whole.text);
  if (sum.n * limit.d <= limit.n * sum.d) return undefined;
  const places = parts.reduce((most, part) => (part.places > most ? part.places : most), 0);
  return `parts sum to ${escapeLine(`${decimalText(sum, places)}${whole.unit}`)}, more than the whole ${escapeLine(whole.id)} (${escapeLine(whole.display)})`;
}

// --- placeholders -----------------------------------------------------------

// `{<id>}`, with an id of ITEM_ID's body.
const PLACEHOLDER = new RegExp(`\\{(${ITEM_ID.source.slice(1, -1)})\\}`, "g");
const BRACE = /[{}]/;
// A digit is any number character but 〇, which writes Chinese numerals
// (二〇二六年). A sign is one of these; dashes used as punctuation are not.
const DIGIT = String.raw`[^\P{N}〇]`;
const DIGITS = new RegExp(DIGIT, "gu");
const SIGN = /[\-－−⁻₋±负]/u;
// Sticky patterns on the expanded text, at an expansion's start or end.
// Before: a digit, even across a run of grouping characters, a point, or a
// sign, even across a run of whitespace (`同比 - {x}`); or a digit and a comma
// before exactly three ASCII digits.
const TOUCH_BEFORE = new RegExp(`(?<=${DIGIT}[${GROUPING}]*|[.．]|${SIGN.source}[${SPACE}]*)`, "uy");
const TOUCH_COMMA = new RegExp(`(?<=${DIGIT}[,，])${THREE_DIGITS}`, "uy");
// After a figure with no unit, besides CLEAR_AFTER_UNIT's magnitude, which
// holds for every unit: nothing that reads as more of the number or as a
// percent sign.
const CLEAR_AFTER_FIGURE = new RegExp(
  `(?!${DIGIT}|[.．]${DIGIT}|[${GROUPING}]+${DIGIT}|[,，]${THREE_DIGITS}|[${SPACE}]*[${PERCENT_SIGN}])`,
  "uy",
);
// The period tokens, each tried at every index, so the mask is their union.
const PERIODS = ["[0-9]{4}年度", "[0-9]{4}年", "[0-9]{1,2}月份", "[0-9]{1,2}月", "Q[1-4]", "H[12]", "第[1-4]季度"].map(
  (token) => new RegExp(token, "y"),
);
const LETTER = /\p{L}/u;
const RUN = new RegExp(`(?:${DIGIT}|[.．,，])+`, "gu");
const RUN_HEAD = /^[.．,，]*/;
const RUN_TAIL = /[.．,，]+$/;

// A display may end at `at` in `text`: no magnitude after it, and with no
// unit nothing that continues the number.
const clearAfter = (text, at, unit) => holdsAt(CLEAR_AFTER_UNIT, text, at) && (unit !== "" || holdsAt(CLEAR_AFTER_FIGURE, text, at));
const touches = (text, { start, end, unit }) =>
  holdsAt(TOUCH_BEFORE, text, start) || holdsAt(TOUCH_COMMA, text, start) || !clearAfter(text, end, unit);
const codePoints = (text) => [...text].length;

// The ids of text's `{<id>}` placeholders, in order, with repeats; the
// figures file (task 5.3) lists what a scene's text names through it.
export const placeholderIds = (text) => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]);

// Labels allowed verbatim: each table's label_header, columns and row
// labels that hold a letter.
function allowedLabels(tables) {
  return Object.values(tables)
    .flatMap((table) => [table.label_header, ...table.columns, ...table.rows.map((row) => row.label)])
    .filter((label) => LETTER.test(label));
}

// The union of every allowed span on the segment, as it was written.
function mask(segment, labels) {
  const covered = new Array(segment.length).fill(false);
  for (let at = 0; at < segment.length; at++) {
    for (const period of PERIODS) {
      if (holdsAt(period, segment, at)) covered.fill(true, at, period.lastIndex);
    }
  }
  for (const label of labels) {
    for (let at = segment.indexOf(label); at !== -1; at = segment.indexOf(label, at + 1)) covered.fill(true, at, at + label.length);
  }
  return covered;
}

// The run of digits, points and commas holding the digit at `at`, with its
// leading and trailing points and commas trimmed and one sign before it.
function runAt(segment, at) {
  const run = [...segment.matchAll(RUN)].find((m) => m.index <= at && at < m.index + m[0].length);
  const from = run.index + RUN_HEAD.exec(run[0])[0].length;
  const start = SIGN.test(segment[from - 1] ?? "") ? from - 1 : from;
  return { start, text: segment.slice(start, run.index + run[0].replace(RUN_TAIL, "").length) };
}

// Step 4 on one segment: the first digit outside the mask, or undefined.
function bareFigure(segment, labels, items) {
  const covered = mask(segment, labels);
  const digit = [...segment.matchAll(DIGITS)].find((m) => !covered[m.index]);
  if (digit === undefined) return undefined;
  const run = runAt(segment, digit.index);
  const tail = segment.slice(run.start).replace(SEPARATOR, "");
  const suggested = Object.values(items).filter((item) => tail.startsWith(item.display) && clearAfter(tail, item.display.length, item.unit));
  if (suggested.length === 0) return `has the bare figure ${echoLine(run.text, ECHO_LIMIT)}; add it to data and use its placeholder`;
  const longest = suggested.reduce((most, item) => (codePoints(item.display) > codePoints(most) ? item.display : most), "");
  return `has the bare figure ${echoLine(longest, ECHO_LIMIT)}; use ${suggested.map((item) => `{${item.id}}`).join(" or ")}`;
}

// A report string with every `{<id>}` replaced by that item's display, or
// the problem of its first failing check, with no location prefix. `limit`
// is a code-point limit on the expanded text, or undefined for none.
export function expandText(text, items, tables, limit) {
  const matches = [...text.matchAll(PLACEHOLDER)];
  const segments = [];
  let from = 0;
  for (const m of matches) {
    segments.push(text.slice(from, m.index));
    from = m.index + m[0].length;
  }
  segments.push(text.slice(from));

  if (segments.some((segment) => BRACE.test(segment))) return { ok: false, problem: "has { or } outside a placeholder {<id>}" };
  const unknown = matches.find((m) => !Object.hasOwn(items, m[1]));
  if (unknown !== undefined) return { ok: false, problem: `{${unknown[1]}} names no data item` };

  let expanded = segments[0];
  const spans = matches.map((m, index) => {
    const { display, unit } = items[m[1]];
    const span = { id: m[1], unit, start: expanded.length, end: expanded.length + display.length };
    expanded += display + segments[index + 1];
    return span;
  });
  const touching = spans.find((span) => touches(expanded, span));
  if (touching !== undefined) {
    return { ok: false, problem: `{${touching.id}} touches the figure next to it; put words or punctuation between them` };
  }

  const labels = allowedLabels(tables);
  for (const segment of segments) {
    const problem = bareFigure(segment, labels, items);
    if (problem !== undefined) return { ok: false, problem };
  }

  const length = codePoints(expanded);
  if (limit !== undefined && length > limit) {
    return { ok: false, problem: `expands to "${echoLine(expanded, ECHO_LIMIT)}", ${length} characters; the limit is ${limit}` };
  }
  return { ok: true, text: expanded };
}

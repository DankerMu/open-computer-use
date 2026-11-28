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
// string by placeholder and refuses any figure written there by hand. Every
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
// grouped number: `1 260`, `1, 260`, `1,26`, `1'260`).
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
  if (isPercentLike(unit)) {
    const text = decimalText(exact, 1);
    return { text: text.endsWith(".0") ? text.slice(0, -2) : text };
  }
  return { text: decimalText(exact, values.reduce((most, v) => (v.places > most ? v.places : most), 0)) };
}

// --- sources ----------------------------------------------------------------

// A `from` item's cell text, or the message of its first failing check.
function cellText({ table, row, column }, unit, tables) {
  if (!Object.hasOwn(tables, table)) {
    const names = Object.keys(tables);
    return { problem: `table ${escapeLine(table)} is not imported (imported: ${names.length === 0 ? "none" : names.map(escapeLine).join(", ")})` };
  }
  const { rows, columns } = tables[table];
  const found = rows.find((r) => r.label === row);
  if (found === undefined) {
    return { problem: `${escapeLine(row)} is not a row of ${escapeLine(table)} (rows: ${rows.map((r) => escapeLine(r.label)).join(", ")})` };
  }
  const position = columns.indexOf(column);
  if (position === -1) {
    return { problem: `${escapeLine(column)} is not a column of ${escapeLine(table)} (columns: ${columns.map(escapeLine).join(", ")})` };
  }
  const cell = found.cells[position] ?? null;
  const at = `${escapeLine(table)} row ${escapeLine(row)}, column ${escapeLine(column)}`;
  if (cell === null) return { problem: `${at} is empty` };
  if (cell.value === null || !VALUE_TEXT.test(cell.text)) return { problem: `${at} is text, not a number` };
  if (cell.unit === PERCENT && cell.unit !== unit) return { problem: `${at} is in %, but the item's unit is ${unitName(unit)}` };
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

export function resolveData(data, tables) {
  if (data.length > DATA_LIMIT) {
    return { ok: false, errors: [{ index: DATA_LIMIT, id: data[DATA_LIMIT].id, message: `data: has ${data.length} items; the limit is ${DATA_LIMIT}` }] };
  }
  const firstIndex = new Map();
  data.forEach((item, index) => {
    if (!firstIndex.has(item.id)) firstIndex.set(item.id, index);
  });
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
    const length = [...display].length;
    if (length > FIGURE_LIMIT) {
      fail(index, `displays ${escapeLine(display)}, ${length} characters; the limit is ${FIGURE_LIMIT}, so ask the user for a larger unit`);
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
    } else if (quoteHolds(item.quote, item.value, item.unit)) {
      finish(index, item.value, { quote: item.quote });
    } else {
      fail(index, `${escapeLine(`${item.value}${item.unit}`)} does not occur in its quote`);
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

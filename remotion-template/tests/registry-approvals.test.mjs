// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// What the user approves is what ships (task 4.2). The registry takes each
// catalog kind from src/kit/gallery/components.tsx by import, with no copy
// and no wrapper, so it holds the function object the gallery rendered; and
// every catalog candidate carries an `approve` entry in the tracked
// gallery/approvals.json. registry.ts is read as text, because Node cannot
// import .tsx. components.tsx holds one map per preset (issue #966): the
// registry's explainer kinds read components.explainer, `cover` reads
// components.report, and for every report candidate the identifier the
// registry resolves to is the one the report map, which the report gallery
// renders, holds.
//
// The newest export binds (task 4.3), per preset (issue #966): each later
// approvals entry replaces an earlier one, so for every decision in a
// preset's newest export under gallery/exports/ (the greatest name in
// code-unit order among that preset's exports; names start with the date),
// loadApprovals gives that decision in the preset's view.
//
// The approved set binds (task 4.6). A is the ids whose latest decision in
// gallery/approvals.json is `approve`. The schema's kinds, the registry's
// kinds, the committed JSON Schema's kinds and the catalog's ids each equal A,
// `custom` aside; the example script uses exactly the kinds of A whose JSON
// Schema scene object does not require `image`; hook, summary and end-card
// are approved. The theme is the user's pick, `light`, and the kit holds only
// that theme. A failure names each surface and each kind it has too many or
// lacks. The skill is a surface too (task 7.2): the kinds of the kind table
// in skills/public/remotion/explainer-kit.md, read under its section heading
// only, equal A, each listed once and `custom` not at all.
//
// The gate is per preset (issue #962): the tests loop over the preset table
// of src/kit/presets.ts, one row of tests per preset. The explainer row holds
// the assertions above over the explainer view of loadApprovals. The report
// row holds the report's approved set (task 4.2, stage 2; task 4.3, stage
// 2; task 4.4, stage 2; task 4.5, stage 2; task 4.6, stage 2): the user's
// decisions approve cover, key-number, summary and end-card (batch A),
// kpi-grid, target-progress and share (batch B), trend, ranking and chart
// (batch C), table (batch D) and comparison, concept-card, process-steps,
// timeline and image-callouts (batch E), and pick report-light.
// REPORT_KINDS, the registry's report kinds (those whose entry resolves to
// the report map's component), report.schema.json's kinds and
// examples/report/script.json's image-free kinds each equal the approved
// set, and approvals that drop a kind make each surface name it as extra.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadApprovals } from "../bin/gallery-approvals.mjs";
import { LIMITS } from "../bin/script-schema.mjs";
import { candidates, catalogs } from "../src/kit/gallery/catalog.ts";
import { THEME_NAMES } from "../src/kit/gallery/catalog-rules.ts";
import { DEFAULT_PRESET, PRESETS } from "../src/kit/presets.ts";
import { KIT_THEME, themeFor, themes } from "../src/kit/theme.ts";
import { schemaScenes } from "./schema-scenes.mjs";

const TEMPLATE = fileURLToPath(new URL("..", import.meta.url));
const KIT_REFERENCE = fileURLToPath(new URL("../../skills/public/remotion/explainer-kit.md", import.meta.url));
const KIND_HEADING = "## Scene kinds";
const REGISTRY = join(TEMPLATE, "src", "kit", "render", "registry.ts");
const COMPONENTS = join(TEMPLATE, "src", "kit", "gallery", "components.tsx");
const EXPORTS = join(TEMPLATE, "gallery", "exports");
const JSON_SCHEMA = join(TEMPLATE, "script.schema.json");
const REPORT_JSON_SCHEMA = join(TEMPLATE, "report.schema.json");
const EXAMPLE = join(TEMPLATE, "script.json");
const REPORT_EXAMPLE = join(TEMPLATE, "examples", "report", "script.json");
const CUSTOM = "custom";

// A registry entry's `components.<map>['<key>']` target.
const TARGET = /^components\.([a-z]+)\['([a-z0-9-]+)'\]$/;

// The entries of the `registry` literal in registry.ts, one per kind.
function registryEntries() {
  const source = readFileSync(REGISTRY, "utf8");
  const literal = /^export const registry: Registry = \{([^}]*)\};$/m.exec(source);
  assert.ok(literal, "registry.ts has no `export const registry: Registry = {…};` literal");
  return literal[1]
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

// The kind of a registry entry: its key, without quotes.
const entryKind = (entry) => entry.slice(0, entry.indexOf(":")).trim().replace(/^'(.*)'$/, "$1");
// Each registry entry's value, by its kind.
const registryTargets = () => new Map(registryEntries().map((entry) => [entryKind(entry), entry.slice(entry.indexOf(":") + 1).trim()]));
// The registry's explainer entries: every one but custom and those that read
// the report map.
const explainerEntries = () => registryEntries().filter((entry) => entry !== "custom: CustomScene" && !entry.includes("components.report["));

// The maps of the components literal in components.tsx, by preset: each
// entry's key, without quotes, and the identifier it holds.
function componentMaps() {
  const source = readFileSync(COMPONENTS, "utf8");
  const literal = /^export const components[^=]*= \{\n([\s\S]*?)^\};$/m.exec(source);
  assert.ok(literal, "components.tsx has no `export const components … = {…};` literal");
  const maps = {};
  for (const [, preset, body] of literal[1].matchAll(/^\t([a-z]+): \{\n([\s\S]*?)^\t\},$/gm)) {
    maps[preset] = Object.fromEntries(
      body
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
          const [key, value] = entry.split(":").map((part) => part.trim());
          return [key.replace(/^'(.*)'$/, "$1"), value];
        }),
    );
  }
  return maps;
}

// Every scene object of the committed JSON Schema.
const committedScenes = () => schemaScenes(JSON.parse(readFileSync(JSON_SCHEMA, "utf8")));

// The first cell of every body row of the kind table: the table rows under
// KIND_HEADING, up to the next heading, after its header and separator
// rows. A cell that is one code span gives its content, any other cell its
// text, so a row without a code span still counts.
function skillKinds() {
  const lines = readFileSync(KIT_REFERENCE, "utf8").split("\n");
  const start = lines.indexOf(KIND_HEADING);
  assert.ok(start !== -1, `explainer-kit.md has no ${KIND_HEADING} line`);
  const end = lines.findIndex((line, i) => i > start && line.startsWith("#"));
  const rows = lines.slice(start + 1, end === -1 ? undefined : end).filter((line) => line.startsWith("|"));
  assert.ok(rows.length >= 2 && /^\|(\s*:?-+:?\s*\|)+$/.test(rows[1]), `the table under ${KIND_HEADING} has no header and separator rows`);
  return rows.slice(2).map((row) => {
    const cell = row.split("|")[1].trim();
    return /^`[^`]+`$/.test(cell) ? cell.slice(1, -1) : cell;
  });
}

// The kinds whose latest decision in a preset's view at root is approve.
const approvedOf = (preset, root = TEMPLATE) =>
  [...loadApprovals(root).presets[preset].decisions].filter(([, decision]) => decision === "approve").map(([kind]) => kind);
const approvedSet = () => approvedOf("explainer");

// One line per kind a surface has but `expected` lacks (extra), and per kind
// of `expected` it lacks.
function differences(surface, actual, expected) {
  const have = new Set(actual);
  const want = new Set(expected);
  return [
    ...[...have].filter((kind) => !want.has(kind)).sort().map((kind) => `${surface} has extra ${kind}`),
    ...[...want].filter((kind) => !have.has(kind)).sort().map((kind) => `${surface} lacks ${kind}`),
  ];
}

// One line per kind a surface lists more than once.
const repeats = (surface, kinds) =>
  [...new Set(kinds.filter((kind, i) => kinds.indexOf(kind) !== i))].sort().map((kind) => `${surface} lists ${kind} more than once`);

// A preset's newest export under root's gallery/exports/: the greatest name
// in code-unit order among the exports of that preset (an export without
// `preset` is the explainer's). For each of its decisions, `actual` is [id,
// the decision the preset's view of loadApprovals gives it] and `expected`
// [id, the export's decision].
function newestBinding(root, preset) {
  const dir = join(root, "gallery", "exports");
  const presetOf = (name) => JSON.parse(readFileSync(join(dir, name), "utf8")).preset ?? DEFAULT_PRESET;
  const names = readdirSync(dir).sort().filter((name) => presetOf(name) === preset);
  assert.ok(names.length > 0, `gallery/exports holds no ${preset} export`);
  const name = names.at(-1);
  const newest = JSON.parse(readFileSync(join(dir, name), "utf8"));
  assert.ok(newest.decisions.length > 0, `${name} holds no decision`);
  const { decisions } = loadApprovals(root).presets[preset];
  const kind = (id) => id.slice(PRESETS[preset].idPrefix.length);
  return {
    name,
    actual: newest.decisions.map(({ id }) => [id, decisions.get(kind(id)) ?? null]),
    expected: newest.decisions.map(({ id, decision }) => [id, decision]),
  };
}

// A temporary root with an explainer export and a newer report export, each
// with the approvals entries that link its decisions.
function twoPresetRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "newest-export-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "gallery", "exports"), { recursive: true });
  const write = (file, body) => {
    const text = `${JSON.stringify(body, null, 2)}\n`;
    writeFileSync(join(root, file), text);
    return { reviewer: "R", date: body.date, export: file, export_sha256: createHash("sha256").update(text).digest("hex") };
  };
  const page = "ab".repeat(32);
  const explainer = write("gallery/exports/2026-11-21-explainer.json", {
    version: 1, page, reviewer: "R", date: "2026-11-21", decisions: [{ id: "hook", decision: "approve" }], theme: "light",
  });
  const report = write("gallery/exports/2026-11-22-report.json", {
    version: 1, preset: "report", page, reviewer: "R", date: "2026-11-22", decisions: [{ id: "report:cover", decision: "approve" }], theme: null,
  });
  const entries = [
    { id: "hook", decision: "approve", ...explainer },
    { id: "theme", decision: "light", ...explainer },
    { id: "report:cover", decision: "approve", ...report },
  ];
  writeFileSync(join(root, "gallery", "approvals.json"), `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
  return root;
}

// A temporary root holding one export with `theme` and approvals entries
// linking it: hook's approve, and with `pick` a theme entry.
function pickRoot(t, theme, pick) {
  const root = mkdtempSync(join(tmpdir(), "theme-pick-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "gallery", "exports"), { recursive: true });
  const file = "gallery/exports/pick.json";
  const body = `${JSON.stringify({ version: 1, page: "ab".repeat(32), reviewer: "R", date: "2026-11-22", decisions: [{ id: "hook", decision: "approve" }], theme }, null, 2)}\n`;
  writeFileSync(join(root, file), body);
  const link = { reviewer: "R", date: "2026-11-22", export: file, export_sha256: createHash("sha256").update(body).digest("hex") };
  const entries = [{ id: "hook", decision: "approve", ...link }, ...(pick ? [{ id: "theme", decision: theme, ...link }] : [])];
  writeFileSync(join(root, "gallery", "approvals.json"), `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
  return root;
}

// The explainer row: every assertion of tasks 4.2–4.6 and 7.2.
const EXPLAINER_ROW = [
  ["registry.ts imports components from the gallery and lists custom, each catalog kind as components.explainer[id] in catalog order, and cover, kpi-grid, target-progress, share, trend, ranking and table as components.report[id]", () => {
    const source = readFileSync(REGISTRY, "utf8");
    assert.match(source, /^import \{components\} from '\.\.\/gallery\/components\.tsx';$/m);
    assert.deepEqual(registryEntries(), [
      "custom: CustomScene",
      ...candidates.map(({ id, kind }) => `'${kind}': components.explainer['${id}']`),
      "'cover': components.report['cover']",
      "'kpi-grid': components.report['kpi-grid']",
      "'target-progress': components.report['target-progress']",
      "'share': components.report['share']",
      "'trend': components.report['trend']",
      "'ranking': components.report['ranking']",
      "'table': components.report['table']",
    ]);
    assert.deepEqual(explainerEntries(), candidates.map(({ id, kind }) => `'${kind}': components.explainer['${id}']`));
  }],

  ["every catalog candidate has an approve entry in gallery/approvals.json", () => {
    assert.ok(candidates.length > 0, "the catalog lists no candidate");
    const { decisions } = loadApprovals(TEMPLATE);
    assert.deepEqual(
      candidates.map(({ id }) => [id, decisions.get(id) ?? null]),
      candidates.map(({ id }) => [id, "approve"]),
    );
  }],

  ["the newest export binds: loadApprovals gives each decision of the explainer's newest export", () => {
    assert.ok(readdirSync(EXPORTS).length > 0, "gallery/exports holds no export");
    const { name, actual, expected } = newestBinding(TEMPLATE, "explainer");
    assert.deepEqual(actual, expected, name);
  }],

  // the approved set (task 4.6)

  ["the approved set: the schema's kinds, the registry's kinds, the JSON Schema's kinds and the catalog's ids each equal A", () => {
    const approved = approvedSet();
    assert.ok(approved.length > 0, "gallery/approvals.json approves nothing");
    const surfaces = [
      ["the schema (LIMITS.content)", Object.keys(LIMITS.content)],
      ["the registry", explainerEntries().map(entryKind)],
      ["the JSON Schema", committedScenes().map(({ kind }) => kind).filter((kind) => kind !== CUSTOM)],
      ["the catalog", candidates.map(({ id }) => id)],
    ];
    assert.deepEqual(
      surfaces.flatMap(([surface, kinds]) => [...differences(surface, kinds, approved), ...repeats(surface, kinds)]),
      [],
    );
  }],

  ["the approved set: the kinds of explainer-kit.md's kind table equal A, each once, without custom", () => {
    const kinds = skillKinds();
    assert.deepEqual(
      [
        ...differences("explainer-kit.md's kind table", kinds, approvedSet()),
        ...repeats("explainer-kit.md's kind table", kinds),
        ...(kinds.includes(CUSTOM) ? [`explainer-kit.md's kind table lists ${CUSTOM}`] : []),
      ],
      [],
    );
  }],

  ["the example script: its kinds are A without the kinds whose JSON Schema scene object requires image", () => {
    const withImage = new Set(committedScenes().filter(({ required }) => required.includes("image")).map(({ kind }) => kind));
    const expected = approvedSet().filter((kind) => !withImage.has(kind));
    const script = JSON.parse(readFileSync(EXAMPLE, "utf8"));
    const kinds = [script.hook, ...script.chapters.flatMap((chapter) => chapter.scenes), script.summary, script.endCard].map(({ kind }) => kind);
    assert.deepEqual(differences("script.json", kinds, expected), []);
  }],

  ["required kinds: hook, summary and end-card each have approve as their latest decision", () => {
    const { decisions } = loadApprovals(TEMPLATE);
    assert.deepEqual(
      PRESETS.explainer.requiredKinds.filter((kind) => decisions.get(kind) !== "approve").map((kind) => `${kind} is ${decisions.get(kind) ?? "undecided"}, not approve`),
      [],
    );
  }],

  ["the theme pick: approvals.json picks light, the kit holds it as the explainer's one theme, KIT_THEME is it, and approvals accept no other", (t) => {
    const { theme } = loadApprovals(TEMPLATE);
    assert.equal(theme, "light");
    assert.ok(Object.hasOwn(themes, theme));
    assert.deepEqual(PRESETS.explainer.themeCandidates, [theme]);
    assert.equal(themeFor("explainer"), themes[theme]);
    assert.equal(KIT_THEME, themes[theme]);
    assert.deepEqual(THEME_NAMES, Object.keys(themes));
    assert.throws(() => loadApprovals(pickRoot(t, "dark", false)), {
      message: "kit gallery: approvals: gallery/exports/pick.json: theme is invalid",
    });
    assert.equal(loadApprovals(pickRoot(t, "light", true)).theme, "light");
  }],
];

// The user's report decisions (gallery/exports/2026-12-04-report-batch-a.json,
// then gallery/exports/2026-12-05-report-batch-b.json, then
// gallery/exports/2026-12-06-report-batch-c.json, then
// gallery/exports/2026-12-06-report-batch-d.json, then
// gallery/exports/2026-12-07-report-batch-e.json): the approved kinds in the
// approvals' insertion order, batch A's four, batch B's three, batch C's
// three, batch D's table, then batch E's five, and the theme pick.
const REPORT_APPROVED = [
  "cover",
  "key-number",
  "summary",
  "end-card",
  "kpi-grid",
  "target-progress",
  "share",
  "trend",
  "ranking",
  "chart",
  "table",
  "comparison",
  "concept-card",
  "process-steps",
  "timeline",
  "image-callouts",
];
const REPORT_PICK = "report-light";

// The registry's report kinds: each kind whose registry entry names the
// report map and resolves to its identifier for that kind (task 4.4). A
// kind the explainer catalog also holds keeps its explainer entry whatever
// the report approvals say, so the registry is no gate for it; the import
// binding proves its identity.
function registryReportKinds() {
  const maps = componentMaps();
  return [...registryTargets()]
    .filter(([kind, entry]) => {
      const target = TARGET.exec(entry);
      return target !== null && target[1] === "report" && Object.hasOwn(maps.report, kind) && maps.report[target[2]] === maps.report[kind];
    })
    .map(([kind]) => kind);
}

// The kinds the explainer catalog holds, which a report shares.
const SHARED = new Set(candidates.map(({ kind }) => kind));

// The kinds of a script's scenes, in script order.
const scriptKinds = (script) => [script.hook, ...script.chapters.flatMap((chapter) => chapter.scenes), script.summary, script.endCard].map(({ kind }) => kind);

// The report's approved-set binding: the report kinds the approvals at root
// approve against the kit's own surfaces, one line per kind a surface has
// too many or lacks, or lists more than once. The registry is held to the
// approved kinds the explainer catalog does not hold, and the example to
// the approved kinds whose report.schema.json scene object does not
// require image.
async function reportBinding(root) {
  const approved = approvedOf("report", root);
  const { REPORT_KINDS } = await import("../bin/script-schema.mjs");
  const scenes = schemaScenes(JSON.parse(readFileSync(REPORT_JSON_SCHEMA, "utf8")));
  const withImage = new Set(scenes.filter(({ required }) => required.includes("image")).map(({ kind }) => kind));
  const surfaces = [
    ["the schema (REPORT_KINDS)", REPORT_KINDS, approved],
    ["the registry", registryReportKinds(), approved.filter((kind) => !SHARED.has(kind))],
    ["the JSON Schema (report.schema.json)", scenes.map(({ kind }) => kind), approved],
  ];
  return [
    ...surfaces.flatMap(([surface, kinds, expected]) => [...differences(surface, kinds, expected), ...repeats(surface, kinds)]),
    ...differences("examples/report/script.json", scriptKinds(JSON.parse(readFileSync(REPORT_EXAMPLE, "utf8"))), approved.filter((kind) => !withImage.has(kind))),
  ];
}

// A temporary root holding one report export and the approvals entries
// linking it: every kind of REPORT_APPROVED approved but `dropped`, which
// is dropped, and the theme pick.
function dropRoot(t, dropped) {
  const root = mkdtempSync(join(tmpdir(), "report-drop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "gallery", "exports"), { recursive: true });
  const file = "gallery/exports/report-drop.json";
  const decisions = REPORT_APPROVED.map((kind) => ({ id: `report:${kind}`, decision: kind === dropped ? "drop" : "approve" }));
  const body = `${JSON.stringify({ version: 1, preset: "report", page: "ab".repeat(32), reviewer: "R", date: "2026-12-04", decisions, theme: REPORT_PICK }, null, 2)}\n`;
  writeFileSync(join(root, file), body);
  const link = { reviewer: "R", date: "2026-12-04", export: file, export_sha256: createHash("sha256").update(body).digest("hex") };
  const entries = [...decisions.map((decision) => ({ ...decision, ...link })), { id: "report:theme", decision: REPORT_PICK, ...link }];
  writeFileSync(join(root, "gallery", "approvals.json"), `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
  return root;
}

// The report row after the user's report approvals (task 4.2, stage 2).
const REPORT_ROW = [
  ["the report view approves exactly cover, key-number, summary, end-card, kpi-grid, target-progress, share, trend, ranking, chart, table, comparison, concept-card, process-steps, timeline and image-callouts, the required kinds among them", () => {
    assert.deepEqual(approvedOf("report"), REPORT_APPROVED);
    const { decisions } = loadApprovals(TEMPLATE).presets.report;
    assert.deepEqual(PRESETS.report.requiredKinds.filter((kind) => decisions.get(kind) !== "approve"), []);
  }],
  ["the theme pick: approvals.json picks report-light, the report's one theme candidate, themeFor(\"report\") is it, and themes holds light and it", () => {
    assert.equal(loadApprovals(TEMPLATE).presets.report.theme, REPORT_PICK);
    assert.deepEqual(PRESETS.report.themeCandidates, [REPORT_PICK]);
    assert.equal(themeFor("report"), themes[REPORT_PICK]);
    assert.deepEqual(Object.keys(themes), ["light", REPORT_PICK]);
  }],
  // A characterization test (task 4.3): green at the candidate commit too,
  // where the newest report export is batch A's.
  ["the newest export binds: loadApprovals gives each decision of the report's newest export", () => {
    const { name, actual, expected } = newestBinding(TEMPLATE, "report");
    assert.deepEqual(actual, expected, name);
  }],
  ["the approved set: REPORT_KINDS, the registry's report kinds, report.schema.json's kinds and the example's kinds each equal A", async () => {
    assert.deepEqual(await reportBinding(TEMPLATE), []);
  }],
  // A kind shared with the explainer keeps its registry entry, so it is
  // extra on the other three surfaces only (task 4.4). The example holds
  // only the image-free approved kinds, so a kind whose report.schema.json
  // scene object requires image (image-callouts) is never in it, and
  // dropping that kind leaves the example as it is (task 4.6).
  ["a dropped kind: approvals that drop it make each of the four surfaces have it extra, the registry only for a report-only kind, the example only for an image-free kind", async (t) => {
    assert.deepEqual(REPORT_APPROVED.filter((kind) => SHARED.has(kind)), [
      "key-number",
      "summary",
      "end-card",
      "chart",
      "comparison",
      "concept-card",
      "process-steps",
      "timeline",
      "image-callouts",
    ]);
    const scenes = schemaScenes(JSON.parse(readFileSync(REPORT_JSON_SCHEMA, "utf8")));
    const withImage = new Set(scenes.filter(({ required }) => required.includes("image")).map(({ kind }) => kind));
    assert.deepEqual(REPORT_APPROVED.filter((kind) => withImage.has(kind)), ["image-callouts"]);
    for (const kind of REPORT_APPROVED) {
      assert.deepEqual(
        await reportBinding(dropRoot(t, kind)),
        [
          `the schema (REPORT_KINDS) has extra ${kind}`,
          ...(SHARED.has(kind) ? [] : [`the registry has extra ${kind}`]),
          `the JSON Schema (report.schema.json) has extra ${kind}`,
          ...(withImage.has(kind) ? [] : [`examples/report/script.json has extra ${kind}`]),
        ],
        kind,
      );
    }
  }],
];

const ROWS = { explainer: EXPLAINER_ROW, report: REPORT_ROW };

test("the preset table holds exactly the explainer and the report, as the fixture states them", () => {
  assert.deepEqual(PRESETS, {
    explainer: { idPrefix: "", themeId: "theme", requiredKinds: ["hook", "summary", "end-card"], themeCandidates: ["light"] },
    report: { idPrefix: "report:", themeId: "report:theme", requiredKinds: ["cover", "summary", "end-card"], themeCandidates: ["report-light"] },
  });
});

test("the gate has one row per preset of the table, and the catalog one list per preset", () => {
  assert.deepEqual(Object.keys(ROWS), Object.keys(PRESETS));
  assert.deepEqual(Object.keys(catalogs), Object.keys(PRESETS));
  assert.equal(catalogs.explainer, candidates);
  assert.deepEqual(catalogs.report.map(({ id, kind }) => [id, kind]), [
    ["cover", "cover"],
    ["kpi-grid", "kpi-grid"],
    ["target-progress", "target-progress"],
    ["share", "share"],
    ["trend", "trend"],
    ["ranking", "ranking"],
    ["table", "table"],
    ["key-number", "key-number"],
    ["chart", "chart"],
    ["comparison", "comparison"],
    ["concept-card", "concept-card"],
    ["process-steps", "process-steps"],
    ["timeline", "timeline"],
    ["image-callouts", "image-callouts"],
    ["summary", "summary"],
    ["end-card", "end-card"],
  ]);
});

test("the newest export binds per preset: a newer report export leaves the explainer row on its own newest export", (t) => {
  const root = twoPresetRoot(t);
  const explainer = newestBinding(root, "explainer");
  assert.equal(explainer.name, "2026-11-21-explainer.json");
  assert.deepEqual(explainer.actual, explainer.expected);
  assert.deepEqual(explainer.actual, [["hook", "approve"]]);
  const report = newestBinding(root, "report");
  assert.equal(report.name, "2026-11-22-report.json");
  assert.deepEqual(report.actual, [["report:cover", "approve"]]);
  assert.deepEqual(report.actual, report.expected);
});

// The registry import binding (issue #966): for every report candidate, the
// identifier the registry entry of its kind resolves to, through the map it
// names, is the identifier of the report map's entry, so a report renders
// exactly the component the report gallery showed.
test("registry import binding: every report candidate's registry entry resolves to the report map's identifier", () => {
  const maps = componentMaps();
  assert.deepEqual(Object.keys(maps), ["explainer", "report"]);
  assert.deepEqual(
    Object.entries(maps.explainer),
    candidates.map(({ id }) => [id, maps.explainer[id]]),
  );
  const ids = catalogs.report.map(({ id }) => id);
  assert.deepEqual(ids, [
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
  assert.deepEqual(Object.keys(maps.report), ids);
  const entries = registryTargets();
  for (const { id, kind } of catalogs.report) {
    const target = TARGET.exec(entries.get(kind) ?? "");
    assert.ok(target, `the registry has no components.<preset>['<id>'] entry for ${kind}: ${entries.get(kind)}`);
    const [, map, key] = target;
    assert.ok(Object.hasOwn(maps, map) && Object.hasOwn(maps[map], key), `${kind}: components.${map}['${key}'] is not in components.tsx`);
    assert.equal(maps[map][key], maps.report[id], `${kind}: the registry gives ${maps[map][key]}, the report gallery ${maps.report[id]}`);
  }
});

test("the kit's themes are the union, over presets, of each preset's pick, or its candidates while it has none", () => {
  const { presets } = loadApprovals(TEMPLATE);
  const union = [];
  for (const [preset, { themeCandidates }] of Object.entries(PRESETS)) {
    const pick = presets[preset].theme;
    for (const name of pick === null ? themeCandidates : [pick]) if (!union.includes(name)) union.push(name);
  }
  assert.deepEqual(Object.keys(themes), union);
});

// Issue #963: the report kinds validateScript admits are the approved
// candidates, and approving any implies a picked report theme, so
// Explainer.tsx's themeFor("report") cannot throw on a validated report.
test("the gate binds REPORT_KINDS to the report approvals, and a non-empty set to a report theme", async () => {
  const { REPORT_CANDIDATES, REPORT_KINDS } = await import("../bin/script-schema.mjs");
  const approved = approvedOf("report");
  assert.deepEqual(REPORT_KINDS, REPORT_CANDIDATES.filter((kind) => approved.includes(kind)));
  if (REPORT_KINDS.length > 0) assert.doesNotThrow(() => themeFor("report"));
});

for (const preset of Object.keys(PRESETS)) {
  for (const [title, run] of ROWS[preset] ?? []) test(`${preset}: ${title}`, run);
}

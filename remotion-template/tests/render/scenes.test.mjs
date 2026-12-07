// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The scene components of tasks 4.2–4.4 in a real headless shell. Runs only
// inside the workspace image, from a project root whose node_modules link
// reaches /opt/remotion-template/node_modules, one test file after another:
//   node --test --test-concurrency=1 "tests/render/*.test.mjs"
// CI's tests/*.test.mjs glob does not match this file.
//
// Everything runs in a scratch copy of the template with no public/, so the
// samples' image comes from the tracked gallery/public. Four independent
// steps, each started by the first test that needs it, so one can run alone
// through --test-name-pattern:
//   - probe: one probe() over every catalog sample in the kit's one theme,
//     light (task 4.6), through the gallery entry's KitProbe;
//   - eight-point probe: one probe() through the kit entry, as kit check's
//     probe stage runs it, of a line chart with 8 points and the label
//     甲ABCD乙 (task 4.7);
//   - settled: in light, each sample stilled at its entrance end and on its
//     last frame;
//   - gallery: gallery({out}) on the tracked catalog;
//   - report probe (task 4.2): one probe() over every sample of the report
//     catalog (cover, key-number, summary and end-card, and batch B's
//     kpi-grid, target-progress and share since task 4.3) in each report
//     theme candidate, through the gallery entry's KitProbe with preset
//     report;
//   - report stills (task 4.3): batch B's edge samples in report-light,
//     stilled on their last frame through the gallery entry;
//   - batch C stills (task 4.4): trend, ranking and chart samples in
//     report-light, stilled on their last frame through the gallery entry.
//   - batch D still (task 4.5): the table's max sample in report-light,
//     stilled on its last frame through the gallery entry.
// Batch E (task 4.6) adds the reused comparison, concept-card,
// process-steps, timeline and image-callouts samples to the report probe.
// The explainer cases are unchanged.
// Expected values come from the fixture: the caption band's top (930), the
// boxes of src/kit/scenes/boxes.ts, the samples' text fields (a number as
// formatCount of src/kit/text.ts gives it), 45 clips and 135 key frames, the
// centre colour of gallery/public/images/sample.png within ±6 per channel,
// and, for image-callouts, the geometry of src/kit/scenes/callout-zoom.ts
// with sample.png's natural 1280×960.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundle } from "@remotion/bundler";
import { openBrowser, renderStill, selectComposition } from "@remotion/renderer";
import { probe, probeFrames, violations } from "../../bin/probe.mjs";
import { ENTRANCE_FRAMES } from "../../bin/scene-timing.mjs";
import { contentSchema } from "../../bin/script-schema.mjs";
import { candidates, catalogs } from "../../src/kit/gallery/catalog.ts";
import { PRESETS } from "../../src/kit/presets.ts";
import { captionBand } from "../../src/kit/render/captions.ts";
import { IMAGE_BOX, TEXT_BOX } from "../../src/kit/scenes/boxes.ts";
import { calloutZoom, project, scaleAt } from "../../src/kit/scenes/callout-zoom.ts";
import { formatCount, wrapLines } from "../../src/kit/text.ts";
import { themes } from "../../src/kit/theme.ts";
import { CHANNEL_TOLERANCE, nearHex, rgb, strokes } from "./pixels.mjs";

const TEMPLATE = fileURLToPath(new URL("../..", import.meta.url));
const THEMES = ["light"];
const ROLES = ["entrance-end", "midpoint", "pre-exit"];
const BAND_TOP = captionBand(themes.light).top;
// The probe's own box tolerances (task 3.7, amended): 0.5 px across, 1 px down.
const TOLERANCE = { x: 0.5, y: 1 };
const CLIPS = 45;
const KEY_FRAMES = 135;
const SAMPLE_IMAGE = { path: join(TEMPLATE, "gallery", "public", "images", "sample.png"), x: 640, y: 480, width: 1280, height: 960 };
// The image-callouts kind: its image panel zooms across the whole scene and
// its markers track the zoom.
const CALLOUTS = "image-callouts";
// A marker's glyph box centre may lie this far from its expected point.
const MARKER_TOLERANCE = 2;
const PANEL_CENTRE = { x: IMAGE_BOX.panel.left + IMAGE_BOX.panel.width / 2, y: IMAGE_BOX.panel.top + IMAGE_BOX.panel.height / 2 };

// Every (candidate, sample) of the tracked catalog, with its probe facts.
const SAMPLES = candidates.flatMap((c) =>
  c.samples.map((s) => ({ candidate: c.id, kind: c.kind, sample: s.id, entranceFrames: c.entranceFrames, durationInFrames: s.timing.durationInFrames, content: s.content, image: s.image })),
);
const itemId = (s, theme) => `${s.candidate}--${s.sample}--${theme}`;
const ITEMS = THEMES.flatMap((theme) => SAMPLES.map((s) => ({ ...s, theme, id: itemId(s, theme) })));
const byId = new Map(ITEMS.map((item) => [item.id, item]));

const timings = {};
let root;

async function step(name, run) {
  const started = Date.now();
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  } finally {
    timings[name] = Date.now() - started;
  }
}

// A step that runs once, when a test first asks for it.
function once(name, run) {
  let started = null;
  return async () => {
    started ??= step(name, run);
    const outcome = await started;
    if (outcome.error) throw outcome.error;
    return outcome.value;
  };
}

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "scenes-render-")));
  for (const part of ["src", "bin", "gallery"]) cpSync(join(TEMPLATE, part), join(root, part), { recursive: true });
  for (const name of ["package.json", "tsconfig.json", "remotion.config.ts"]) copyFileSync(join(TEMPLATE, name), join(root, name));
  symlinkSync(realpathSync(join(TEMPLATE, "node_modules")), join(root, "node_modules"));
  assert.equal(existsSync(join(root, "public")), false, "the scratch project has no public/");
});

after(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

const ENTRY = () => join(root, "src", "kit", "gallery", "entry.tsx");
const GALLERY_PUBLIC = () => join(root, "gallery", "public");

const probed = once("probe", () => {
  assert.ok(ITEMS.length > 0, "the catalog lists no candidate");
  const targets = ITEMS.map((item) => ({
    id: item.id,
    scene: "gallery-sample",
    props: { candidate: item.candidate, sample: item.sample, theme: item.theme },
    durationInFrames: item.durationInFrames,
    entranceFrames: item.entranceFrames,
    exitFrame: item.durationInFrames,
  }));
  return probe({ entryPoint: ENTRY(), targets, publicDir: GALLERY_PUBLIC() });
});

// The text fields of a sample's content: every string under it, depth-first
// through lists and objects (batch 4.3's steps, events and sides nest),
// skipping null (a table's empty cell, task 4.5, which draws a Mark).
const stringsOf = (value) =>
  value === null ? [] : typeof value === "string" ? [value] : (Array.isArray(value) ? value : Object.values(value)).flatMap(stringsOf);

// The marked values of a sample of `kind`: the depth-first walk for the ten
// earlier kinds; for batch 4.4's, each drawn field, a number as formatCount
// gives it. Nothing for a chart's type or a callout's x and y.
const present = (value) => (value === undefined ? [] : [value]);
const fieldValues = (kind, content) => {
  if (kind === "key-number") return [formatCount(content.value), ...present(content.unit), content.label];
  if (kind === "chart") return [content.title, ...present(content.unit), ...content.points.flatMap((p) => [p.label, formatCount(p.value)])];
  if (kind === CALLOUTS) return content.callouts.map((c) => c.label);
  return stringsOf(content);
};

const isInside = (path, ancestor) => path === ancestor || path.startsWith(`${ancestor}>`);

function inside(glyph, box) {
  return (
    glyph.x >= box.left - TOLERANCE.x &&
    glyph.x + glyph.width <= box.left + box.width + TOLERANCE.x &&
    glyph.y >= box.top - TOLERANCE.y &&
    glyph.y + glyph.height <= box.top + box.height + TOLERANCE.y
  );
}

test("probe: every frame of every sample keeps every probe rule in its own theme", async () => {
  const result = await probed();
  assert.equal(result.frames.length, ITEMS.length * ROLES.length);
  for (const theme of THEMES) {
    const own = violations(result, themes[theme]).filter((v) => byId.get(v.target).theme === theme);
    assert.deepEqual(own, [], theme);
  }
});

test("probe: every text record's glyph box ends at or above the caption band", async () => {
  for (const frame of (await probed()).frames) {
    assert.ok(frame.texts.length > 0, `${frame.target} ${frame.role}: no text`);
    for (const record of frame.texts) {
      const end = record.glyphBox.y + record.glyphBox.height;
      assert.ok(end <= BAND_TOP, `${frame.target} ${frame.role} ${record.path} "${record.text}" ends at ${end}`);
    }
  }
});

test("probe: every marked text lies inside its sample's text box (IMAGE_BOX.text with an image, else TEXT_BOX)", async () => {
  for (const frame of (await probed()).frames) {
    const item = byId.get(frame.target);
    const box = item.image === null ? TEXT_BOX : IMAGE_BOX.text;
    for (const mark of frame.marked) {
      const records = frame.texts.filter((record) => isInside(record.path, mark.path));
      assert.ok(records.length > 0, `${frame.target} ${frame.role}: "${mark.input}" has no text record`);
      for (const record of records) {
        assert.ok(inside(record.glyphBox, box), `${frame.target} ${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside ${JSON.stringify(box)}`);
      }
    }
  }
});

test("probe: at the entrance end the marked inputs are exactly the sample's text field values", async () => {
  const entranceEnds = (await probed()).frames.filter((frame) => frame.role === "entrance-end");
  assert.equal(entranceEnds.length, ITEMS.length);
  for (const frame of entranceEnds) {
    const item = byId.get(frame.target);
    assert.equal(frame.frame, item.entranceFrames, `${frame.target}: entrance-end frame`);
    assert.deepEqual(
      frame.marked.map(({ input }) => input).sort(),
      fieldValues(item.kind, item.content).sort(),
      frame.target,
    );
  }
});

test("probe: the spec's number scenario at the entrance end, key-number wan, yi and min marking 1.2万, 1.2亿 and 9999", async () => {
  const frames = (await probed()).frames.filter((frame) => frame.role === "entrance-end");
  for (const theme of THEMES) {
    for (const [sample, shown] of [["wan", "1.2万"], ["yi", "1.2亿"], ["min", "9999"]]) {
      const id = itemId({ candidate: "key-number", sample }, theme);
      const frame = frames.find((f) => f.target === id);
      assert.ok(frame, `${id}: no entrance-end frame`);
      const inputs = frame.marked.map(({ input }) => input);
      assert.ok(inputs.includes(shown), `${id}: ${JSON.stringify(inputs)} lacks ${shown}`);
    }
  }
});

test("probe: no text record of any chart frame lies inside an svg element", async () => {
  const frames = (await probed()).frames.filter((frame) => byId.get(frame.target).kind === "chart");
  assert.ok(frames.length > 0, "no chart frame");
  for (const frame of frames) {
    for (const record of frame.texts) {
      assert.ok(!/(^|>)svg:/.test(record.path), `${frame.target} ${frame.role}: "${record.text}" at ${record.path} is inside an svg`);
    }
  }
});

// The callout zoom of an image-callouts item, with sample.png's natural size.
const zoomOf = (item) => calloutZoom({ width: SAMPLE_IMAGE.width, height: SAMPLE_IMAGE.height }, item.content.callouts);

test("probe: in every image-callouts frame, marker i + 1 is unmarked, unscaled and unclipped text in the panel, centred within 2 px of F + s(f)·(P_i − F)", async () => {
  const frames = (await probed()).frames.filter((frame) => byId.get(frame.target).kind === CALLOUTS);
  assert.equal(frames.length, ROLES.length * candidates.find((c) => c.kind === CALLOUTS).samples.length);
  for (const frame of frames) {
    const item = byId.get(frame.target);
    const { focus, points, end } = zoomOf(item);
    const s = scaleAt(end, frame.frame, item.durationInFrames);
    const unmarked = frame.texts.filter((record) => !frame.marked.some((mark) => isInside(record.path, mark.path)));
    for (const [i, p] of points.entries()) {
      const at = project(focus, p, s);
      const label = `${frame.target} ${frame.role} frame ${frame.frame} marker ${i + 1}`;
      const found = unmarked.filter((record) => {
        const g = record.glyphBox;
        const centre = { x: g.x + g.width / 2, y: g.y + g.height / 2 };
        return record.text === String(i + 1) && inside(g, IMAGE_BOX.panel) && Math.hypot(centre.x - at.x, centre.y - at.y) <= MARKER_TOLERANCE;
      });
      assert.equal(found.length, 1, `${label}: no unmarked "${i + 1}" in the panel within ${MARKER_TOLERANCE} px of ${JSON.stringify(at)}`);
      assert.equal(found[0].scale, 1, `${label}: scale ${found[0].scale}`);
      assert.deepEqual(found[0].clippedBy, [], `${label}: clipped`);
    }
  }
});

// --- the eight-point line chart -----------------------------------------------

// The line-max sample with the label 甲ABCD乙 on its first point, the other
// labels and values unchanged. At 8 points a line label has maxWidth 4, so
// it wraps to three lines.
const EIGHT_LABEL = "甲ABCD乙";
const EIGHT_LINES = ["甲", "ABCD", "乙"];
const LINE_MAX = candidates.find((c) => c.kind === "chart").samples.find((s) => s.id === "line-max");
const EIGHT = {
  ...LINE_MAX.content,
  points: LINE_MAX.content.points.map((point, i) => (i === 0 ? { ...point, label: EIGHT_LABEL } : point)),
};
const EIGHT_ID = "chart-line-8-points";

const eightProbed = once("eight-point probe", () => {
  assert.equal(EIGHT.type, "line");
  assert.equal(EIGHT.points.length, 8);
  assert.equal(contentSchema("chart").safeParse(EIGHT).success, true, "the eight-point content is schema-valid");
  const target = {
    id: EIGHT_ID,
    scene: "chart",
    props: { content: EIGHT, image: null, timing: LINE_MAX.timing, theme: themes.light },
    durationInFrames: LINE_MAX.timing.durationInFrames,
    entranceFrames: ENTRANCE_FRAMES.chart,
    exitFrame: LINE_MAX.timing.durationInFrames,
  };
  return probe({ entryPoint: join(root, "src", "kit", "index.ts"), targets: [target], publicDir: GALLERY_PUBLIC() });
});

test("eight-point probe: the 甲ABCD乙 line chart keeps every probe rule", async (t) => {
  const result = await eightProbed();
  assert.deepEqual(result.frames.map((frame) => frame.role), ROLES);
  const found = violations(result, themes.light);
  t.diagnostic(`violations: ${JSON.stringify(found)}`);
  assert.deepEqual(found, []);
});

test("eight-point probe: every text ends at or above the caption band and every marked text lies inside TEXT_BOX", async (t) => {
  for (const frame of (await eightProbed()).frames) {
    assert.ok(frame.texts.length > 0, `${frame.role}: no text`);
    const lowest = Math.max(...frame.texts.map((record) => record.glyphBox.y + record.glyphBox.height));
    t.diagnostic(`${frame.role} (frame ${frame.frame}): lowest text end ${lowest}, band top ${BAND_TOP}`);
    assert.ok(lowest <= BAND_TOP, `${frame.role}: a text ends at ${lowest}, below the band's top ${BAND_TOP}`);
    assert.ok(frame.marked.length > 0, `${frame.role}: no marked text`);
    const boxes = [];
    for (const mark of frame.marked) {
      const records = frame.texts.filter((record) => isInside(record.path, mark.path));
      assert.ok(records.length > 0, `${frame.role}: "${mark.input}" has no text record`);
      for (const record of records) {
        boxes.push(record.glyphBox);
        assert.ok(inside(record.glyphBox, TEXT_BOX), `${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside ${JSON.stringify(TEXT_BOX)}`);
      }
    }
    const left = Math.min(...boxes.map((b) => b.x));
    const top = Math.min(...boxes.map((b) => b.y));
    const right = Math.max(...boxes.map((b) => b.x + b.width));
    const bottom = Math.max(...boxes.map((b) => b.y + b.height));
    t.diagnostic(`${frame.role}: ${boxes.length} marked records span x ${left}–${right}, y ${top}–${bottom}; TEXT_BOX ${JSON.stringify(TEXT_BOX)}`);
  }
});

test("eight-point probe: the 甲ABCD乙 label is drawn on 3 lines in every probed frame", async (t) => {
  assert.deepEqual(wrapLines(EIGHT_LABEL, 4), EIGHT_LINES);
  for (const frame of (await eightProbed()).frames) {
    const marks = frame.marked.filter((mark) => mark.input === EIGHT_LABEL);
    assert.equal(marks.length, 1, `${frame.role}: ${marks.length} marks for ${EIGHT_LABEL}`);
    const lines = frame.texts.filter((record) => isInside(record.path, marks[0].path)).flatMap((record) => record.lines);
    t.diagnostic(`${frame.role} (frame ${frame.frame}): ${JSON.stringify(lines)}`);
    assert.deepEqual(lines, EIGHT_LINES, frame.role);
  }
});

// --- settled ------------------------------------------------------------------

// Outside IMAGE_BOX.panel: the four strips around it, as ffmpeg crops
// (width:height:x:y).
const PANEL = IMAGE_BOX.panel;
const AROUND_PANEL = [
  `1920:${PANEL.top}:0:0`,
  `1920:${1080 - PANEL.top - PANEL.height}:0:${PANEL.top + PANEL.height}`,
  `${PANEL.left}:${PANEL.height}:0:${PANEL.top}`,
  `${1920 - PANEL.left - PANEL.width}:${PANEL.height}:${PANEL.left + PANEL.width}:${PANEL.top}`,
];

const stills = once("settled stills", async () => {
  assert.ok(SAMPLES.length > 0, "the catalog lists no candidate");
  const serveUrl = await bundle({ entryPoint: ENTRY(), outDir: join(root, "bundles", "settled"), enableCaching: false, publicDir: GALLERY_PUBLIC(), symlinkPublicDir: true });
  const out = join(root, "stills");
  mkdirSync(out);
  const browser = await openBrowser("chrome");
  try {
    const pairs = [];
    for (const s of SAMPLES) {
      const inputProps = { candidate: s.candidate, sample: s.sample, theme: "light" };
      const composition = await selectComposition({ serveUrl, id: "KitGallerySample", inputProps, puppeteerInstance: browser, logLevel: "error" });
      const paths = [];
      for (const frame of [s.entranceFrames, s.durationInFrames - 1]) {
        const output = join(out, `${itemId(s, "light")}--${frame}.png`);
        await renderStill({ composition, serveUrl, output, frame, inputProps, puppeteerInstance: browser, logLevel: "error" });
        paths.push(output);
      }
      pairs.push({ id: itemId(s, "light"), kind: s.kind, paths });
    }
    return pairs;
  } finally {
    await browser.close({ silent: true });
  }
});

test("settled: in light, every sample's still at its entrance end equals its last frame byte for byte (image-callouts outside its zooming panel)", async () => {
  const pairs = await stills();
  assert.equal(pairs.length, SAMPLES.length);
  for (const { id, kind, paths } of pairs) {
    if (kind === CALLOUTS) {
      for (const crop of AROUND_PANEL) {
        const [entranceEnd, last] = paths.map((path) => rgb(path, crop));
        const [w, h] = crop.split(":").map(Number);
        assert.equal(entranceEnd.length, w * h * 3, `${id} ${crop}`);
        assert.ok(entranceEnd.equals(last), `${id}: outside the panel (${crop}) the entrance-end still differs from the last frame`);
      }
      continue;
    }
    const [entranceEnd, last] = paths.map((path) => rgb(path));
    assert.equal(entranceEnd.length, 1920 * 1080 * 3, id);
    assert.ok(entranceEnd.equals(last), `${id}: the entrance-end still differs from the last frame`);
  }
});

// --- the gallery --------------------------------------------------------------

const galleryRun = once("gallery", async () => {
  const { gallery } = await import(pathToFileURL(join(root, "bin", "gallery.mjs")).href);
  return gallery({ out: join(root, "gallery-out") });
});

const pixel = (path, x, y) => [...rgb(path, `1:1:${x}:${y}`)];

test("gallery: the tracked catalog gives 45 clips, 135 key frames and no violation on any item", async () => {
  const { out, items } = await galleryRun();
  assert.equal(items, CLIPS);
  assert.equal(readdirSync(join(out, "clips")).length, CLIPS);
  assert.equal(readdirSync(join(out, "frames")).length, KEY_FRAMES);
  const data = JSON.parse(readFileSync(join(out, "gallery.json"), "utf8"));
  assert.equal(data.items.length, CLIPS);
  for (const item of data.items) assert.deepEqual(item.violations, [], item.id);
});

// The sample pairs whose image sample shows sample.png at the panel's centre
// and whose plain sample does not: image against max, and for the chart
// also line-image against line-max. image-callouts has its own check.
const imagePairs = (c) => (c.kind === "chart" ? [["image", "max"], ["line-image", "line-max"]] : [["image", "max"]]);

test("gallery: each candidate's image sample shows sample.png's centre at the panel's centre, and its max sample does not (the chart's line samples too)", async () => {
  assert.ok(candidates.length > 0, "the catalog lists no candidate");
  const { out } = await galleryRun();
  const expected = pixel(SAMPLE_IMAGE.path, SAMPLE_IMAGE.x, SAMPLE_IMAGE.y);
  const near = (actual) => actual.every((channel, i) => Math.abs(channel - expected[i]) <= CHANNEL_TOLERANCE);
  for (const c of candidates.filter((c) => c.kind !== CALLOUTS)) {
    for (const [withImage, plain] of imagePairs(c)) {
      const shown = pixel(join(out, "frames", `${c.id}--${withImage}--light--entrance-end.png`), PANEL_CENTRE.x, PANEL_CENTRE.y);
      assert.ok(near(shown), `${c.id} ${withImage}: ${JSON.stringify(shown)} is not sample.png's ${JSON.stringify(expected)}`);
      const other = pixel(join(out, "frames", `${c.id}--${plain}--light--entrance-end.png`), PANEL_CENTRE.x, PANEL_CENTRE.y);
      assert.ok(!near(other), `${c.id} ${plain}: ${JSON.stringify(other)} matches sample.png's ${JSON.stringify(expected)}`);
    }
  }
});

test("gallery: in each image-callouts key frame (light), sample.png's centre shows at the projected image centre F + s(f)·(C − F)", async () => {
  const c = candidates.find((c) => c.kind === CALLOUTS);
  assert.ok(c, "the catalog has no image-callouts candidate");
  const { out } = await galleryRun();
  const expected = pixel(SAMPLE_IMAGE.path, SAMPLE_IMAGE.x, SAMPLE_IMAGE.y);
  const near = (actual) => actual.every((channel, i) => Math.abs(channel - expected[i]) <= CHANNEL_TOLERANCE);
  for (const s of c.samples) {
    const item = byId.get(itemId({ candidate: c.id, sample: s.id }, "light"));
    const { picture, focus, end } = zoomOf(item);
    const centre = { x: picture.left + picture.width / 2, y: picture.top + picture.height / 2 };
    for (const { role, frame } of probeFrames({ durationInFrames: item.durationInFrames, entranceFrames: item.entranceFrames, exitFrame: item.durationInFrames })) {
      const at = project(focus, centre, scaleAt(end, frame, item.durationInFrames));
      const shown = pixel(join(out, "frames", `${item.id}--${role}.png`), Math.round(at.x), Math.round(at.y));
      assert.ok(near(shown), `${item.id} ${role} (frame ${frame}) at ${JSON.stringify(at)}: ${JSON.stringify(shown)} is not sample.png's ${JSON.stringify(expected)}`);
    }
  }
});

// --- the report catalog in the report themes (task 4.2) -------------------------

const REPORT_THEMES = PRESETS.report.themeCandidates;
const REPORT_ITEMS = REPORT_THEMES.flatMap((theme) =>
  catalogs.report.flatMap((c) =>
    c.samples.map((s) => ({
      candidate: c.id,
      kind: c.kind,
      sample: s.id,
      entranceFrames: c.entranceFrames,
      durationInFrames: s.timing.durationInFrames,
      content: s.content,
      image: s.image,
      theme,
      id: `report--${itemId({ candidate: c.id, sample: s.id }, theme)}`,
    })),
  ),
);
const reportById = new Map(REPORT_ITEMS.map((item) => [item.id, item]));

const reportProbed = once("report probe", () => {
  assert.deepEqual(catalogs.report.map(({ id }) => id), [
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
  assert.deepEqual(REPORT_THEMES, ["report-light"], `report theme candidates: ${JSON.stringify(REPORT_THEMES)}`);
  const targets = REPORT_ITEMS.map((item) => ({
    id: item.id,
    scene: "gallery-sample",
    props: { preset: "report", candidate: item.candidate, sample: item.sample, theme: item.theme },
    durationInFrames: item.durationInFrames,
    entranceFrames: item.entranceFrames,
    exitFrame: item.durationInFrames,
  }));
  return probe({ entryPoint: ENTRY(), targets, publicDir: GALLERY_PUBLIC() });
});

test("report probe: every frame of every report sample keeps every probe rule in its own report theme", async () => {
  const result = await reportProbed();
  assert.equal(result.frames.length, REPORT_ITEMS.length * ROLES.length);
  for (const theme of REPORT_THEMES) {
    const own = violations(result, themes[theme]).filter((v) => reportById.get(v.target).theme === theme);
    assert.deepEqual(own, [], theme);
  }
});

test("report probe: every text ends at or above the caption band, and every marked text lies inside its sample's text box", async () => {
  for (const frame of (await reportProbed()).frames) {
    const item = reportById.get(frame.target);
    const box = item.image === null ? TEXT_BOX : IMAGE_BOX.text;
    assert.ok(frame.texts.length > 0, `${frame.target} ${frame.role}: no text`);
    for (const record of frame.texts) {
      const end = record.glyphBox.y + record.glyphBox.height;
      assert.ok(end <= BAND_TOP, `${frame.target} ${frame.role} ${record.path} "${record.text}" ends at ${end}`);
    }
    for (const mark of frame.marked) {
      const records = frame.texts.filter((record) => isInside(record.path, mark.path));
      assert.ok(records.length > 0, `${frame.target} ${frame.role}: "${mark.input}" has no text record`);
      for (const record of records) {
        assert.ok(inside(record.glyphBox, box), `${frame.target} ${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside ${JSON.stringify(box)}`);
      }
    }
  }
});

test("report probe: at the entrance end the marked inputs are exactly the sample's text fields, a key-number's display among them verbatim", async () => {
  const entranceEnds = (await reportProbed()).frames.filter((frame) => frame.role === "entrance-end");
  assert.equal(entranceEnds.length, REPORT_ITEMS.length);
  for (const frame of entranceEnds) {
    const item = reportById.get(frame.target);
    assert.equal(frame.frame, item.entranceFrames, `${frame.target}: entrance-end frame`);
    // Chart never draws a trend's, ranking's or chart's type (task 4.4).
    const { type, ...drawn } = item.content;
    const fields = CHART_KINDS.includes(item.kind) ? drawn : item.content;
    assert.deepEqual(frame.marked.map(({ input }) => input).sort(), stringsOf(fields).sort(), frame.target);
  }
  const long = entranceEnds.filter((frame) => reportById.get(frame.target).sample === "long");
  assert.equal(long.length, REPORT_THEMES.length);
  for (const frame of long) assert.ok(frame.marked.some(({ input }) => input === "-1234567.8万元"), frame.target);
});

// --- batch E (task 4.6) -------------------------------------------------------------

// The reused text kinds render, unapproved at stage 1, through the gallery
// entry. A callout's marker number is drawn in the image panel but not
// marked (its list badge, outside the panel, draws the same number).
const BATCH_E = ["comparison", "concept-card", "process-steps", "timeline", "image-callouts"];

test("batch E probe: each kind's max, image and min are probed at every role; at the entrance end each marks exactly its text fields, and every image-callouts frame draws each marker number once in the panel, unmarked", async () => {
  const result = await reportProbed();
  const items = REPORT_ITEMS.filter((item) => BATCH_E.includes(item.kind));
  assert.deepEqual(items.map(({ kind, sample }) => `${kind}/${sample}`), BATCH_E.flatMap((kind) => ["max", "image", "min"].map((sample) => `${kind}/${sample}`)));
  for (const item of items) {
    const frames = result.frames.filter((frame) => frame.target === item.id);
    assert.deepEqual(frames.map(({ role }) => role).sort(), [...ROLES].sort(), item.id);
    const entranceEnd = frames.find(({ role }) => role === "entrance-end");
    assert.deepEqual(entranceEnd.marked.map(({ input }) => input).sort(), stringsOf(item.content).sort(), item.id);
    if (item.kind !== CALLOUTS) continue;
    for (const frame of frames) {
      const unmarked = frame.texts.filter((record) => !frame.marked.some((mark) => isInside(record.path, mark.path)));
      item.content.callouts.forEach((_, i) => {
        const marker = String(i + 1);
        const inPanel = unmarked.filter((record) => record.text === marker && inside(record.glyphBox, IMAGE_BOX.panel));
        assert.equal(inPanel.length, 1, `${item.id} ${frame.role}: marker ${marker} in the panel`);
        assert.ok(!frame.marked.some(({ input }) => input === marker), `${item.id} ${frame.role}: marker ${marker} is marked`);
      });
    }
  }
});

// --- batch B (task 4.3) -------------------------------------------------------------

// Batch B's candidates are not registered at stage 1, so they render and
// probe through the gallery entry. Expected values come from the fixture:
// the samples' fields, TEXT_BOX, the tracks (target-progress: TEXT_BOX's
// full width; share: x 624 to 1296) and report-light's brand slots, within
// ±6 per channel.
const REPORT_LIGHT = "report-light";
const reportItem = (candidate, sample) => reportById.get(`report--${itemId({ candidate, sample }, REPORT_LIGHT)}`);
const recordsIn = (frame, input) => {
  const marks = frame.marked.filter((mark) => mark.input === input);
  assert.equal(marks.length, 1, `${frame.target} ${frame.role}: ${marks.length} marks for ${JSON.stringify(input)}`);
  const records = frame.texts.filter((record) => isInside(record.path, marks[0].path));
  assert.ok(records.length > 0, `${frame.target} ${frame.role}: ${JSON.stringify(input)} has no text record`);
  return records;
};
const glyphOf = (frame, input) => {
  const records = recordsIn(frame, input);
  assert.equal(records.length, 1, `${frame.target} ${frame.role}: ${JSON.stringify(input)} has ${records.length} records`);
  return records[0].glyphBox;
};
const preExit = async (item) => {
  const frame = (await reportProbed()).frames.find((f) => f.target === item.id && f.role === "pre-exit");
  assert.ok(frame, `${item.id}: no pre-exit frame`);
  assert.equal(frame.frame, item.durationInFrames - 1, `${item.id}: pre-exit frame`);
  return frame;
};

// Every display, label and percent of a sample, and the title of a share.
const BATCH_B_TEXTS = {
  "kpi-grid": (c) => c.items.flatMap((item) => [item.label, item.display, ...(item.compare ? [item.compare.label, item.compare.display] : [])]),
  "target-progress": (c) => [c.label, c.percent, c.actual.label, c.actual.display, c.target.label, c.target.display],
  share: (c) => [c.title, c.whole.display, ...c.parts.flatMap((part) => [part.label, part.display])],
};

test("batch B probe: at max each kind marks every display, label and percent verbatim on one line, inside TEXT_BOX, with no violation at its three probe frames", async (t) => {
  const result = await reportProbed();
  for (const kind of Object.keys(BATCH_B_TEXTS)) {
    const item = reportItem(kind, "max");
    assert.ok(item, `${kind}/max is not a report item`);
    const frames = result.frames.filter((frame) => frame.target === item.id);
    assert.equal(frames.length, ROLES.length, item.id);
    const found = violations({ ...result, frames }, themes[REPORT_LIGHT]);
    t.diagnostic(`${item.id} violations: ${JSON.stringify(found)}`);
    assert.deepEqual(found, [], item.id);
    const texts = BATCH_B_TEXTS[kind](item.content);
    for (const frame of frames) {
      assert.deepEqual(frame.marked.map(({ input }) => input).sort(), [...texts].sort(), `${item.id} ${frame.role}`);
      for (const text of texts) {
        const records = recordsIn(frame, text);
        assert.deepEqual(records.flatMap((record) => record.lines), [text], `${item.id} ${frame.role}: ${text} on one line`);
        for (const record of records) {
          assert.ok(inside(record.glyphBox, TEXT_BOX), `${item.id} ${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside TEXT_BOX`);
        }
      }
    }
  }
});

const EDGES = [
  ["target-progress", ["over", "zero", "negative"]],
  ["share", ["over-whole", "whole-zero", "whole-negative"]],
];

const reportStills = once("report stills", async () => {
  const serveUrl = await bundle({ entryPoint: ENTRY(), outDir: join(root, "bundles", "report-stills"), enableCaching: false, publicDir: GALLERY_PUBLIC(), symlinkPublicDir: true });
  const out = join(root, "report-stills");
  mkdirSync(out);
  const browser = await openBrowser("chrome");
  try {
    const paths = {};
    for (const [candidate, samples] of EDGES) {
      for (const sample of samples) {
        const item = reportItem(candidate, sample);
        const inputProps = { preset: "report", candidate, sample, theme: REPORT_LIGHT };
        const composition = await selectComposition({ serveUrl, id: "KitGallerySample", inputProps, puppeteerInstance: browser, logLevel: "error" });
        const output = join(out, `${item.id}.png`);
        await renderStill({ composition, serveUrl, output, frame: item.durationInFrames - 1, inputProps, puppeteerInstance: browser, logLevel: "error" });
        paths[item.id] = output;
      }
    }
    return paths;
  } finally {
    await browser.close({ silent: true });
  }
});

test("batch B stills: target-progress over, zero and negative mark their percent verbatim; on the track's y, over fills to x 1820 and zero and negative leave x 100 empty", async () => {
  const { accent, surface2 } = themes[REPORT_LIGHT].brand;
  const stillPaths = await reportStills();
  for (const [sample, x, colour] of [["over", 1820, accent], ["zero", 100, surface2], ["negative", 100, surface2]]) {
    const item = reportItem("target-progress", sample);
    const frame = await preExit(item);
    const { percent, actual } = item.content;
    if (sample === "over") assert.equal(percent, "106.4%");
    const mark = frame.marked.find((m) => m.input === percent);
    assert.ok(mark, `${item.id}: ${percent} is not marked`);
    assert.equal(mark.rendered, percent, `${item.id}: rendered`);
    // The track's y: halfway between the percent's glyph bottom and the
    // actual label's glyph top.
    const above = glyphOf(frame, percent);
    const below = glyphOf(frame, actual.label);
    const y = Math.round((above.y + above.height + below.y) / 2);
    const shown = pixel(stillPaths[item.id], x, y);
    assert.ok(nearHex(shown, colour), `${item.id}: (${x}, ${y}) is ${JSON.stringify(shown)}, not ${colour}`);
  }
});

test("batch B stills: share over-whole, whole-zero and whole-negative stay inside TEXT_BOX without violation; an over-whole part fills to its track's end, an empty whole fills nothing", async (t) => {
  const { accent, surface2 } = themes[REPORT_LIGHT].brand;
  const stillPaths = await reportStills();
  const result = await reportProbed();
  for (const sample of ["over-whole", "whole-zero", "whole-negative"]) {
    const item = reportItem("share", sample);
    const frames = result.frames.filter((frame) => frame.target === item.id);
    const found = violations({ ...result, frames }, themes[REPORT_LIGHT]);
    t.diagnostic(`${item.id} violations: ${JSON.stringify(found)}`);
    assert.deepEqual(found, [], item.id);
    for (const frame of frames) {
      for (const record of frame.texts) {
        assert.ok(inside(record.glyphBox, TEXT_BOX), `${item.id} ${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside TEXT_BOX`);
      }
    }
    const last = await preExit(item);
    const { whole, parts } = item.content;
    for (const part of parts) {
      const g = glyphOf(last, part.label);
      const y = Math.round(g.y + g.height / 2);
      const at = (x) => pixel(stillPaths[item.id], x, y);
      if (sample === "over-whole") {
        if (part.value <= whole.value) continue;
        assert.ok(nearHex(at(1292), accent), `${item.id} ${part.label}: (1292, ${y}) is ${JSON.stringify(at(1292))}, not ${accent}`);
        assert.ok(!nearHex(at(1300), accent), `${item.id} ${part.label}: (1300, ${y}) is ${JSON.stringify(at(1300))}, the accent`);
      } else {
        assert.ok(nearHex(at(628), surface2), `${item.id} ${part.label}: (628, ${y}) is ${JSON.stringify(at(628))}, not ${surface2}`);
      }
    }
  }
});

// --- batch C (task 4.4) -------------------------------------------------------------

// trend, ranking and the report chart render through Chart and, unregistered
// at stage 1, through the gallery entry. Expected values come from the
// fixture: the samples' fields, TEXT_BOX, the report bar layout without an
// image (label box (6 + 2) × 48 = 384, gap 24, value box (12 + 2) × 48 =
// 672, so the track runs from x 504 to x 1128) and report-light's brand
// slots, within ±6 per channel.
const CHART_KINDS = ["trend", "ranking", "chart"];
const TRACK = { start: 504, end: 1128 };
const BATCH_C_MAX = [
  ["trend", "bar-max"],
  ["trend", "line-max"],
  ["trend", "line-6"],
  ["ranking", "max"],
  ["chart", "bar-max"],
  ["chart", "line-max"],
];
const chartTexts = (c) => [c.title, ...c.points.flatMap((point) => [point.label, point.display])];

test("batch C probe: at max each kind marks every label, display and title verbatim on one line, inside TEXT_BOX, with no violation at its three probe frames", async (t) => {
  assert.equal(TEXT_BOX.left + (6 + 2) * 48 + 24, TRACK.start);
  assert.equal(TEXT_BOX.left + TEXT_BOX.width - (12 + 2) * 48 - 24, TRACK.end);
  const result = await reportProbed();
  for (const [kind, sample] of BATCH_C_MAX) {
    const item = reportItem(kind, sample);
    assert.ok(item, `${kind}/${sample} is not a report item`);
    const frames = result.frames.filter((frame) => frame.target === item.id);
    assert.equal(frames.length, ROLES.length, item.id);
    const found = violations({ ...result, frames }, themes[REPORT_LIGHT]);
    t.diagnostic(`${item.id} violations: ${JSON.stringify(found)}`);
    assert.deepEqual(found, [], item.id);
    const texts = chartTexts(item.content);
    for (const frame of frames) {
      assert.deepEqual(frame.marked.map(({ input }) => input).sort(), [...texts].sort(), `${item.id} ${frame.role}`);
      for (const text of texts) {
        const records = recordsIn(frame, text);
        assert.deepEqual(records.flatMap((record) => record.lines), [text], `${item.id} ${frame.role}: ${text} on one line`);
        for (const record of records) {
          assert.ok(inside(record.glyphBox, TEXT_BOX), `${item.id} ${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside TEXT_BOX`);
        }
      }
    }
  }
});

const BATCH_C_STILLS = [
  ["trend", "bar-near"],
  ["trend", "line-max"],
  ["ranking", "near"],
  ["chart", "near"],
  ["chart", "line-max"],
];

const batchCStills = once("batch C stills", async () => {
  const serveUrl = await bundle({ entryPoint: ENTRY(), outDir: join(root, "bundles", "batch-c-stills"), enableCaching: false, publicDir: GALLERY_PUBLIC(), symlinkPublicDir: true });
  const out = join(root, "batch-c-stills");
  mkdirSync(out);
  const browser = await openBrowser("chrome");
  try {
    const paths = {};
    for (const [candidate, sample] of BATCH_C_STILLS) {
      const item = reportItem(candidate, sample);
      const inputProps = { preset: "report", candidate, sample, theme: REPORT_LIGHT };
      const composition = await selectComposition({ serveUrl, id: "KitGallerySample", inputProps, puppeteerInstance: browser, logLevel: "error" });
      const output = join(out, `${item.id}.png`);
      await renderStill({ composition, serveUrl, output, frame: item.durationInFrames - 1, inputProps, puppeteerInstance: browser, logLevel: "error" });
      paths[item.id] = output;
    }
    return paths;
  } finally {
    await browser.close({ silent: true });
  }
});

// The pixel at x on the row of `point`'s label: the centre of its glyph box.
async function onRow(item, point, x) {
  const frame = await preExit(item);
  const g = glyphOf(frame, point.label);
  return pixel((await batchCStills())[item.id], x, Math.round(g.y + g.height / 2));
}

test("batch C stills: bars start at 0, so in ranking near, chart near and trend bar-near the 980 bar is drawn at x 1100 and ends before the track does", async () => {
  const { dim, surface2 } = themes[REPORT_LIGHT].brand;
  for (const [candidate, sample] of [["ranking", "near"], ["chart", "near"], ["trend", "bar-near"]]) {
    const item = reportItem(candidate, sample);
    const point = item.content.points.find((p) => p.value === 980);
    assert.ok(point, `${item.id}: no 980 point`);
    // 980 of 1000 is 611.5 px of the 624-px track: it ends at x 1115.5.
    const drawn = await onRow(item, point, 1100);
    assert.ok(nearHex(drawn, dim), `${item.id} ${point.label}: (1100) is ${JSON.stringify(drawn)}, not ${dim}`);
    const beyond = await onRow(item, point, 1122);
    assert.ok(nearHex(beyond, surface2), `${item.id} ${point.label}: (1122) is ${JSON.stringify(beyond)}, not ${surface2}`);
  }
});

test("batch C stills: a trend highlights its latest point, in bars the 990 bar over the 1000 one and in a line the last value over the largest", async () => {
  const { accent, dim, text } = themes[REPORT_LIGHT].brand;
  const near = reportItem("trend", "bar-near");
  const [latest, largest] = [near.content.points.at(-1), near.content.points.find((p) => p.value === 1000)];
  assert.equal(latest.value, 990);
  const lit = await onRow(near, latest, 1100);
  assert.ok(nearHex(lit, accent), `${near.id} ${latest.label}: (1100) is ${JSON.stringify(lit)}, not ${accent}`);
  const muted = await onRow(near, largest, 1100);
  assert.ok(nearHex(muted, dim), `${near.id} ${largest.label}: (1100) is ${JSON.stringify(muted)}, not ${dim}`);
  const stillPaths = await batchCStills();
  const valueStrokes = async (item, point) => strokes(stillPaths[item.id], glyphOf(await preExit(item), point.display), accent);
  const line = reportItem("trend", "line-max");
  const top = line.content.points.reduce((a, b) => (b.value > a.value ? b : a));
  assert.notEqual(top, line.content.points.at(-1));
  const last = await valueStrokes(line, line.content.points.at(-1));
  assert.ok(last.interior > 0 && nearHex(last.darkest, accent), `${line.id}: the last value is not in the accent: ${JSON.stringify(last)}`);
  const most = await valueStrokes(line, top);
  assert.ok(most.interior === 0 && nearHex(most.darkest, text), `${line.id}: the largest value is not in the text colour: ${JSON.stringify(most)}`);
  // Without a highlight a line highlights no value.
  const chart = reportItem("chart", "line-max");
  for (const point of chart.content.points) {
    const shown = await valueStrokes(chart, point);
    assert.ok(shown.interior === 0 && nearHex(shown.darkest, text), `${chart.id} ${point.display}: ${JSON.stringify(shown)}`);
  }
});

test("batch C probe: a ranking's displays run top to bottom in descending value order", async () => {
  const item = reportItem("ranking", "max");
  const frame = await preExit(item);
  const byValue = [...item.content.points].sort((a, b) => b.value - a.value);
  const tops = byValue.map((point) => glyphOf(frame, point.display).y);
  for (let i = 1; i < tops.length; i++) {
    assert.ok(tops[i] > tops[i - 1], `${item.id}: ${byValue[i].display} at y ${tops[i]} is not below ${byValue[i - 1].display} at ${tops[i - 1]}`);
  }
});

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("batch C probe: in trend and chart line-max no two value glyph boxes overlap, and no two label glyph boxes do", async () => {
  const result = await reportProbed();
  for (const candidate of ["trend", "chart"]) {
    const item = reportItem(candidate, "line-max");
    for (const frame of result.frames.filter((f) => f.target === item.id)) {
      for (const field of ["display", "label"]) {
        const boxes = item.content.points.map((point) => glyphOf(frame, point[field]));
        boxes.forEach((a, i) =>
          boxes.slice(i + 1).forEach((b, j) => assert.ok(!overlaps(a, b), `${item.id} ${frame.role}: ${field} ${i} and ${i + 1 + j} overlap: ${JSON.stringify([a, b])}`)),
        );
      }
    }
  }
});

// --- batch D (task 4.5) -------------------------------------------------------------

// The table renders, unregistered at stage 1, through the gallery entry.
// Expected values come from the fixture: the samples' fields, TEXT_BOX, the
// grid of c + 1 equal columns of 1728 / (c + 1) px from x 96 (the row-label
// column first), and report-light's brand slots, within ±6 per channel.
const TABLE_SAMPLES = [["max", 3], ["two", 2], ["one", 1]];
const EMPTY_CELL = "\u2014";
// The grid's rows, the header row first, each its strings with their
// column index; an empty cell (null) is drawn as a Mark and left out.
const tableRows = (c) => [
  [c.labelHeader, ...c.columns].map((text, j) => ({ text, j })),
  ...c.rows.map((row) => [row.label, ...row.cells].map((text, j) => ({ text, j })).filter(({ text }) => text !== null)),
];

test("batch D probe: at max, two and one the table marks every drawn string verbatim on one line, inside TEXT_BOX and inside its column, with no violation at its three probe frames", async (t) => {
  const result = await reportProbed();
  for (const [sample, c] of TABLE_SAMPLES) {
    const item = reportItem("table", sample);
    assert.ok(item, `table/${sample} is not a report item`);
    assert.equal(item.content.columns.length, c, item.id);
    const w = TEXT_BOX.width / (c + 1);
    const frames = result.frames.filter((frame) => frame.target === item.id);
    assert.equal(frames.length, ROLES.length, item.id);
    const found = violations({ ...result, frames }, themes[REPORT_LIGHT]);
    t.diagnostic(`${item.id} violations: ${JSON.stringify(found)}`);
    assert.deepEqual(found, [], item.id);
    const grid = tableRows(item.content).flat();
    const texts = [item.content.title, ...grid.map(({ text }) => text)];
    const empty = item.content.rows.flatMap((row) => row.cells).filter((cell) => cell === null).length;
    for (const frame of frames) {
      assert.deepEqual(frame.marked.map(({ input }) => input).sort(), [...texts].sort(), `${item.id} ${frame.role}`);
      assert.equal(frame.texts.filter((record) => record.text === EMPTY_CELL).length, empty, `${item.id} ${frame.role}: the empty cells' marks`);
      for (const text of texts) {
        const records = recordsIn(frame, text);
        assert.deepEqual(records.flatMap((record) => record.lines), [text], `${item.id} ${frame.role}: ${text} on one line`);
        for (const record of records) {
          assert.ok(inside(record.glyphBox, TEXT_BOX), `${item.id} ${frame.role}: "${record.text}" at ${JSON.stringify(record.glyphBox)} is outside TEXT_BOX`);
        }
      }
      for (const { text, j } of grid) {
        const g = glyphOf(frame, text);
        const [left, right] = [TEXT_BOX.left + j * w, TEXT_BOX.left + (j + 1) * w];
        assert.ok(g.x >= left - TOLERANCE.x && g.x + g.width <= right + TOLERANCE.x, `${item.id} ${frame.role}: "${text}" at ${JSON.stringify(g)} is outside column ${j}, ${left}–${right}`);
      }
    }
  }
});

test("batch D probe: the table's rows run top to bottom in order, the header row first, and no two rows overlap vertically", async () => {
  for (const [sample] of TABLE_SAMPLES) {
    const item = reportItem("table", sample);
    const frame = await preExit(item);
    const spans = tableRows(item.content).map((row) => {
      const boxes = row.map(({ text }) => glyphOf(frame, text));
      return { top: Math.min(...boxes.map((g) => g.y)), bottom: Math.max(...boxes.map((g) => g.y + g.height)) };
    });
    assert.equal(spans.length, item.content.rows.length + 1, item.id);
    for (let i = 1; i < spans.length; i++) {
      assert.ok(spans[i].top >= spans[i - 1].bottom, `${item.id}: row ${i} at ${JSON.stringify(spans[i])} overlaps or precedes row ${i - 1} at ${JSON.stringify(spans[i - 1])}`);
    }
  }
});

const tableStill = once("batch D still", async () => {
  const serveUrl = await bundle({ entryPoint: ENTRY(), outDir: join(root, "bundles", "batch-d-still"), enableCaching: false, publicDir: GALLERY_PUBLIC(), symlinkPublicDir: true });
  const item = reportItem("table", "max");
  const output = join(root, "batch-d-still.png");
  const browser = await openBrowser("chrome");
  try {
    const inputProps = { preset: "report", candidate: "table", sample: "max", theme: REPORT_LIGHT };
    const composition = await selectComposition({ serveUrl, id: "KitGallerySample", inputProps, puppeteerInstance: browser, logLevel: "error" });
    await renderStill({ composition, serveUrl, output, frame: item.durationInFrames - 1, inputProps, puppeteerInstance: browser, logLevel: "error" });
    return output;
  } finally {
    await browser.close({ silent: true });
  }
});

test("batch D still: at max each column header is drawn in brand.dim and each number cell in brand.text", async () => {
  const { dim, text } = themes[REPORT_LIGHT].brand;
  const item = reportItem("table", "max");
  const frame = await preExit(item);
  const still = await tableStill();
  for (const header of item.content.columns) {
    const shown = strokes(still, glyphOf(frame, header), dim);
    assert.ok(shown.interior > 0 && nearHex(shown.darkest, dim), `${item.id} ${header}: ${JSON.stringify(shown)}`);
  }
  const numbers = item.content.rows.flatMap((row) => row.cells).filter((cell) => cell !== null && /^-?[0-9]+(\.[0-9]+)?%?$/.test(cell));
  assert.ok(numbers.length > 0, `${item.id}: no number cell`);
  for (const cell of numbers) {
    const shown = strokes(still, glyphOf(frame, cell), text);
    assert.ok(shown.interior > 0 && nearHex(shown.darkest, text), `${item.id} ${cell}: ${JSON.stringify(shown)}`);
  }
});

test("timings", (t) => {
  for (const [name, ms] of Object.entries(timings)) t.diagnostic(`${name}: ${ms} ms`);
});

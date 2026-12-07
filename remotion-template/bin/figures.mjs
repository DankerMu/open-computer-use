// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The figures file (task 5.3): /mnt/user-data/files/<name>.figures.json,
// published beside a report's MP4. It lists every data item with its
// source, and per scene in playback order its expanded narration, the data
// items it shows, the table cells it draws and its target-progress percent,
// so the material check can match every figure the video shows to the
// request, an attachment cell or a listed derivation. The cells and the
// percent come from the resolvers the scenes draw through, so the file
// lists what the video shows. Remotion-free, and imports no node:
// built-in.

import { placeholderIds, resolveProgress, resolveSeries } from "./report-data.mjs";
import { LIMITS, contentTexts, playbackWhere, tableGrid } from "./script-schema.mjs";

const VERSION = 1;

const scenesOf = (script) => [script.hook, ...script.chapters.flatMap((chapter) => chapter.scenes), script.summary, script.endCard];

// The item ids a scene's figure fields name, in the order its schema
// declares them; an item-list series or points counts, a table one does not.
function figureIds({ kind, content }) {
  switch (kind) {
    case "key-number":
      return [content.figure];
    case "kpi-grid":
      return content.items.flatMap((entry) => (entry.compare === undefined ? [entry.figure] : [entry.figure, entry.compare]));
    case "target-progress":
      return [content.actual, content.target];
    case "share":
      return [content.whole, ...content.parts];
    case "trend":
    case "ranking":
      return Array.isArray(content.series) ? [...content.series] : [];
    case "chart":
      return Array.isArray(content.points) ? [...content.points] : [];
    default:
      return [];
  }
}

// The ids a scene shows, each once, in order of first appearance: its
// figure fields, the placeholders in those items' raw labels, then those
// in its raw content text and its raw narration.
function sceneItems(scene, labels) {
  const figures = figureIds(scene);
  const ids = [
    ...figures,
    ...figures.flatMap((id) => placeholderIds(labels.get(id))),
    ...contentTexts(scene.kind, scene.content).flatMap(placeholderIds),
    ...scene.narration.flat().flatMap(placeholderIds),
  ];
  return [...new Set(ids)];
}

// The table cells a scene draws, each {table, row, column, display}: a
// table scene's non-empty cells, row by row, then column by column, in
// content order, and a table series' points in series order.
function sceneCells({ kind, content }, items, tables) {
  if (kind === "table") {
    const grid = tableGrid(content, tables);
    return grid.rows.flatMap(({ label, cells }) =>
      cells.flatMap((display, c) => (display === null ? [] : [{ table: content.table, row: label, column: content.columns[c], display }])),
    );
  }
  const series = { trend: content.series, ranking: content.series, chart: content.points }[kind];
  if (series === undefined || Array.isArray(series)) return [];
  const { points } = resolveSeries(series, items, tables, LIMITS.report.content[kind].points);
  return points.map(({ source, display }) => ({ ...source, display }));
}

function sceneProgress({ kind, content }, items) {
  if (kind !== "target-progress") return null;
  return { actual: content.actual, target: content.target, display: resolveProgress(content.actual, content.target, items).display };
}

// The figures file's text for validated, validateScript's ok result for a
// report (script, items and playback), with the tables it validated
// against, the MP4's file name and the hex sha256 of its bytes.
export function figuresText(validated, tables, video, sha256) {
  const { script, items, playback } = validated;
  const labels = new Map(script.data.map((item) => [item.id, item.label]));
  const shown = scenesOf(playback);
  const file = {
    version: VERSION,
    video,
    sha256,
    items: script.data.map(({ id }) => {
      const { label, text, unit, display, source } = items[id];
      return { id, label, text, unit, display, source };
    }),
    scenes: scenesOf(script).map((scene, i) => ({
      where: playbackWhere(playback, i + 1),
      kind: scene.kind,
      narration: shown[i].narration,
      items: sceneItems(scene, labels),
      cells: sceneCells(scene, items, tables),
      progress: sceneProgress(scene, items),
    })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

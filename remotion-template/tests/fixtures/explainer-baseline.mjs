// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The explainer non-regression baseline (issue #963): for each case, the
// full validateScript result and, for a valid script, its block stems, its
// timeline and explainerScenes' output (the probe's input), plus the SHA-256
// of the committed script.schema.json. It imports only modules that exist
// with the same API at OCU e3be359, so the committed golden
// (explainer-baseline.json) is generated there and compared here with the
// current files. The invalid cases edit the render fixture's script.
//
// Regenerate in an e3be359 tree with this file copied in, from its
// remotion-template directory:
// node -e 'import("./tests/fixtures/explainer-baseline.mjs").then((m) => process.stdout.write(JSON.stringify(m.explainerBaseline(), null, 2) + "\n"))'

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { explainerScenes } from "../../bin/explainer-scenes.mjs";
import { validateScript } from "../../bin/script-schema.mjs";
import { blockStems } from "../../bin/voice-stem.mjs";
import { LONG_ASCII, LONG_HAN, fixtureTimeline, rawScript } from "../render/fixtures/explainer/fixture.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url));
const edited = (edit) => {
  const raw = rawScript();
  edit(raw);
  return JSON.stringify(raw);
};

const VALID = {
  example: read("../../script.json").toString("utf8"),
  fixture: edited(() => {}),
  "max-length": edited((raw) => {
    raw.hook.narration[0][0] = LONG_HAN;
    raw.hook.narration[0][1] = LONG_ASCII;
  }),
  "literal-braces": edited((raw) => (raw.hook.narration[0][0] = "{x}")),
  voice: edited((raw) => (raw.voice = { id: "alloy", instructions: "语速放慢" })),
  "end-card-narration": edited((raw) => (raw.endCard.narration = [["谢谢观看"]])),
};

const INVALID = {
  "kind-kpi-grid": edited((raw) => (raw.chapters[0].scenes[0].kind = "kpi-grid")),
  "key-data": edited((raw) => (raw.data = [])),
  "block-17": edited((raw) => (raw.hook.narration[0][0] = `${LONG_HAN}光`)),
  "two-chapters": edited((raw) => raw.chapters.pop()),
  "two-customs": edited((raw) => raw.chapters[2].scenes.push(structuredClone(raw.chapters[1].scenes[0]))),
  "control-title": edited((raw) => (raw.title = "光的\n折射")),
  empty: "",
};

function baselineCase(text) {
  const validation = validateScript(text);
  if (!validation.ok) return { validation };
  const { script } = validation;
  const timeline = fixtureTimeline(script);
  return { validation, stems: blockStems(script), timeline, scenes: explainerScenes(script, timeline) };
}

// {cases, schemaSha256} from the current files, round-tripped through JSON
// so it compares with the parsed golden.
export function explainerBaseline() {
  const cases = Object.fromEntries(Object.entries({ ...VALID, ...INVALID }).map(([name, text]) => [name, baselineCase(text)]));
  const schemaSha256 = createHash("sha256").update(read("../../script.schema.json")).digest("hex");
  return JSON.parse(JSON.stringify({ cases, schemaSha256 }));
}

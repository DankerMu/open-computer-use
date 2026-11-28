// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// Explainer non-regression (issue #963): a script without `preset` is
// validated by exactly the explainer schema of OCU e3be359. The golden
// (fixtures/explainer-baseline.json) was generated at e3be359 by
// fixtures/explainer-baseline.mjs; its result, error texts, stems, timeline
// and probe inputs, and the SHA-256 of script.schema.json, must equal what
// the current files give.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { explainerBaseline } from "./fixtures/explainer-baseline.mjs";

const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/explainer-baseline.json", import.meta.url), "utf8"));

test("every explainer case validates, stems, lays out and feeds the probe exactly as at e3be359", () => {
  assert.deepEqual(explainerBaseline(), GOLDEN);
});

test("an explainer block holding literal braces validates, with the golden's stems", () => {
  const { validation, stems } = explainerBaseline().cases["literal-braces"];
  assert.equal(validation.ok, true);
  assert.equal(validation.script.hook.narration[0][0], "{x}");
  assert.deepEqual(stems, GOLDEN.cases["literal-braces"].stems);
});

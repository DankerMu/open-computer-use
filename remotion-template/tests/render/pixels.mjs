// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// Pixel readers shared by tests/render/scenes.test.mjs and
// tests/render/report-props.test.mjs: a still read back through ffmpeg,
// the ±6-per-channel colour match, and the stroke colour of a glyph box.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export const CHANNEL_TOLERANCE = 6;

// A still's RGB bytes, the whole frame or the ffmpeg `crop` w:h:x:y.
export const rgb = (path, crop = null) =>
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", path, ...(crop === null ? [] : ["-vf", `crop=${crop}`]), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
    maxBuffer: 64 * 1024 * 1024,
  });

// Whether an [r, g, b] pixel is within ±6 per channel of `#rrggbb`.
export const nearHex = (actual, hex) => [1, 3, 5].every((i, k) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - actual[k]) <= CHANNEL_TOLERANCE);

// The colour of a glyph box's strokes in a still, its edges rounded
// outwards: the count of its stroke pixels within ±6 of `hex`, each with
// its four neighbours also within ±6 of it, and its darkest pixel. The
// shell antialiases text by subpixel, so a brand.text glyph's edge pixels
// can land within ±6 of brand.accent, which lies between the text and the
// ground on every channel; a stroke's interior cannot.
export function strokes(path, box, hex) {
  const [x, y] = [Math.floor(box.x), Math.floor(box.y)];
  const [w, h] = [Math.ceil(box.x + box.width) - x, Math.ceil(box.y + box.height) - y];
  const bytes = rgb(path, `${w}:${h}:${x}:${y}`);
  assert.equal(bytes.length, w * h * 3, JSON.stringify(box));
  const at = (i, j) => [bytes[3 * (j * w + i)], bytes[3 * (j * w + i) + 1], bytes[3 * (j * w + i) + 2]];
  let interior = 0;
  let darkest = at(0, 0);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const p = at(i, j);
      if (p[0] + p[1] + p[2] < darkest[0] + darkest[1] + darkest[2]) darkest = p;
      const inside = i > 0 && j > 0 && i < w - 1 && j < h - 1;
      if (inside && [p, at(i - 1, j), at(i + 1, j), at(i, j - 1), at(i, j + 1)].every((q) => nearHex(q, hex))) interior++;
    }
  }
  return { interior, darkest };
}

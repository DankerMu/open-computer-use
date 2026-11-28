// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The one-line escape and the bounded echo for text echoed into a message.
// Imports nothing, so script-schema.mjs and report-data.mjs, both in the
// renderer bundle, share one copy.

const ESCAPES = { "\n": "\\n", "\t": "\\t", "\r": "\\r" };

// Keeps text on one line: C0, DEL, C1, U+2028 and U+2029 written as
// escapes. Used alone for a JSON.parse message (V8 bounds it, and its
// positional form ends with the line and column) and for an ffmpeg reason.
export function escapeLine(text) {
  return text.replace(
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
    (c) => ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// The code points an echoed string keeps before it is cut.
export const ECHO_LIMIT = 40;

// Bounds a string echoed into an error (a chapter name, an unknown key, a
// figure): at most `limit` code points plus …, then escaped. Reads no
// further than the code point after the limit, so a long string costs no
// more than a short one.
export function echoLine(text, limit) {
  let cut = "";
  let count = 0;
  for (const point of text) {
    if (count === limit) return `${escapeLine(cut)}…`;
    cut += point;
    count++;
  }
  return escapeLine(text);
}

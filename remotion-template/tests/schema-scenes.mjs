// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// Shared by the gate tests and the report schema tests.

// Every scene object of a parsed JSON Schema, found by walking it: an
// object whose properties.kind has a `const`, with the fields it requires.
export function schemaScenes(schema) {
  const scenes = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    const kind = node.properties?.kind;
    if (kind !== null && typeof kind === "object" && Object.hasOwn(kind, "const")) {
      scenes.push({ kind: kind.const, required: node.required ?? [] });
    }
    Object.values(node).forEach(walk);
  };
  walk(schema);
  return scenes;
}

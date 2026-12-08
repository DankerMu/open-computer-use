// SPDX-License-Identifier: FSL-1.1-Apache-2.0
// Copyright (c) 2025 Open Computer Use Contributors
//
// The file and message helpers every kit subcommand shares: the refusal
// type, reading and validating script.json with a report's data/ tables and
// request.txt, the Explainer composition's input props, the project's
// subdirectories, the atomic write, running a child process, the one-line
// escape and the `kit <subcommand>:` stderr prefix. kit.mjs and timeline.mjs
// both import this module, so there is one copy and no import cycle. Imports
// only node: built-ins, the schema and the report data module.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TABLE_KEY, tableFrom } from "./report-data.mjs";
import { REPORT_KINDS, escapeLine, playbackOf, validateScript } from "./script-schema.mjs";

// Keeps a foreign line (a child's stderr, a cell) on one line.
export { escapeLine };

const SHOWN_ERRORS = 20;

// A project's name: kit new's argument, and the directory kit render
// publishes under.
export const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

// A refused step: printed as `kit <subcommand>: <message>`, then any detail
// lines as they are.
export class Refusal extends Error {
  constructor(message, exitCode = 1, detail = []) {
    super(message);
    this.exitCode = exitCode;
    this.detail = detail;
  }
}

export const notFound = (thrown) => thrown?.code === "ENOENT" || thrown?.code === "ENOTDIR";

export async function lstatOrNull(path) {
  try {
    return await lstat(path);
  } catch (thrown) {
    if (notFound(thrown)) return null;
    throw thrown;
  }
}

// Returns the line writer for one subcommand's stderr.
export function sayer(io, name) {
  return (line) => io.stderr.write(`kit ${name}: ${line}\n`);
}

// --- data/ tables -------------------------------------------------------------

const REREAD = "run node bin/kit.mjs data on its source again";
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Every table kit data wrote under root/data, in code-unit order of the
// entries: {tables, bytes}, tables from each name to its table rebuilt by
// tableFrom, bytes from each data/<name>.json to the bytes parsed. An
// absent data/ gives none; a writeAtomic partial (.<name>) is skipped; any
// other entry that is not a regular <name>.json holding a version 1 table
// is a refusal. A system error propagates.
export async function readTables(root) {
  const dir = await lstatOrNull(join(root, "data"));
  const read = { tables: {}, bytes: {} };
  if (dir === null) return read;
  if (dir.isSymbolicLink()) throw new Refusal("data: is a symlink");
  if (!dir.isDirectory()) throw new Refusal("data: is not a directory");
  for (const entry of (await readdir(join(root, "data"))).sort(byCodeUnit)) {
    if (entry.startsWith(".")) continue;
    const path = `data/${escapeLine(entry)}`;
    const name = entry.slice(0, -".json".length);
    if (!entry.endsWith(".json") || !TABLE_KEY.test(name)) throw new Refusal(`${path}: is not a table file; kit data writes data/<table>.json`);
    const stat = await lstat(join(root, "data", entry));
    if (stat.isSymbolicLink()) throw new Refusal(`${path}: is a symlink`);
    if (!stat.isFile()) throw new Refusal(`${path}: is not a regular file`);
    const bytes = await readFile(join(root, "data", entry));
    let parsed;
    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      // Only JSON.parse throws here, a SyntaxError: the file is not JSON.
      throw new Refusal(`${path}: is not valid JSON; ${REREAD}`);
    }
    const table = tableFrom(parsed);
    if (table === null) throw new Refusal(`${path}: is not a version 1 table; ${REREAD}`);
    read.tables[name] = table;
    read.bytes[`data/${entry}`] = bytes;
  }
  return read;
}

// True when text parses to an object whose own preset is "report"; such a
// script, and only such, reads data/.
export function isReportText(text) {
  try {
    return isReport(JSON.parse(text));
  } catch {
    // A SyntaxError: text that is not JSON is no report.
    return false;
  }
}

const isReport = (value) => value !== null && typeof value === "object" && Object.hasOwn(value, "preset") && value.preset === "report";

// readTables(root) for a report's script.json text; none for any other.
export async function tablesFor(root, text) {
  return isReportText(text) ? readTables(root) : { tables: {}, bytes: {} };
}

// --- request.txt ----------------------------------------------------------------

const REQUEST = "request.txt";

// root/request.txt, the user's request the model saved (issue #1022), as
// {text, bytes}: both null when it is absent. A symlink, a non-regular file
// or bytes that are not UTF-8 are a refusal; validateScript judges the text.
// A system error propagates.
export async function readRequest(root) {
  const stat = await lstatOrNull(join(root, REQUEST));
  if (stat === null) return { text: null, bytes: null };
  if (stat.isSymbolicLink()) throw new Refusal(`${REQUEST}: is a symlink`);
  if (!stat.isFile()) throw new Refusal(`${REQUEST}: is not a regular file`);
  const bytes = await readFile(join(root, REQUEST));
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes };
  } catch {
    // Only the fatal decoder throws here, a TypeError: the bytes are not UTF-8.
    throw new Refusal(`${REQUEST}: is not valid UTF-8; save it again as UTF-8 text`);
  }
}

// readRequest(root) for a report's script.json text; for any other, both
// undefined: no request is read, and validateScript skips the check.
export async function requestFor(root, text) {
  return isReportText(text) ? readRequest(root) : { text: undefined, bytes: undefined };
}

// The Explainer composition's input props from the texts a check or a render
// judged: the parsed files, and for a report the tables they were judged
// with. calculateMetadata resolves the items itself.
export function explainerInputProps(scriptText, timelineText, tables) {
  const props = { script: JSON.parse(scriptText), timeline: JSON.parse(timelineText) };
  return isReport(props.script) ? { ...props, tables } : props;
}

// --- script.json ------------------------------------------------------------

// The playback copy of script.json, validated with its tables, a report's
// request text and ctx.reportKinds (a test seam; production passes none).
export async function readScript(ctx) {
  const path = join(ctx.root, "script.json");
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (thrown) {
    if (notFound(thrown)) throw new Refusal(`${path}: not found`);
    throw thrown;
  }
  const { tables } = await tablesFor(ctx.root, text);
  const request = await requestFor(ctx.root, text);
  const result = validateScript(text, tables, { reportKinds: ctx.reportKinds ?? REPORT_KINDS, request: request.text });
  if (result.ok) return playbackOf(result);
  const detail = result.errors.slice(0, SHOWN_ERRORS).map((error) => `  ${error.message}`);
  if (result.errors.length > SHOWN_ERRORS) detail.push(`  … and ${result.errors.length - SHOWN_ERRORS} more`);
  throw new Refusal("script.json is invalid", 1, detail);
}

// --- project files ----------------------------------------------------------

// Creates root/<parts...> when absent; refuses a symlink or non-directory
// on the way.
export async function projectDir(root, ...parts) {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    const stat = await lstatOrNull(path);
    if (stat === null) await mkdir(path);
    else if (stat.isSymbolicLink()) throw new Refusal(`${path}: is a symlink`);
    else if (!stat.isDirectory()) throw new Refusal(`${path}: is not a directory`);
  }
  return path;
}

export const publicDir = (root, sub) => projectDir(root, "public", sub);

// Writes dir/name through a temporary file in dir and one rename.
export async function writeAtomic(dir, name, data) {
  const temp = join(dir, `.${name}.${randomBytes(6).toString("hex")}.partial`);
  try {
    await writeFile(temp, data, { flag: "wx" });
    await rename(temp, join(dir, name));
  } catch (thrown) {
    await rm(temp, { force: true });
    throw thrown;
  }
}

// --- child processes --------------------------------------------------------

// Runs file with an argument array, never a shell, killing it after
// timeoutMs; resolves {exit, stdout, stderr} for any exit status, exit being
// the exit code or the signal name. A missing binary resolves exit "ENOENT",
// an output past maxBuffer exit "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" and a
// run past timeoutMs exit "ETIMEDOUT"; any other spawn error rejects as
// itself.
export function execText(file, args, maxBuffer, timeoutMs) {
  // SIGKILL, not the default SIGTERM, which a stuck child can catch or ignore.
  const options = { encoding: "utf8", maxBuffer, timeout: timeoutMs, killSignal: "SIGKILL" };
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error?.code === "ENOENT" || error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") resolve({ exit: error.code, stdout, stderr });
      else if (typeof error?.code === "string") reject(error);
      // Only the timeout kills the child here: maxBuffer is handled above.
      else if (error?.killed) resolve({ exit: "ETIMEDOUT", stdout, stderr });
      else resolve({ exit: error === null ? 0 : (error.signal ?? error.code), stdout, stderr });
    });
  });
}

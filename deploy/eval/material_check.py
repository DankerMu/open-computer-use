#!/usr/bin/env python3
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2026 Open Computer Use Contributors
"""The material check of a report run (task 7.1).

    python3 deploy/eval/material_check.py <run dir> [--requests <path>] [--fixtures <dir>]

It matches every figure of each valid MP4's figures file, as number text plus unit, to the
request's prompt, an attachment cell or a derivation listed in that file, and flags Chinese-numeral
quantities in labels and narration for hand review. Attachment cells come only from the kit's
reader, remotion-template/bin/read_table.py, run as a subprocess; this script parses no table.
It writes no file.

stdout: one JSON report. stderr: one summary line per video. Exit 0 when no video has an unmatched
figure or a missing figures file, 1 otherwise, and 2 on a refusal: a fault in any input, printed as
one `material check: <reason>` line on stderr with nothing on stdout. Needs Python 3.10 or later and
the standard library; the reader needs openpyxl for an .xlsx.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import unicodedata

SOURCE = Path(__file__).resolve().parents[2]
REQUESTS_PATH = SOURCE / "deploy" / "eval" / "requests.json"
FIXTURES_PATH = SOURCE / "deploy" / "eval" / "fixtures"
READER_PATH = SOURCE / "remotion-template" / "bin" / "read_table.py"
# Test-only: points the check at another reader, so a reader failure can be tested.
READER_OVERRIDE = "MATERIAL_CHECK_READER"

# Default_Ignorable_Code_Point, from Unicode 16.0.0 DerivedCoreProperties.txt, one entry per line
# of that file. They are deleted from the prompt with every Cf character before matching.
DEFAULT_IGNORABLE = (
    (0x00AD, 0x00AD), (0x034F, 0x034F), (0x061C, 0x061C), (0x115F, 0x1160), (0x17B4, 0x17B5),
    (0x180B, 0x180D), (0x180E, 0x180E), (0x180F, 0x180F), (0x200B, 0x200F), (0x202A, 0x202E),
    (0x2060, 0x2064), (0x2065, 0x2065), (0x2066, 0x206F), (0x3164, 0x3164), (0xFE00, 0xFE0F),
    (0xFEFF, 0xFEFF), (0xFFA0, 0xFFA0), (0xFFF0, 0xFFF8), (0x1BCA0, 0x1BCA3), (0x1D173, 0x1D17A),
    (0xE0000, 0xE0000), (0xE0001, 0xE0001), (0xE0002, 0xE001F), (0xE0020, 0xE007F),
    (0xE0080, 0xE00FF), (0xE0100, 0xE01EF), (0xE01F0, 0xE0FFF),
)

DECIMAL = re.compile(r"-?[0-9]+(\.[0-9]+)?")
# A `,` or `，` between an ASCII digit and exactly three ASCII digits not followed by a digit.
SEPARATOR = re.compile(r"(?<=[0-9])[,，](?=[0-9]{3}(?![0-9]))")
MAGNITUDE = "十百千万亿兆"
PERCENT_SIGN = "%％‰"
SIGN_BEFORE = ".．−⁻₋±负"
GROUPING = "'’,，"
# A unit at the end of a column header: 产量（吨） → 吨.
HEADER_UNIT = (re.compile(r"（([^（）]*)）$"), re.compile(r"\(([^()]*)\)$"))

NUMERALS = "零〇一二两三四五六七八九十百千万亿"
COUNTERS = ("小时", "成", "倍", "个", "家", "项", "名", "位", "人", "次", "台", "吨", "元", "座", "条", "款",
            "批", "轮", "年", "天", "周", "点")
_N = f"[{NUMERALS}]"
# A numeral run starts here: not inside a run, and not after an ASCII digit, a point or 第.
_RUN_START = f"(?<![0-9.第{NUMERALS}])"
FLAG = re.compile("|".join((
    f"翻{_N}+番",
    f"{_RUN_START}{_N}+分之{_N}+",
    f"[百千]分之{_N}+",
    f"{_RUN_START}{_N}+[多余]?(?:{'|'.join(COUNTERS)})",
    f"{_RUN_START}(?={_N}*[万亿]){_N}{{2,}}",
    "一半|过半|大半|近半|半数|减半",
)))

# The kit's item invariants (remotion-template/bin/report-data.mjs): ITEM_ID, OPS, OF_LIMIT and
# UNIT, which a figures file from the model-writable outputs directory must still hold.
ITEM_ID = re.compile(r"[a-z][a-z0-9_]{0,31}")
OPS = ("sum", "diff", "product", "ratio", "growth", "pp-diff")
OF_LIMIT = 50
UNIT_START = ".．+−±"
SOURCE_KEYS = ({"quote"}, {"table", "row", "column"}, {"op", "of", "operands"})
CELL_KEYS = {"table", "row", "column", "display"}
PROGRESS_KEYS = {"actual", "target", "display"}


class Refusal(Exception):
    pass


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def plain_name(name) -> bool:
    return isinstance(name, str) and name not in ("", ".", "..") and "/" not in name and "\0" not in name


def load_json(path: Path, shown: str):
    try:
        raw = path.read_bytes()
    except OSError as error:
        raise Refusal(f"{shown} cannot be read: {error.strerror or error}") from None
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise Refusal(f"{shown} does not parse: {error}") from None


# --- inputs -----------------------------------------------------------------------------------


def read_manifest(run_dir: Path) -> dict:
    manifest = load_json(run_dir / "manifest.json", "manifest.json")
    if not isinstance(manifest, dict):
        raise Refusal("manifest.json is not an object")
    faults = []
    for key, kind, noun in (("request_id", str, "a string"), ("mp4", list, "a list"),
                            ("figures", list, "a list"), ("attachments", list, "a list")):
        if key not in manifest:
            faults.append(f"{key} is missing")
        elif not isinstance(manifest[key], kind):
            faults.append(f"{key} is not {noun}")
    if faults:
        raise Refusal(f"manifest.json: {'; '.join(faults)}")
    return manifest

def valid_videos(manifest: dict, run_dir: Path) -> list:
    """(name, sha256) of each mp4 entry with valid true, in manifest order."""
    videos = []
    for i, entry in enumerate(manifest["mp4"]):
        if not isinstance(entry, dict):
            raise Refusal(f"manifest.json: mp4[{i}] is not an object")
        if entry.get("valid") is not True:
            continue
        name = entry.get("name")
        if not plain_name(name) or not name.endswith(".mp4"):
            raise Refusal(f"manifest.json: mp4[{i}].name is not a file name ending in .mp4")
        if not isinstance(entry.get("sha256"), str):
            raise Refusal(f"manifest.json: mp4[{i}].sha256 is not a string")
        videos.append((name, entry["sha256"]))
    if not videos:
        raise Refusal(f"no valid MP4 in {run_dir}")
    return videos


def listed_figures(manifest: dict) -> dict:
    listed = {}
    for i, entry in enumerate(manifest["figures"]):
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str) \
                or not isinstance(entry.get("sha256"), str):
            raise Refusal(f"manifest.json: figures[{i}] has no string name and sha256")
        listed.setdefault(entry["name"], entry["sha256"])
    return listed


class Shape:
    """The shape check of one figures file; each check raises a Refusal naming the first fault and
    its path."""

    def __init__(self, name: str):
        self.name = name

    def fault(self, path: str, problem: str) -> Refusal:
        return Refusal(f"{self.name}: {path}: {problem}")

    def strings(self, value, path: str):
        if not isinstance(value, list):
            raise self.fault(path, "is not a list")
        for i, entry in enumerate(value):
            if not isinstance(entry, str):
                raise self.fault(f"{path}[{i}]", "is not a string")

    def check(self, file, video: str) -> dict:
        """The file's items by id."""
        if not isinstance(file, dict):
            raise Refusal(f"{self.name}: is not an object")
        if type(file.get("version")) is not int or file["version"] != 1:
            raise self.fault("version", "is not 1")
        if file.get("video") != video:
            raise self.fault("video", f"is not {video}")
        if not isinstance(file.get("sha256"), str):
            raise self.fault("sha256", "is not a string")
        for key in ("items", "scenes"):
            if not isinstance(file.get(key), list):
                raise self.fault(key, "is not a list")
        items = {}
        for i, entry in enumerate(file["items"]):
            self.item(entry, f"items[{i}]", items)
            items[entry["id"]] = entry
        self.derivations(file["items"], items)
        for k, scene in enumerate(file["scenes"]):
            self.scene(scene, f"scenes[{k}]", items)
        return items

    def item(self, entry, at: str, items: dict):
        if not isinstance(entry, dict):
            raise self.fault(at, "is not an object")
        for key in ("id", "label", "text", "unit", "display"):
            if not isinstance(entry.get(key), str):
                raise self.fault(f"{at}.{key}", "is not a string")
        if ITEM_ID.fullmatch(entry["id"]) is None:
            raise self.fault(f"{at}.id", "is not a kit item id")
        if entry["id"] in items:
            raise self.fault(f"{at}.id", f"repeats {entry['id']}")
        if DECIMAL.fullmatch(entry["text"]) is None:
            raise self.fault(f"{at}.text", "is not a decimal")
        problem = unit_problem(entry["unit"])
        if problem:
            raise self.fault(f"{at}.unit", problem)
        if entry["display"] != entry["text"] + entry["unit"]:
            raise self.fault(f"{at}.display", "is not text + unit")
        source = entry.get("source")
        if not isinstance(source, dict) or set(source) not in SOURCE_KEYS:
            raise self.fault(f"{at}.source", "is not {quote}, {table, row, column} or {op, of, operands}")
        if "op" not in source:
            for key in source:
                if not isinstance(source[key], str):
                    raise self.fault(f"{at}.source.{key}", "is not a string")
            return
        if source["op"] not in OPS:
            raise self.fault(f"{at}.source.op", f"is not one of {', '.join(OPS)}")
        self.strings(source["of"], f"{at}.source.of")
        self.strings(source["operands"], f"{at}.source.operands")
        count = len(source["of"])
        if count > OF_LIMIT or (count < 2 if source["op"] == "sum" else count != 2):
            takes = f"2 to {OF_LIMIT}" if source["op"] == "sum" else "exactly 2"
            raise self.fault(f"{at}.source.of", f"has {count} items; {source['op']} takes {takes}")
        if len(source["operands"]) != count:
            raise self.fault(f"{at}.source.operands", "does not have one entry per entry of of")

    def derivations(self, entries: list, items: dict):
        """Every operand names another item with that display, and no derivation depends on itself."""
        index = {}
        for i, entry in enumerate(entries):
            source = entry["source"]
            if "op" not in source:
                continue
            index[entry["id"]] = i
            for j, (id_, operand) in enumerate(zip(source["of"], source["operands"])):
                if id_ not in items:
                    raise self.fault(f"items[{i}].source.of[{j}]", "names no item")
                if id_ == entry["id"]:
                    raise self.fault(f"items[{i}].source.of[{j}]", "names the item itself")
                if operand != items[id_]["display"]:
                    raise self.fault(f"items[{i}].source.operands[{j}]", f"is not the display of {id_}")
        # Kahn's algorithm over the derivation edges: what never resolves lies on or behind a cycle.
        waiting = {id_: {o for o in items[id_]["source"]["of"] if o in index} for id_ in index}
        ready = [id_ for id_, needs in waiting.items() if not needs]
        while ready:
            done = ready.pop()
            del waiting[done]
            for id_, needs in waiting.items():
                if done in needs:
                    needs.discard(done)
                    if not needs:
                        ready.append(id_)
        if waiting:
            first = min(waiting, key=index.get)
            raise self.fault(f"items[{index[first]}].source.of", "depends on itself through a cycle")

    def scene(self, scene, at: str, items: dict):
        if not isinstance(scene, dict):
            raise self.fault(at, "is not an object")
        for key in ("where", "kind"):
            if not isinstance(scene.get(key), str):
                raise self.fault(f"{at}.{key}", "is not a string")
        if not isinstance(scene.get("narration"), list):
            raise self.fault(f"{at}.narration", "is not a list")
        for s, sentence in enumerate(scene["narration"]):
            self.strings(sentence, f"{at}.narration[{s}]")
        self.strings(scene.get("items"), f"{at}.items")
        for j, id_ in enumerate(scene["items"]):
            if id_ not in items:
                raise self.fault(f"{at}.items[{j}]", "names no item")
        if not isinstance(scene.get("cells"), list):
            raise self.fault(f"{at}.cells", "is not a list")
        for j, entry in enumerate(scene["cells"]):
            if not isinstance(entry, dict) or set(entry) != CELL_KEYS \
                    or not all(isinstance(value, str) for value in entry.values()):
                raise self.fault(f"{at}.cells[{j}]", "is not {table, row, column, display} of strings")
        if "progress" not in scene:
            raise self.fault(f"{at}.progress", "is missing")
        progress = scene["progress"]
        if progress is None:
            return
        if not isinstance(progress, dict) or set(progress) != PROGRESS_KEYS:
            raise self.fault(f"{at}.progress", "is not null or {actual, target, display}")
        for key in ("actual", "target"):
            if not isinstance(progress[key], str) or progress[key] not in items:
                raise self.fault(f"{at}.progress.{key}", "names no item")
        if not isinstance(progress["display"], str):
            raise self.fault(f"{at}.progress.display", "is not a string")


def unit_problem(unit: str) -> str | None:
    """The kit's UNIT rule: no leading space, point or sign, and no number, control, format,
    private-use, surrogate or default-ignorable character."""
    if unit and (unit[0].isspace() or unit[0] in UNIT_START or unicodedata.category(unit[0]) == "Pd"):
        return "starts with a space, a point or a sign"
    for ch in unit:
        category = unicodedata.category(ch)
        if category[0] == "N" or category in ("Cc", "Cf", "Co", "Cs") or ignorable(ch):
            return "holds a number, control, format, private-use, surrogate or default-ignorable character"
    return None

def read_request(path: Path, request_id: str) -> tuple:
    """The request's prompt and attachment names."""
    requests = load_json(path, str(path))
    entries = requests.get("requests") if isinstance(requests, dict) else None
    if not isinstance(entries, list):
        raise Refusal(f"{path}: requests is not a list")
    request = next((r for r in entries if isinstance(r, dict) and r.get("id") == request_id), None)
    if request is None:
        raise Refusal(f"request {request_id} is not in {path}")
    if not isinstance(request.get("prompt"), str):
        raise Refusal(f"request {request_id} has no string prompt")
    names = request.get("attachments", [])
    if not isinstance(names, list) or not all(plain_name(name) for name in names):
        raise Refusal(f"request {request_id} has invalid attachments")
    return request["prompt"], names


def attachment_paths(names: list, manifest: dict, fixtures: Path) -> list:
    paths = []
    for name in names:
        entry = next((a for a in manifest["attachments"] if isinstance(a, dict) and a.get("name") == name), None)
        if entry is None or not isinstance(entry.get("sha256"), str):
            raise Refusal(f"attachment {name} has no entry in manifest.json")
        path = fixtures / name
        try:
            data = path.read_bytes()
        except FileNotFoundError:
            raise Refusal(f"attachment {name} is not in {fixtures}") from None
        except OSError as error:
            raise Refusal(f"attachment {name} cannot be read: {error.strerror or error}") from None
        if sha256(data) != entry["sha256"]:
            raise Refusal(f"{name} differs from the uploaded file")
        paths.append(path)
    return paths


def read_table(path: Path) -> list:
    """The attachment's non-empty cells, each (row label, column header, text, own unit, header unit),
    from the kit's reader; an .xlsx is read without a sheet argument, so its first sheet is used."""
    reader = os.environ.get(READER_OVERRIDE) or str(READER_PATH)

    def failed(reason: str) -> Refusal:
        return Refusal(f"the table reader failed: {path.name}: {reason}")

    try:
        done = subprocess.run([sys.executable, "-I", reader, str(path)], stdin=subprocess.DEVNULL,
                              capture_output=True, check=False)
    except OSError as error:
        raise failed(str(error)) from None
    stderr = done.stderr.decode("utf-8", "replace").splitlines()
    if done.returncode == 1:
        refusal = next((line for line in stderr if line.startswith("refusal: ")), None)
        if refusal is not None:
            raise Refusal(f"the table reader refused {path.name}: {refusal}")
    if done.returncode != 0:
        raise failed(f"exit {done.returncode}: {stderr[-1] if stderr else 'no message'}")
    try:
        table = json.loads(done.stdout.decode("utf-8"))
        columns, rows = table["columns"], table["rows"]
        cells = []
        for row in rows:
            for column, entry in zip(columns, row["cells"], strict=True):
                if entry is None:
                    continue
                text, unit = entry["text"], entry["unit"]
                if not all(isinstance(value, str) for value in (row["label"], column, text, unit)):
                    raise TypeError("a label, header, text or unit is not a string")
                cells.append((row["label"], column, text, unit, header_unit(column)))
    except (UnicodeDecodeError, ValueError, KeyError, TypeError) as error:
        raise failed(f"unexpected output: {type(error).__name__}: {error}") from None
    return cells


def header_unit(column: str) -> str:
    for pattern in HEADER_UNIT:
        found = pattern.search(column)
        if found:
            return found.group(1)
    return ""


# --- the request rule -------------------------------------------------------------------------


def ignorable(ch: str) -> bool:
    code = ord(ch)
    return any(low <= code <= high for low, high in DEFAULT_IGNORABLE)


def is_digit(ch: str) -> bool:
    return unicodedata.category(ch) == "Nd"


def is_space(ch: str) -> bool:
    return ch == "\t" or unicodedata.category(ch) == "Zs"


def clean_prompt(prompt: str) -> str:
    """The prompt without Cf and default-ignorable characters."""
    return "".join(ch for ch in prompt if unicodedata.category(ch) != "Cf" and not ignorable(ch))


def clear_before(text: str, at: int) -> bool:
    if at == 0:
        return True
    before = text[at - 1]
    if is_digit(before) or before in SIGN_BEFORE or unicodedata.category(before) == "Pd":
        return False
    i = at - 1
    while i >= 0 and (is_space(text[i]) or text[i] in GROUPING):
        i -= 1
    return not (i < at - 1 and i >= 0 and is_digit(text[i]))


def spaces_end(text: str, at: int) -> int:
    while at < len(text) and is_space(text[at]):
        at += 1
    return at


def clear_after_bare(text: str, end: int) -> bool:
    if end < len(text) and is_digit(text[end]):
        return False
    if end + 1 < len(text) and text[end] in ".．" and is_digit(text[end + 1]):
        return False
    after = spaces_end(text, end)
    if after == len(text):
        return True
    return not ((after > end and is_digit(text[after])) or text[after] in MAGNITUDE + PERCENT_SIGN)


def request_holds(cleaned: str, text: str, unit: str) -> bool:
    """Whether number text and unit occur in the cleaned prompt; mirrors the kit's quote rule
    (remotion-template/bin/report-data.mjs) without sharing its code."""
    if unit == "%" and text == "50" and "一半" in cleaned:
        return True
    prompt = SEPARATOR.sub("", cleaned)
    at = prompt.find(text)
    while at != -1:
        end = at + len(text)
        if clear_before(prompt, at):
            if unit == "":
                if clear_after_bare(prompt, end):
                    return True
            else:
                unit_at = spaces_end(prompt, end)
                after = spaces_end(prompt, unit_at + len(unit))
                if prompt.startswith(unit, unit_at) and (after == len(prompt) or prompt[after] not in MAGNITUDE):
                    return True
        at = prompt.find(text, at + 1)
    return False


# --- matching ---------------------------------------------------------------------------------


def unit_agrees(unit: str, cell_unit: str) -> bool:
    if unit == cell_unit:
        return True
    return unit != "" and cell_unit.startswith(unit) and cell_unit[len(unit)] not in MAGNITUDE


def match_item(entry: dict, cleaned: str, cells: list) -> tuple:
    """(match, status) of an item."""
    text, unit = entry["text"], entry["unit"]
    if "op" in entry["source"]:
        return "derivation", "matched"
    if request_holds(cleaned, text, unit):
        return "request", "matched"
    if any(c_text == text and unit_agrees(unit, own or header) for _, _, c_text, own, header in cells):
        return "cell", "matched"
    if unit and any(c_text == text and not own and not header for _, _, c_text, own, header in cells):
        return None, "review"
    return None, "unmatched"


def match_scene_cell(entry: dict, cells: list) -> tuple:
    for row, column, text, own, _ in cells:
        if row == entry["row"] and column == entry["column"] and text + own == entry["display"]:
            return "cell", "matched"
    return None, "unmatched"


def scan_flags(text: str, where: str) -> list:
    return [{"text": found.group(0), "where": where} for found in FLAG.finditer(text)]


def check_video(file: dict, items: dict, cleaned: str, cells: list) -> tuple:
    """The results and the flags of one figures file."""
    results, flags = [], []
    shown_in = {id_: [] for id_ in items}
    for scene in file["scenes"]:
        for id_ in dict.fromkeys(scene["items"]):
            shown_in[id_].append(scene["where"])
    for entry in file["items"]:
        where = f"item {entry['id']}"
        flags += scan_flags(entry["label"], where)
        if shown_in[entry["id"]]:
            where += " in " + "; ".join(shown_in[entry["id"]])
        match, status = match_item(entry, cleaned, cells)
        results.append({"figure": entry["display"], "where": where, "match": match, "status": status})
    for scene in file["scenes"]:
        flags += scan_flags("\n".join("".join(sentence) for sentence in scene["narration"]), scene["where"])
        for entry in scene["cells"]:
            match, status = match_scene_cell(entry, cells)
            where = f"{scene['where']}, table {entry['table']}, row {entry['row']}, column {entry['column']}"
            results.append({"figure": entry["display"], "where": where, "match": match, "status": status})
        if scene["progress"] is not None:
            results.append({"figure": scene["progress"]["display"], "where": f"{scene['where']}, progress",
                            "match": "derivation", "status": "matched"})
    return results, flags


def material_check(run_dir: Path, requests_path: Path, fixtures: Path) -> tuple:
    """(report, summary lines, exit code); raises a Refusal for a fault in any input."""
    manifest = read_manifest(run_dir)
    videos = valid_videos(manifest, run_dir)
    listed = listed_figures(manifest)
    files = []
    for video, video_sha in videos:
        name = f"{video.removesuffix('.mp4')}.figures.json"
        try:
            raw = (run_dir / name).read_bytes()
        except FileNotFoundError:
            files.append((video, name, None, None, name in listed))
            continue
        except OSError as error:
            raise Refusal(f"{name} cannot be read: {error.strerror or error}") from None
        if name in listed and sha256(raw) != listed[name]:
            raise Refusal(f"{name} does not match the manifest")
        try:
            file = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as error:
            raise Refusal(f"{name}: does not parse: {error}") from None
        items = Shape(name).check(file, video)
        if file["sha256"] != video_sha:
            raise Refusal(f"{name}: sha256 differs from {video} in the manifest")
        files.append((video, name, file, items, name in listed))
    prompt, names = read_request(requests_path, manifest["request_id"])
    cells = [cell for path in attachment_paths(names, manifest, fixtures) for cell in read_table(path)]
    cleaned = clean_prompt(prompt)

    reports, lines = [], []
    for video, name, file, items, is_listed in files:
        if file is None:
            results = [{"figure": None, "where": name, "match": None, "status": "no figures file"}]
            flags, shown = [], None
        else:
            results, flags = check_video(file, items, cleaned, cells)
            shown = name
        counts = {status: sum(r["status"] == status for r in results) for status in ("matched", "review")}
        unmatched = sum(r["status"] in ("unmatched", "no figures file") for r in results)
        reports.append({"video": video, "figures": shown, "listed": is_listed, "results": results,
                        "unmatched": unmatched, "review": counts["review"], "flags": flags})
        lines.append(f"{video}: {counts['matched']} matched, {counts['review']} review, {unmatched} unmatched, "
                     f"{len(flags)} flagged")
    report = {"run": str(run_dir), "request_id": manifest["request_id"], "videos": reports}
    return report, lines, 1 if any(r["unmatched"] for r in reports) else 0


def write(stream, text: str):
    """Writes text to a standard stream as UTF-8; a lone surrogate is written escaped."""
    if stream is None:
        raise OSError("the stream is closed")
    stream.buffer.write(text.encode("utf-8", "backslashreplace"))
    stream.buffer.flush()


def discard(stream):
    """Points a standard stream at /dev/null, so that what a failed write left in its buffer cannot
    fail again at exit and turn exit 2 into exit 120."""
    try:
        null = os.open(os.devnull, os.O_WRONLY)
        os.dup2(null, stream.fileno())
        os.close(null)
    except (OSError, ValueError, AttributeError):
        # None, closed or without a descriptor: such a stream has nothing left to flush.
        pass


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(description="Material check of one report run directory (task 7.1).")
    parser.add_argument("run_dir", type=Path)
    parser.add_argument("--requests", type=Path, default=REQUESTS_PATH)
    parser.add_argument("--fixtures", type=Path, default=FIXTURES_PATH)
    args = parser.parse_args(argv)
    # Exit 1 means only an unmatched figure or a missing figures file: every other end, a failed
    # write included, is exit 2.
    try:
        report, lines, code = material_check(args.run_dir, args.requests, args.fixtures)
        write(sys.stdout, json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n")
        write(sys.stderr, "".join(f"{line}\n" for line in lines))
        return code
    except Refusal as refusal:
        reason = str(refusal)
    except Exception as error:  # noqa: BLE001 - exit 1 must always mean an unmatched figure
        reason = f"internal error: {type(error).__name__}: {error}"
    # A refusal leaves stdout empty; a report half written to it is dropped.
    discard(sys.stdout)
    try:
        write(sys.stderr, f"material check: {reason}\n")
    except Exception:  # noqa: BLE001 - stderr itself failed; exit 2 still reports the refusal
        discard(sys.stderr)
    return 2

if __name__ == "__main__":
    sys.exit(main())

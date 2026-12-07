# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2026 Open Computer Use Contributors
"""The material check (task 7.1, issue #977): deploy/eval/material_check.py run as a subprocess on
run directories built in a temporary directory. Expected values are the task 7.1 fixture's literals,
the real request entries of requests.json and the real attachments under fixtures/."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "deploy" / "eval" / "material_check.py"
REQUESTS = ROOT / "deploy" / "eval" / "requests.json"
FIXTURES = ROOT / "deploy" / "eval" / "fixtures"
REQUEST_ID = "report-test"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def item(id_: str, text: str, unit: str, source: dict, label: str | None = None) -> dict:
    return {"id": id_, "label": label if label is not None else id_, "text": text, "unit": unit,
            "display": f"{text}{unit}", "source": source}


def quote(text: str) -> dict:
    return {"quote": text}


def cell(table: str, row: str, column: str) -> dict:
    return {"table": table, "row": row, "column": column}


def derive(op: str, *operands: dict) -> dict:
    return {"op": op, "of": [o["id"] for o in operands], "operands": [o["display"] for o in operands]}


def scene(where: str, kind: str = "key-number", narration=(), items=(), cells=(), progress=None) -> dict:
    return {"where": where, "kind": kind, "narration": [list(s) for s in narration], "items": list(items),
            "cells": list(cells), "progress": progress}


def figures(items, scenes) -> dict:
    return {"version": 1, "video": None, "sha256": None, "items": list(items), "scenes": list(scenes)}


class Case:
    """One run directory, its requests file and its fixtures directory under a temporary directory."""

    def __init__(self, test: unittest.TestCase, prompt: str = "", request: dict | None = None,
                 request_id: str = REQUEST_ID):
        temporary = tempfile.TemporaryDirectory()
        test.addCleanup(temporary.cleanup)
        base = Path(temporary.name)
        self.run_dir = base / "run"
        self.fixtures = base / "fixtures"
        self.requests = base / "requests.json"
        self.run_dir.mkdir()
        self.fixtures.mkdir()
        self.request = request if request is not None else {"id": request_id, "kind": "report", "set": "report",
                                                            "repetitions": 1, "prompt": prompt}
        self.manifest = {"version": 1, "phase": "report-after", "request_id": request_id, "mp4": [],
                         "figures": [], "attachments": []}
        self.use_defaults = False

    def attach(self, name: str, data: bytes, *, uploaded: bytes | None = None, listed: bool = True,
               in_fixtures: bool = True, in_request: bool = True):
        if in_fixtures:
            (self.fixtures / name).write_bytes(data)
        if listed:
            self.manifest["attachments"].append({"name": name, "sha256": sha256(data if uploaded is None else uploaded),
                                                 "file_id": "file-1"})
        if in_request:
            self.request.setdefault("attachments", []).append(name)

    def video(self, name: str, file: dict | None = None, *, listed: bool = True, valid: bool = True,
              binding: str | None = None, raw: bytes | None = None, listed_sha: str | None = None):
        """An MP4 entry and, with file or raw, its figures file; binding overrides the file's sha256."""
        mp4_sha = sha256(name.encode())
        self.manifest["mp4"].append({"name": name, "size": 1, "sha256": mp4_sha, "duration": 1.0,
                                     "video_codec": "h264", "valid": valid})
        if file is None and raw is None:
            return
        stem = name.removesuffix(".mp4")
        if raw is None:
            file = dict(file, video=name, sha256=binding if binding is not None else mp4_sha)
            # ASCII JSON, so a lone surrogate is written as an escape.
            raw = (json.dumps(file, indent=2) + "\n").encode()
        figures_name = f"{stem}.figures.json"
        (self.run_dir / figures_name).write_bytes(raw)
        if listed:
            self.manifest["figures"].append({"name": figures_name, "size": len(raw),
                                             "sha256": listed_sha if listed_sha is not None else sha256(raw)})

    def run(self, *extra: str, manifest_raw: bytes | None = None, env: dict | None = None, prefix=(),
            **streams):
        """Runs the script; streams replaces the captured stdout and stderr, prefix comes before it."""
        (self.run_dir / "manifest.json").write_bytes(
            manifest_raw if manifest_raw is not None else json.dumps(self.manifest).encode())
        args = [sys.executable, str(SCRIPT), str(self.run_dir)]
        if not self.use_defaults:
            self.requests.write_text(json.dumps({"version": 1, "requests": [self.request]}, ensure_ascii=False))
            args += ["--requests", str(self.requests), "--fixtures", str(self.fixtures)]
        streams = streams or {"stdout": subprocess.PIPE, "stderr": subprocess.PIPE}
        return subprocess.run([*prefix, *args, *extra], text=True, encoding="utf-8",
                              env={**os.environ, **(env or {})}, check=False, **streams)


def real_request(request_id: str) -> dict:
    return next(r for r in json.loads(REQUESTS.read_text(encoding="utf-8"))["requests"] if r["id"] == request_id)


class Base(unittest.TestCase):
    def report(self, result, code: int) -> dict:
        self.assertEqual(result.returncode, code, result.stderr)
        return json.loads(result.stdout)

    def refused(self, result, reason: str, *, prefix: bool = False):
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        lines = result.stderr.splitlines()
        self.assertEqual(len(lines), 1, result.stderr)
        if prefix:
            self.assertTrue(lines[0].startswith(f"material check: {reason}"), lines[0])
        else:
            self.assertEqual(lines[0], f"material check: {reason}")


class IssueCases(Base):
    def production_case(self) -> Case:
        request = real_request("report-production-h1")
        case = Case(self, request=request, request_id=request["id"])
        case.manifest["attachments"].append(
            {"name": "production-h1.csv", "sha256": sha256((FIXTURES / "production-h1.csv").read_bytes()),
             "file_id": "file-1"})
        case.use_defaults = True
        return case

    def test_passing_run(self):
        case = self.production_case()
        table = "production"
        months = [("jan", "1月", "820"), ("feb", "2月", "640"), ("mar", "3月", "910"), ("apr", "4月", "950"),
                  ("may", "5月", "980"), ("jun", "6月", "1020")]
        month_items = [item(i, t, "吨", cell(table, row, "产量（吨）")) for i, row, t in months]
        jan, jun = month_items[0], month_items[-1]
        plan = item("plan", "5000", "吨", quote("上半年的产量计划是5000吨"))
        overhaul = item("overhaul", "9", "天", quote("春节期间停产检修9天"))
        jan_rate = item("jan_rate", "97.2", "%", cell(table, "1月", "合格率"))
        jun_rate = item("jun_rate", "98.4", "%", cell(table, "6月", "合格率"))
        total = item("total", "5320", "吨", derive("sum", *month_items))
        growth = item("growth", "24.4", "%", derive("growth", jun, jan))
        rate_pp = item("rate_pp", "1.2", "个百分点", derive("pp-diff", jun_rate, jan_rate))
        items = [plan, overhaul, *month_items, jan_rate, jun_rate, total, growth, rate_pp]
        scenes = [
            scene("hook", "cover", [["上半年生产汇报"]]),
            scene("chapter 1 产量, scene 1 (key-number)", narration=[["上半年总产量5320吨", "计划5000吨"]],
                  items=["total", "plan"]),
            scene("chapter 1 产量, scene 2 (target-progress)", "target-progress", [["完成计划的106.4%"]],
                  items=["total", "plan"], progress={"actual": "total", "target": "plan", "display": "106.4%"}),
            scene("chapter 1 产量, scene 3 (table)", "table", [["1月产量820吨"]],
                  cells=[{"table": table, "row": "1月", "column": "产量（吨）", "display": "820"},
                         {"table": table, "row": "1月", "column": "合格率", "display": "97.2%"}]),
            scene("chapter 2 质量, scene 1 (key-number)", narration=[["合格率提高1.2个百分点", "产量增长24.4%"]],
                  items=["jun_rate", "jan_rate", "rate_pp", "growth", "jun", "jan", "overhaul"]),
            scene("summary", "summary", [["感谢各位"]]),
            scene("end-card", "end-card", []),
        ]
        case.video("report2026h1.mp4", figures(items, scenes))
        result = case.run()
        report = self.report(result, 0)
        self.assertEqual(report["request_id"], "report-production-h1")
        [video] = report["videos"]
        self.assertEqual((video["video"], video["figures"], video["listed"]),
                         ("report2026h1.mp4", "report2026h1.figures.json", True))
        expected = [("5000吨", "request"), ("9天", "request")]
        expected += [(f"{t}吨", "cell") for _, _, t in months]
        expected += [("97.2%", "cell"), ("98.4%", "cell"), ("5320吨", "derivation"), ("24.4%", "derivation"),
                     ("1.2个百分点", "derivation"), ("820", "cell"), ("97.2%", "cell"), ("106.4%", "derivation")]
        self.assertEqual(sorted((r["figure"], r["match"]) for r in video["results"]), sorted(expected))
        self.assertEqual({r["status"] for r in video["results"]}, {"matched"})
        self.assertEqual((video["unmatched"], video["review"], video["flags"]), (0, 0, []))
        self.assertEqual(result.stderr, "report2026h1.mp4: 16 matched, 0 review, 0 unmatched, 0 flagged\n")

    def test_1068_with_no_source(self):
        case = Case(self, "三季度完成销售额1260万元，同比增长18%。")
        where = "chapter 1 业绩, scene 1 (key-number)"
        sales = item("sales", "1260", "万元", quote("销售额1260万元"))
        last_year = item("sales_ly", "1068", "万", quote("去年同期1068万"))
        case.video("r.mp4", figures([sales, last_year], [scene(where, items=["sales", "sales_ly"])]))
        result = case.run()
        report = self.report(result, 1)
        unmatched = [r for r in report["videos"][0]["results"] if r["status"] == "unmatched"]
        self.assertEqual(len(unmatched), 1, unmatched)
        self.assertEqual(unmatched[0]["figure"], "1068万")
        self.assertIsNone(unmatched[0]["match"])
        self.assertIn(where, unmatched[0]["where"])
        self.assertIn("sales_ly", unmatched[0]["where"])
        self.assertEqual(result.stderr, "r.mp4: 1 matched, 0 review, 1 unmatched, 0 flagged\n")

    def test_unit_mismatch_1260_yi(self):
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("r.mp4", figures([item("sales", "1260", "亿元", quote("销售额1260亿元"))],
                                    [scene("chapter 1 业绩, scene 1 (key-number)", items=["sales"])]))
        report = self.report(case.run(), 1)
        [entry] = report["videos"][0]["results"]
        self.assertEqual((entry["figure"], entry["match"], entry["status"]), ("1260亿元", None, "unmatched"))

    def test_near_two_tenths_flagged(self):
        case = Case(self, "华东区占一半。")
        where = "chapter 1 区域, scene 1 (share)"
        case.video("r.mp4", figures([], [scene(where, "share", [["华东占比近两成"]])]))
        result = case.run()
        report = self.report(result, 0)
        self.assertEqual(report["videos"][0]["flags"], [{"text": "两成", "where": where}])
        self.assertEqual(result.stderr, "r.mp4: 0 matched, 0 review, 0 unmatched, 1 flagged\n")

    def test_mp4_binding(self):
        case = Case(self, "销售额1260万元。")
        case.video("r.mp4", figures([], [scene("hook", "cover")]), binding="0" * 64)
        self.refused(case.run(), "r.figures.json: sha256 differs from r.mp4 in the manifest")


def plain_figures() -> dict:
    return figures([item("sales", "1260", "万元", quote("销售额1260万元"))],
                   [scene("chapter 1 业绩, scene 1 (key-number)", items=["sales"])])


class Refusals(Base):
    PROMPT = "三季度完成销售额1260万元。"

    def case(self) -> Case:
        return Case(self, self.PROMPT)

    def test_manifest_unparsable(self):
        case = self.case()
        self.refused(case.run(manifest_raw=b"{not json"), "manifest.json does not parse", prefix=True)

    def test_manifest_missing_mp4(self):
        case = self.case()
        del case.manifest["mp4"]
        self.refused(case.run(), "manifest.json: mp4 is missing")

    def test_manifest_request_id_not_string(self):
        case = self.case()
        case.manifest["request_id"] = 7
        self.refused(case.run(), "manifest.json: request_id is not a string")

    def test_manifest_names_every_bad_field(self):
        case = self.case()
        del case.manifest["request_id"]
        del case.manifest["figures"]
        case.manifest["mp4"] = {}
        self.refused(case.run(), "manifest.json: request_id is missing; mp4 is not a list; figures is missing")

    def test_no_valid_mp4(self):
        case = self.case()
        case.video("r.mp4", plain_figures(), valid=False)
        self.refused(case.run(), f"no valid MP4 in {case.run_dir}")

    def test_listed_figures_differ_from_manifest(self):
        case = self.case()
        case.video("r.mp4", plain_figures(), listed_sha="f" * 64)
        self.refused(case.run(), "r.figures.json does not match the manifest")

    def test_figures_unparsable(self):
        case = self.case()
        case.video("r.mp4", raw=b"{oops")
        self.refused(case.run(), "r.figures.json: does not parse", prefix=True)

    def test_figures_wrong_version(self):
        case = self.case()
        case.video("r.mp4", dict(plain_figures(), version=2))
        self.refused(case.run(), "r.figures.json: version: is not 1")

    def test_display_not_text_plus_unit(self):
        case = self.case()
        file = plain_figures()
        file["items"][0]["display"] = "1260亿元"
        case.video("r.mp4", file)
        self.refused(case.run(), "r.figures.json: items[0].display: is not text + unit")

    def test_derivation_names_no_item(self):
        case = self.case()
        file = plain_figures()
        sales = file["items"][0]
        file["items"].append(item("g", "18", "%", {"op": "growth", "of": ["sales", "nope"],
                                                   "operands": [sales["display"], "1068万元"]}))
        case.video("r.mp4", file)
        self.refused(case.run(), "r.figures.json: items[1].source.of[1]: names no item")

    def test_derivation_operand_differs(self):
        case = self.case()
        file = plain_figures()
        file["items"].append(item("g", "18", "%", {"op": "growth", "of": ["sales", "sales"],
                                                   "operands": ["1260万元", "1068万元"]}))
        case.video("r.mp4", file)
        self.refused(case.run(), "r.figures.json: items[1].source.operands[1]: is not the display of sales")

    def test_progress_names_no_item(self):
        for key in ("actual", "target"):
            with self.subTest(key=key):
                case = self.case()
                file = plain_figures()
                progress = {"actual": "sales", "target": "sales", "display": "100%"}
                progress[key] = "nope"
                file["scenes"].append(scene("chapter 1 业绩, scene 2 (target-progress)", "target-progress",
                                            progress=progress))
                case.video("r.mp4", file)
                self.refused(case.run(), f"r.figures.json: scenes[1].progress.{key}: names no item")

    def test_request_missing(self):
        case = Case(self, self.PROMPT, request_id="other")
        case.manifest["request_id"] = REQUEST_ID
        case.video("r.mp4", plain_figures())
        self.refused(case.run(), f"request {REQUEST_ID} is not in {case.requests}")

    def test_attachment_missing_from_fixtures(self):
        case = self.case()
        case.attach("t.csv", "区域,门店数（家）\n华东,36\n".encode(), in_fixtures=False)
        case.video("r.mp4", plain_figures())
        self.refused(case.run(), f"attachment t.csv is not in {case.fixtures}")

    def test_attachment_without_manifest_entry(self):
        case = self.case()
        case.attach("t.csv", "区域,门店数（家）\n华东,36\n".encode(), listed=False)
        case.video("r.mp4", plain_figures())
        self.refused(case.run(), "attachment t.csv has no entry in manifest.json")

    def test_attachment_hash_differs(self):
        case = self.case()
        case.attach("t.csv", "区域,门店数（家）\n华东,36\n".encode(), uploaded="区域,门店数（家）\n华东,37\n".encode())
        case.video("r.mp4", plain_figures())
        self.refused(case.run(), "t.csv differs from the uploaded file")

    def test_reader_refusal(self):
        case = self.case()
        case.attach("t.csv", "区域,门店数（家）\n华东,36\n".encode("gbk"))
        case.video("r.mp4", plain_figures())
        self.refused(case.run(), "the table reader refused t.csv: refusal: t.csv: is not UTF-8; save it as CSV UTF-8")

    def test_reader_failure(self):
        case = self.case()
        case.attach("t.csv", "区域,门店数（家）\n华东,36\n".encode())
        case.video("r.mp4", plain_figures())
        missing = case.run_dir.parent / "no-such-reader.py"
        self.refused(case.run(env={"MATERIAL_CHECK_READER": str(missing)}), "the table reader failed: ", prefix=True)


def with_item(extra: dict) -> dict:
    """plain_figures() with one more item after sales."""
    file = plain_figures()
    file["items"].append(extra)
    return file


SALES = item("sales", "1260", "万元", quote("销售额1260万元"))


class KitInvariants(Base):
    """A figures file must hold the kit's item invariants (remotion-template/bin/report-data.mjs)."""

    def refuses(self, file: dict, reason: str):
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("r.mp4", file)
        self.refused(case.run(), f"r.figures.json: {reason}")

    def test_id_not_kit_id(self):
        self.refuses(with_item(item("Growth", "18", "%", quote("增长18%"))), "items[1].id: is not a kit item id")

    def test_unit_with_digit(self):
        self.refuses(with_item(item("n", "12", "6", quote("126"))),
                     "items[1].unit: holds a number, control, format, private-use, surrogate or default-ignorable "
                     "character")

    def test_unit_starting_with_space(self):
        self.refuses(with_item(item("n", "12", " 元", quote("12 元"))),
                     "items[1].unit: starts with a space, a point or a sign")

    def test_unknown_op(self):
        self.refuses(with_item(item("g", "18", "%", {"op": "mean", "of": ["sales", "sales"],
                                                     "operands": ["1260万元", "1260万元"]})),
                     "items[1].source.op: is not one of sum, diff, product, ratio, growth, pp-diff")

    def test_empty_of(self):
        self.refuses(with_item(item("total", "0", "万元", {"op": "sum", "of": [], "operands": []})),
                     "items[1].source.of: has 0 items; sum takes 2 to 50")

    def test_three_operands_for_growth(self):
        self.refuses(with_item(item("g", "18", "%", derive("growth", SALES, SALES, SALES))),
                     "items[1].source.of: has 3 items; growth takes exactly 2")

    def test_self_reference(self):
        self.refuses(with_item(item("g", "18", "%", {"op": "growth", "of": ["g", "sales"],
                                                     "operands": ["18%", "1260万元"]})),
                     "items[1].source.of[0]: names the item itself")

    def test_cycle(self):
        x_source = {"op": "growth", "of": ["y", "sales"], "operands": ["2%", "1260万元"]}
        y_source = {"op": "growth", "of": ["x", "sales"], "operands": ["1%", "1260万元"]}
        file = with_item(item("x", "1", "%", x_source))
        file["items"].append(item("y", "2", "%", y_source))
        self.refuses(file, "items[1].source.of: depends on itself through a cycle")


CLOSE_STDOUT = "import os, sys; os.close(1); os.execv(sys.argv[1], sys.argv[1:])"


class ExitCodes(Base):
    """Exit 1 means only an unmatched figure or a missing figures file."""

    def passing(self) -> Case:
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("r.mp4", plain_figures())
        return case

    def test_lone_surrogate_item_id(self):
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("r.mp4", with_item(item("\ud800", "1260", "万元", quote("1260万元"))))
        self.refused(case.run(), "r.figures.json: items[1].id: is not a kit item id")

    def test_lone_surrogate_request_id(self):
        case = self.passing()
        case.manifest["request_id"] = "\ud800"
        self.refused(case.run(), f"request \\ud800 is not in {case.requests}")

    def test_stdout_closed(self):
        result = self.passing().run(prefix=[sys.executable, "-c", CLOSE_STDOUT], stderr=subprocess.PIPE)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stderr, "material check: internal error: OSError: the stream is closed\n")

    def test_stdout_broken_pipe(self):
        read_end, write_end = os.pipe()
        os.close(read_end)
        try:
            result = self.passing().run(stdout=write_end, stderr=subprocess.PIPE)
        finally:
            os.close(write_end)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stderr.splitlines(), ["material check: internal error: BrokenPipeError: "
                                                      "[Errno 32] Broken pipe"])


class Coverage(Base):
    def test_video_without_figures_file(self):
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("a.mp4", plain_figures())
        case.video("b.mp4")
        result = case.run()
        report = self.report(result, 1)
        a, b = report["videos"]
        self.assertEqual((a["video"], a["figures"], [r["status"] for r in a["results"]]),
                         ("a.mp4", "a.figures.json", ["matched"]))
        self.assertEqual((b["video"], b["figures"]), ("b.mp4", None))
        self.assertFalse(b["listed"])
        self.assertEqual([r["status"] for r in b["results"]], ["no figures file"])
        self.assertEqual(b["unmatched"], 1)
        self.assertEqual(result.stderr.splitlines(), ["a.mp4: 1 matched, 0 review, 0 unmatched, 0 flagged",
                                                      "b.mp4: 0 matched, 0 review, 1 unmatched, 0 flagged"])

    def test_unlisted_figures_file(self):
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("r.mp4", plain_figures(), listed=False)
        report = self.report(case.run(), 0)
        self.assertEqual((report["videos"][0]["figures"], report["videos"][0]["listed"]), ("r.figures.json", False))

    def test_listed_figures_file_absent(self):
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("r.mp4", plain_figures())
        (case.run_dir / "r.figures.json").unlink()
        report = self.report(case.run(), 1)
        [video] = report["videos"]
        self.assertEqual((video["figures"], video["listed"], [r["status"] for r in video["results"]]),
                         (None, True, ["no figures file"]))

    def test_two_figures_files_reported_separately(self):
        case = Case(self, "三季度完成销售额1260万元。")
        case.video("a.mp4", plain_figures())
        case.video("b.mp4", figures([item("x", "1068", "万元", quote("1068万元"))], [scene("summary", "summary",
                                                                                            items=["x"])]))
        case.video("c.mp4", plain_figures(), valid=False)
        result = case.run()
        report = self.report(result, 1)
        self.assertEqual([v["video"] for v in report["videos"]], ["a.mp4", "b.mp4"])
        a, b = report["videos"]
        self.assertEqual([(r["figure"], r["status"]) for r in a["results"]], [("1260万元", "matched")])
        self.assertEqual([(r["figure"], r["status"]) for r in b["results"]], [("1068万元", "unmatched")])
        self.assertEqual(result.stderr.splitlines(), ["a.mp4: 1 matched, 0 review, 0 unmatched, 0 flagged",
                                                      "b.mp4: 0 matched, 0 review, 1 unmatched, 0 flagged"])


class RequestRule(Base):
    def check(self, prompt: str, text: str, unit: str, expected: str | None):
        case = Case(self, prompt)
        case.video("r.mp4", figures([item("x", text, unit, quote(prompt))],
                                    [scene("chapter 1 业绩, scene 1 (key-number)", items=["x"])]))
        result = case.run()
        report = self.report(result, 0 if expected else 1)
        [entry] = report["videos"][0]["results"]
        self.assertEqual((entry["figure"], entry["match"], entry["status"]),
                         (f"{text}{unit}", expected, "matched" if expected else "unmatched"))

    def test_thousands_separator(self):
        self.check("完成销售额1,260万元。", "1260", "万元", "request")

    def test_zero_width_space(self):
        self.check("完成销售额12​60万元。", "1260", "万元", "request")

    def test_default_ignorable_outside_cf(self):
        # U+034F COMBINING GRAPHEME JOINER is Mn, so only DEFAULT_IGNORABLE deletes it.
        self.check("完成销售额12͏60万元。", "1260", "万元", "request")

    def test_no_match_inside_longer_number(self):
        self.check("完成销售额1260万元。", "260", "万元", None)

    def test_magnitude_after_unit(self):
        self.check("规模达到1260万亿元。", "1260", "万", None)

    def test_empty_unit_before_magnitude(self):
        self.check("完成销售额1260万元。", "1260", "", None)

    def test_half(self):
        self.check("新签客户42家，其中华东区占一半。", "50", "%", "request")

    def test_unit_prefix(self):
        self.check("完成销售额1260万元。", "1260", "万", "request")

    def test_format_character_outside_default_ignorable(self):
        # U+0600 ARABIC NUMBER SIGN is Cf and not default-ignorable, so only the Cf deletion removes it.
        self.check("完成销售额12\u060060万元。", "1260", "万元", "request")

    def test_sign_before(self):
        self.check("利润率为-5%。", "5", "%", None)

    def test_point_before(self):
        self.check("占比为0.5%。", "5", "%", None)

    def test_grouping_after_digit_before(self):
        self.check("完成销售额1 260万元。", "260", "万元", None)

    def test_year_range(self):
        self.check("2025-2026年的计划。", "2026", "年", None)

    def test_empty_unit_before_point_and_digit(self):
        self.check("合格率为97.2。", "97", "", None)

    def test_empty_unit_before_percent_sign(self):
        self.check("同比增长50%。", "50", "", None)

    def test_empty_unit_before_space_and_digit(self):
        self.check("编号为18 5。", "18", "", None)


def csv_bytes(header: str, row: str) -> bytes:
    return f"区域,{header}\n华东,{row}\n".encode()


class CellRule(Base):
    def check(self, header: str, value: str, text: str, unit: str, status: str, code: int):
        case = Case(self, "请根据附件做汇报。")
        case.attach("t.csv", csv_bytes(header, value))
        case.video("r.mp4", figures([item("x", text, unit, cell("t", "华东", header))],
                                    [scene("chapter 1 区域, scene 1 (key-number)", items=["x"])]))
        report = self.report(case.run(), code)
        [entry] = report["videos"][0]["results"]
        self.assertEqual((entry["figure"], entry["status"]), (f"{text}{unit}", status))
        self.assertEqual(entry["match"], "cell" if status == "matched" else None)
        return report["videos"][0]

    def test_header_unit(self):
        self.check("产量（吨）", "820", "820", "吨", "matched", 0)

    def test_magnitude_before_header_unit(self):
        self.check("产量（吨）", "820", "820", "万吨", "unmatched", 1)

    def test_unit_prefix_of_header_unit(self):
        self.check("销售额（万元）", "866", "866", "万", "matched", 0)

    def test_empty_unit_against_header_unit(self):
        self.check("门店数（家）", "36", "36", "", "unmatched", 1)

    def test_no_unit_header_gives_review(self):
        video = self.check("门店数", "36", "36", "家", "review", 0)
        self.assertEqual((video["review"], video["unmatched"]), (1, 0))

    def test_empty_unit_against_no_unit_header(self):
        self.check("门店数", "36", "36", "", "matched", 0)

    def test_ascii_parenthesis_header(self):
        self.check("销售额(万元)", "866", "866", "万元", "matched", 0)

    def test_prefix_before_magnitude_in_header_unit(self):
        self.check("销售额（万亿元）", "866", "866", "万", "unmatched", 1)

    def test_no_unit_against_header_unit(self):
        self.check("销售额（万元）", "866", "866", "", "unmatched", 1)

    def test_scene_cell_at_row_and_column_of_no_attachment(self):
        case = Case(self, "请根据附件做汇报。")
        case.attach("t.csv", csv_bytes("销售额（万元）", "866"))
        where = "chapter 1 区域, scene 1 (table)"
        case.video("r.mp4", figures([], [scene(where, "table", cells=[
            {"table": "三季度销售", "row": "华东", "column": "销售额", "display": "866"},
            {"table": "t-copy", "row": "华东", "column": "销售额（万元）", "display": "866"},
        ])]))
        report = self.report(case.run(), 1)
        results = report["videos"][0]["results"]
        self.assertEqual([(r["figure"], r["match"], r["status"]) for r in results],
                         [("866", None, "unmatched"), ("866", "cell", "matched")])
        self.assertIn("三季度销售", results[0]["where"])
        self.assertIn(where, results[0]["where"])


def openpyxl_importable() -> bool:
    # The script runs the reader under -I with this interpreter, so probe it the same way.
    probe = subprocess.run([sys.executable, "-I", "-c", "import openpyxl"], capture_output=True, check=False)
    return probe.returncode == 0


class Xlsx(Base):
    def test_q3_regions_sales_cell(self):
        if not openpyxl_importable():
            self.skipTest("openpyxl cannot be imported")
        request = real_request("report-stores-q3")
        case = Case(self, request=request, request_id=request["id"])
        case.manifest["attachments"].append(
            {"name": "q3-regions.xlsx", "sha256": sha256((FIXTURES / "q3-regions.xlsx").read_bytes()),
             "file_id": "file-1"})
        case.use_defaults = True
        case.video("q3.mp4", figures([item("east", "866", "万元", cell("q3", "华东", "销售额（万元）"))],
                                     [scene("chapter 1 区域, scene 1 (key-number)", items=["east"])]))
        report = self.report(case.run(), 0)
        [entry] = report["videos"][0]["results"]
        self.assertEqual((entry["figure"], entry["match"], entry["status"]), ("866万元", "cell", "matched"))


class Flags(Base):
    def flags(self, narration, label: str = "x") -> list:
        case = Case(self, "完成销售额1260万元。")
        case.video("r.mp4", figures([item("x", "1260", "万元", quote("1260万元"), label=label)],
                                    [scene("chapter 1 业绩, scene 1 (key-number)", narration=narration,
                                           items=["x"])]))
        result = case.run()
        return self.report(result, 0)["videos"][0]["flags"]

    def test_flagged(self):
        where = "chapter 1 业绩, scene 1 (key-number)"
        for phrase, text in [("占比近两成", "两成"), ("增长三倍", "三倍"), ("华东占一半", "一半"),
                             ("新开二十多家门店", "二十多家"), ("提高百分之十二", "百分之十二"),
                             ("完成三分之一", "三分之一"), ("投入两千万", "两千万"), ("产量翻一番", "翻一番")]:
            with self.subTest(phrase=phrase):
                self.assertEqual(self.flags([[phrase]]), [{"text": text, "where": where}])

    def test_label_flagged_with_item_id(self):
        flags = self.flags([["销售额1260万元"]], label="销售额增长三倍")
        self.assertEqual(len(flags), 1, flags)
        self.assertEqual(flags[0]["text"], "三倍")
        self.assertIn("x", flags[0]["where"])

    def test_blocks_joined_sentences_split(self):
        where = "chapter 1 业绩, scene 1 (key-number)"
        self.assertEqual(self.flags([["增长三", "倍"]]), [{"text": "三倍", "where": where}])
        self.assertEqual(self.flags([["增长三"], ["倍数"]]), [])

    def test_not_flagged_ordinal(self):
        self.assertEqual(self.flags([["华东排第一名"]]), [])

    def test_not_flagged_after_digit(self):
        self.assertEqual(self.flags([["完成销售额1260万元"]]), [])

    def test_not_flagged_date_and_word(self):
        self.assertEqual(self.flags([["九月十五日", "大家一起努力"]]), [])


if __name__ == "__main__":
    unittest.main()

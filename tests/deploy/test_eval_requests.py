# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2026 Open Computer Use Contributors
"""The evaluation request set: its bytes, its shape, its counts, the confirmed report content
and the prompts' wording rules."""

from __future__ import annotations

from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
REQUESTS = ROOT / "deploy" / "eval" / "requests.json"
FIXTURES = ROOT / "deploy" / "eval" / "fixtures"

ID_PATTERN = re.compile(r"[a-z0-9-]{3,40}")
KIND_COUNTS = {"explainer": 5, "course": 1, "promo": 1, "report": 7}
# By set; None is the explainer comparison.
TOTAL_RUNS = {None: 13, "report": 10, "report-smoke": 1}
FORBIDDEN = ("remotion", "kit", "skill", "技能", "/")

# The entries without set, in file order: the sha256 of each entry's text in e3be359's requests.json,
# from the four spaces before { through }, without the comma or the line break after it.
EXISTING_ENTRIES = {
    "explainer-sky-blue": "192c18a1c3358508744624b04aff0befc843f41817cde9804592bcb78b451ddd",
    "explainer-fever-immunity": "466b71b6d2f148a023382540819c5fc70c640a7ff0470df1e7453135c941e413",
    "explainer-bread-browning": "7f86b1705b0364875189c668b9f7b17127fae2075c5195bc8d1e60f93369abe4",
    "explainer-four-seasons": "749b505b5ed5f7d53df7472ce978192aad7eb5802a5bc732a08d270eca071055",
    "explainer-phone-fast-charging": "9bd43e7f5e1c2f5ee73bc216a90f0dc79db4660b10d33941a209ecb66992ceb4",
    "course-phishing-email": "75c742cc507709ca575573c716987e3d36e3c74fa45e05ad78d115076a0e3754",
    "promo-lunch-fitness-class": "be32bf39a026a7feda5227ac402a3a022baf5bd0f9023aa7cee286517a05b9c8",
    "report-sales-q3": "eb2d2e362c6e133fb3dd7a4dd3f17a709080d0b4a9b14ae88b34f1396763cda3",
}

# The report comparison's entries, in file order, without their prompts. The entries, the prompts and
# the attachments are the ones the user confirmed:
# https://github.com/DankerMu/open-webui/issues/954#issuecomment-7255341285
NEW_ENTRIES = [
    {"id": "report-sales-review", "kind": "report", "set": "report", "repetitions": 2},
    {"id": "report-hr-h1", "kind": "report", "set": "report", "repetitions": 2},
    {"id": "report-erp-progress", "kind": "report", "set": "report", "repetitions": 2},
    {"id": "report-production-h1", "kind": "report", "set": "report", "repetitions": 2,
     "attachments": ["production-h1.csv"]},
    {"id": "report-stores-q3", "kind": "report", "set": "report", "repetitions": 2,
     "attachments": ["q3-regions.xlsx"]},
    {"id": "report-unclear", "kind": "report", "set": "report-smoke", "repetitions": 1},
]
# The sha256 of each prompt's UTF-8 bytes, and of each attachment's bytes.
PROMPT_SHA256 = {
    "report-sales-review": "1b6cfd8fbcb22cc0b193b4a4a7b053a362123f9c4bdaf178563b1e0c32617e52",
    "report-hr-h1": "ef8cdab034cdb006ea0502b4a04045a96f1a46ae5c5954ac6e00bae032d311e4",
    "report-erp-progress": "0e44974af5a64328382a6dec4a817a4e962dda8a9a3bac47adbff295305adf6f",
    "report-production-h1": "9b7e6e1c62b124f52625b5a5e20683f6b7ee99fadc06da834bb7b9fcda14c3ff",
    "report-stores-q3": "a94b19918e1a28d2617e2285f8c0c96ec290027977450463e4f89dd16faea32f",
    "report-unclear": "ba5f8985873ac0e58e957a8cd4d7420af893d310846c7cf20eaf36c44051f96c",
}
ATTACHMENT_SHA256 = {
    "production-h1.csv": "4122e08a1dc7b4e856ddb9344ceab5ce700a404d40ba8f1f0d52b857c8206bc9",
    "q3-regions.xlsx": "dfe77a3743049d39d15d037a9d1fdbb525232a2f69ba2fc2a5097c34b5d2d31d",
}


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def load_requests() -> dict:
    return json.loads(REQUESTS.read_text(encoding="utf-8"))


class EvalRequestSetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.data = load_requests()
        cls.requests = cls.data["requests"]

    def test_top_level_shape(self) -> None:
        self.assertEqual(set(self.data), {"version", "requests"})
        self.assertIs(type(self.data["version"]), int)
        self.assertEqual(self.data["version"], 1)
        self.assertIsInstance(self.requests, list)
        for request in self.requests:
            if "set" not in request:
                self.assertEqual(set(request), {"id", "kind", "repetitions", "prompt"}, request)

    def test_file_format(self) -> None:
        self.assertEqual(REQUESTS.read_bytes(),
                         (json.dumps(self.data, ensure_ascii=False, indent=2) + "\n").encode())
        self.assertTrue(REQUESTS.read_bytes().startswith(b'{\n  "version": 1,\n  "requests": [\n'))

    def test_existing_entries_keep_their_bytes(self) -> None:
        ids = list(EXISTING_ENTRIES)
        self.assertEqual([request["id"] for request in self.requests[:len(ids)]], ids)
        self.assertEqual([request["id"] for request in self.requests if "set" not in request], ids)
        texts = re.findall(rb"^    \{\n.*?^    \}", REQUESTS.read_bytes(), re.MULTILINE | re.DOTALL)
        self.assertEqual([sha256(text) for text in texts[:len(ids)]], list(EXISTING_ENTRIES.values()))

    def test_new_entries_come_last_with_their_confirmed_keys_and_values(self) -> None:
        new = self.requests[-len(NEW_ENTRIES):]
        self.assertEqual([request["id"] for request in new], [entry["id"] for entry in NEW_ENTRIES])
        for request, entry in zip(new, NEW_ENTRIES, strict=True):
            self.assertEqual(set(request), {*entry, "prompt"}, entry["id"])
            self.assertEqual({key: request[key] for key in entry}, entry)

    def test_new_prompts_are_the_confirmed_text(self) -> None:
        self.assertEqual({request["id"]: sha256(request["prompt"].encode())
                          for request in self.requests if "set" in request}, PROMPT_SHA256)

    def test_fixtures_hold_exactly_the_confirmed_attachments(self) -> None:
        # .DS_Store: Finder may add it to a working copy; Git ignores it.
        paths = sorted(path for path in FIXTURES.glob("*") if path.name != ".DS_Store")
        self.assertEqual([path.name for path in paths], sorted(ATTACHMENT_SHA256))
        self.assertEqual({path.name: sha256(path.read_bytes()) for path in paths}, ATTACHMENT_SHA256)

    def test_ids_are_well_formed_and_unique(self) -> None:
        ids = [request["id"] for request in self.requests]
        for request_id in ids:
            self.assertIsInstance(request_id, str)
            self.assertIsNotNone(ID_PATTERN.fullmatch(request_id), request_id)
        self.assertEqual(len(ids), len(set(ids)), ids)

    def test_kind_counts(self) -> None:
        self.assertEqual(Counter(request["kind"] for request in self.requests), KIND_COUNTS)

    def test_repetitions_and_total_runs(self) -> None:
        runs = Counter()
        for request in self.requests:
            expected = 2 if request["kind"] == "explainer" or request.get("set") == "report" else 1
            self.assertIs(type(request["repetitions"]), int, request["id"])
            self.assertEqual(request["repetitions"], expected, request["id"])
            runs[request.get("set")] += request["repetitions"]
        self.assertEqual(runs, TOTAL_RUNS)

    def test_prompt_length(self) -> None:
        self.assertEqual(sum("set" in request for request in self.requests), 6)
        for request in self.requests:
            prompt = request["prompt"]
            self.assertIsInstance(prompt, str, request["id"])
            if "set" in request:
                instruction, _, manuscript = prompt.partition("\n\n")
                # An empty instruction has no lines, so this also refuses it.
                self.assertEqual(instruction.splitlines(), [instruction], request["id"])
                length = len("".join(manuscript.split()))
                self.assertGreaterEqual(length, 500, request["id"])
                self.assertLessEqual(length, 1000, request["id"])
            else:
                self.assertGreaterEqual(len(prompt), 20, request["id"])
                self.assertLessEqual(len(prompt), 200, request["id"])

    def test_prompts_name_no_tool_skill_or_path(self) -> None:
        for request in self.requests:
            lowered = request["prompt"].lower()
            for word in FORBIDDEN:
                self.assertNotIn(word, lowered, request["id"])


if __name__ == "__main__":
    unittest.main()

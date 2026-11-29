# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2026 Open Computer Use Contributors
"""The evaluation driver (#818): request body, ledger, preflight, waiting, outputs, outcomes and redaction.

The driver runs against a fake WebUI on 127.0.0.1 and recording stubs for docker
and df on PATH. Most tests import driver.py in-process so the poll and retry
intervals can be shortened; the run.sh tests run the real entry point.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import redirect_stderr, redirect_stdout
import errno
import hashlib
import importlib.util
import io
from itertools import repeat
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import unittest
from unittest import mock
import urllib.error
import uuid

from test_eval_cleanup import FLOCK_SHIM
from test_eval_requests import ATTACHMENT_SHA256, NEW_ENTRIES
from support import (
    DEFAULT_RELEASE_IMAGES,
    ROOT,
    RUNTIME_IMAGE_VARS,
    synthetic_inventory,
    write_inventory,
)

EVAL_DIR = ROOT / "deploy" / "eval"
DRIVER_PATH = EVAL_DIR / "driver.py"
RUN = EVAL_DIR / "run.sh"
REQUESTS = json.loads((EVAL_DIR / "requests.json").read_text(encoding="utf-8"))["requests"]
FIRST = REQUESTS[0]
MODEL = "qwen3.8-27b"
ROLES = ("workspace", "computer-use-server", "open-webui", "postgres")
STACK_NAMES = ("OCU_INTERNAL_TOKEN", "MCP_API_KEY", "WEBUI_SECRET_KEY", "POSTGRES_PASSWORD",
               "ADMIN_EMAIL", "ADMIN_PASSWORD", "ADAPTER_TOKEN")
ADMIN_EMAIL = "eval-admin@ocu-eval.local"
STACK = {
    "OCU_INTERNAL_TOKEN": "fake-drv-internal-token",
    "MCP_API_KEY": "fake-drv-mcp-key",
    "WEBUI_SECRET_KEY": "fake-drv-webui-secret",
    "POSTGRES_PASSWORD": "fake-drv-postgres-password",
    "ADMIN_EMAIL": ADMIN_EMAIL,
    "ADMIN_PASSWORD": "fake-drv-admin-password",
    "ADAPTER_TOKEN": "fake-drv-adapter-token",
}
# Distinct from every stack value, so dropping it from the redaction set is visible.
PLANTED_KEY = "fake-drv-provider-key"
SESSION_PREFIX = "fake-drv-session-token-"
IMAGE_IDS = {role: "sha256:" + hashlib.sha256(role.encode()).hexdigest() for role in ROLES}
FLOOR_BYTES = 15 * 1024 ** 3
PLENTY_KB = 40 * 1024 ** 2
LOW_KB = 10 * 1024 ** 2
VALID_PROBE = {"streams": [{"codec_type": "video", "codec_name": "h264"},
                           {"codec_type": "audio", "codec_name": "aac"}],
               "format": {"duration": "12.500000"}}
MANIFEST_KEYS = {
    "version", "phase", "request_id", "kind", "repetition", "attempt", "chat_id", "release",
    "webui_image_id", "models", "started_at", "elapsed_seconds", "outcome", "failure_class",
    "failure_reason", "check", "counts", "mp4", "figures", "skipped_outputs", "attachments"}
MP4_BYTES = b"\x00\x00\x00\x18ftypmp42fake-mp4-body"


def load_driver():
    spec = importlib.util.spec_from_file_location("ocu_eval_driver_under_test", DRIVER_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


DRIVER = load_driver()


DOCKER_STUB = r'''#!__PYTHON__
import json, os, sys
state = os.environ["EVAL_STUB_STATE"]
args = sys.argv[1:]
def load(name, default=None):
    path = os.path.join(state, name)
    if not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as stream:
        return json.load(stream)
secrets = load("secrets.json", [])
names = load("watched.json", [])
with open(os.path.join(state, "calls.jsonl"), "a", encoding="utf-8") as log:
    log.write(json.dumps({"tool": "docker", "argv": args,
                          "env_names": sorted(name for name in names if name in os.environ),
                          "env_secret": any(value in os.environ.get(name, "") for value in secrets
                                            for name in os.environ)}) + "\n")
if args[:1] == ["info"]:
    print(json.dumps({"DockerRootDir": os.environ["EVAL_STUB_DOCKER_ROOT"], "ID": "stub-daemon"}))
elif args[:2] == ["image", "inspect"]:
    image = load("images.json", {}).get(args[-1])
    if image is None:
        print("Error: No such image: " + args[-1], file=sys.stderr)
        sys.exit(1)
    print(image)
elif args[:2] == ["container", "inspect"]:
    container = load("containers.json", {}).get(args[-1])
    if container is None:
        print("Error: No such container: " + args[-1], file=sys.stderr)
        sys.exit(1)
    print(("true" if container["running"] else "false") + " " + container["image"])
elif args == ["exec", "ocu-eval-computer-use-server", "printenv", "TTS_MODEL"]:
    print("mimo-v2.5-tts")
elif args[:1] == ["run"] and "ffprobe" in args:
    source = args[args.index("-v") + 1].split(":")[0]
    name = args[-1].rsplit("/", 1)[1]
    if not os.path.isfile(os.path.join(source, name)):
        print("No such file", file=sys.stderr)
        sys.exit(1)
    print(json.dumps(load("probes.json", {}).get(name, __VALID__)))
else:
    print("docker stub: unexpected call", file=sys.stderr)
    sys.exit(97)
'''

DF_STUB = r'''#!__PYTHON__
import json, os, sys
state = os.environ["EVAL_STUB_STATE"]
with open(os.path.join(state, "calls.jsonl"), "a", encoding="utf-8") as log:
    log.write(json.dumps({"tool": "df", "argv": sys.argv[1:]}) + "\n")
available = int(os.environ["EVAL_STUB_DF_KB"])
print("Filesystem     1024-blocks      Used Available Capacity Mounted on")
print(f"/dev/stub        999999999 100000000 {available}      10% {sys.argv[-1]}")
'''


def call(name, call_id, arguments="{}", status="completed"):
    return {"type": "function_call", "name": name, "call_id": call_id, "arguments": arguments,
            "status": status}


def result(call_id, text):
    return {"type": "function_call_output", "call_id": call_id,
            "output": [{"type": "input_text", "text": text}], "status": "completed"}


def message_item(*texts) -> dict:
    """One message item of an output, with one part per text."""
    return {"type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": text} for text in texts]}


def reasoning_item(text) -> dict:
    return {**message_item(text), "type": "reasoning", "summary": None}


def turn(*output, **fields) -> dict:
    """A finished message as WebUI stores it: content joins the text of every message item."""
    texts = ["".join(part["text"] for part in item["content"]) for item in output if item["type"] == "message"]
    return {"done": True, "content": "\n".join(texts), "output": list(output), **fields}


# `kit status` outputs as remotion-template/bin/status.mjs prints them (one bash_tool result each).
CHECK_PASSED = ("kit status: check passed\n"
                "contact sheet: /home/assistant/project/.kit/check/sheet.png\n"
                "  tile 1 (top left): scene 1, frame 30\n")
CHECK_FAILED = ("kit status: check failed (2 reasons)\n"
                "  scene 2: caption overflows its box\n  scene 3: no narration\n")
CHECK_DIED = "kit status: check died without an exit (pid 41); see .kit/check/log\n"
RENDER_FAILED = "kit status: render failed with exit 1 (1 reasons)\n  chromium crashed\n"
RENDER_DIED = "kit status: render died without an exit (pid 77); see .kit/render/log\n"
RENDER_SUCCEEDED = "kit status: render succeeded: /home/assistant/outputs/video.mp4\n"
NO_CHECK = "kit status: no check has run; run node bin/kit.mjs check\n"


def kit_output(*texts) -> list:
    """bash_tool calls whose results are these kit outputs, in call order."""
    output = []
    for number, text in enumerate(texts):
        output += [call("bash_tool", f"k{number}"), result(f"k{number}", text)]
    return output


def kit_message(*texts) -> dict:
    return {"done": True, "content": "done", "output": kit_output(*texts)}


def scenario(**overrides):
    """One fake chat: the assistant message the WebUI ends with, and how its task behaves."""
    base = {
        # None leaves the message out of the chat; any other non-object is stored in its place.
        "message": {"done": True, "content": "done",
                    "output": [call("bash_tool", "c1"), result("c1", "rendered")]},
        "busy_polls": 0,          # polls that still list a task before the list empties
        "until_stop": False,      # the task list empties only after the stop endpoint
        "tasks_status": None,     # an HTTP status every task-list GET answers with
        "chat_status": None,      # an HTTP status the chat GET answers with
        "drop_answer": False,     # create the chat, then close the POST without answering
        "post_status": None,      # create the chat, then answer the POST with this HTTP status
        "forget": False,          # drop the chat right after creating it: later GETs do not find it
        # By name: the bytes, ("sparse", size), ("symlink", target), ("directory",) or ("fifo",).
        # A ("symlink", target) in place of the dict makes the outputs directory itself a symlink;
        # None leaves it out, as OCU does until it creates a sandbox or imports an upload.
        "outputs": {"video.mp4": MP4_BYTES},
    }
    base.update(overrides)
    return base


def multipart_parts(content_type: str, raw: bytes) -> list[tuple[dict[str, str], bytes]]:
    """(headers, content) of each part, split on the exact delimiter bytes; [] for a malformed body."""
    match = re.fullmatch(r"multipart/form-data; boundary=([0-9a-f]{32})", content_type)
    delimiter = b"\r\n--" + match[1].encode() if match else b""
    raw = b"\r\n" + raw
    if not match or not raw.startswith(delimiter + b"\r\n") or not raw.endswith(delimiter + b"--\r\n"):
        return []
    parts = []
    for chunk in raw[:-len(delimiter + b"--\r\n")].split(delimiter + b"\r\n")[1:]:
        head, _, content = chunk.partition(b"\r\n\r\n")
        parts.append((dict(line.split(": ", 1) for line in head.decode("ascii").split("\r\n")), content))
    return parts


class FakeWebUI(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, eval_root: Path):
        super().__init__(("127.0.0.1", 0), FakeHandler)
        self.eval_root = eval_root
        self.lock = threading.Lock()
        self.models = [{"id": MODEL, "name": MODEL,
                        "filters": [{"id": "video_production_filter", "name": "Video"}]}]
        self.functions = [
            {"id": "computer_use_filter", "type": "filter", "is_active": True, "is_global": True},
            {"id": "video_production_filter", "type": "filter", "is_active": True, "is_global": True},
        ]
        # The real answer holds the adapter token as both image keys.
        self.image_config = {
            "ENABLE_IMAGE_GENERATION": True, "ENABLE_IMAGE_EDIT": True,
            "IMAGE_GENERATION_ENGINE": "openai", "IMAGE_EDIT_ENGINE": "openai",
            "IMAGES_OPENAI_API_BASE_URL": "http://adapter:8090/v1",
            "IMAGES_EDIT_OPENAI_API_BASE_URL": "http://adapter:8090/v1",
            "IMAGES_OPENAI_API_KEY": STACK["ADAPTER_TOKEN"],
            "IMAGES_EDIT_OPENAI_API_KEY": STACK["ADAPTER_TOKEN"],
            "IMAGES_GEMINI_API_KEY": PLANTED_KEY,
            "IMAGE_GENERATION_MODEL": "doubao-seedream-5-0-flash-260915",
            "IMAGE_EDIT_MODEL": "doubao-seedream-5-0-flash-260915",
        }
        self.default_params = {"function_calling": "native", "stream_response": True}
        self.scenarios = [scenario()]
        self.posts: list[dict] = []
        self.stops: list[str] = []
        self.paths: list[tuple[str, str]] = []
        self.chats: dict[str, dict] = {}
        self.state: dict[str, dict] = {}
        self.tokens: set[str] = set()
        self.first_poll: dict | None = None
        self.list_status: int | None = None  # an HTTP status the chat-list GET answers with
        self.on_signin = lambda: None
        self.json_posts: list[tuple] = []  # (path, Content-Type, raw body) of every POST but the uploads
        self.uploads: list[dict] = []  # every upload POST, answered 200 or not
        self.files: list[dict] = []  # the default answer of each upload that got one
        # By file name: an iterator of (HTTP status, payload) answers; once exhausted, the default one.
        self.upload_answers: dict[str, Iterator] = {}
        self.process_answers: dict[str, Iterator] = {}

    def start(self):
        threading.Thread(target=self.serve_forever, daemon=True).start()
        return self

    @property
    def port(self) -> int:
        return self.server_address[1]

    def snapshot(self):
        ledger = self.eval_root / "chats.txt"
        pending = [json.loads(path.read_text(encoding="utf-8"))
                   for path in sorted(self.eval_root.glob("runs/*/*/*/pending.json"))]
        return {"ledger": ledger.read_text(encoding="utf-8") if ledger.exists() else "",
                "pending": pending}

    def record_upload(self, method: str, path: str, headers, raw: bytes) -> tuple[int, object]:
        """The answer WebUI gives before it has processed the file (routers/files.py upload_file_handler)."""
        parts = multipart_parts(headers.get("Content-Type", ""), raw)
        match = re.search(r'filename="([^"]*)"', parts[0][0].get("Content-Disposition", "")) if parts else None
        name = match[1] if match else ""
        self.uploads.append({"method": method, "path": path, "authorization": headers.get("Authorization"),
                             "content_type": headers.get("Content-Type", ""), "name": name, "parts": parts,
                             "pending": self.snapshot()["pending"]})
        answer = next(self.upload_answers.get(name, iter(())), None)
        if answer is not None:
            return answer
        if not match:
            return 422, {"detail": "no file part"}
        file_id, now = str(uuid.uuid4()), int(time.time())
        self.files.append({
            "status": True, "id": file_id, "user_id": "admin-1", "hash": None, "filename": name,
            "path": f"/app/backend/data/uploads/{file_id}_{name}", "data": {"status": "pending"},
            "meta": {"name": name, "content_type": parts[0][0].get("Content-Type"), "size": len(parts[0][1]),
                     "file_hash": hashlib.sha256(parts[0][1]).hexdigest(), "data": {}},
            "created_at": now, "updated_at": now})
        return 200, self.files[-1]

    def create_chat(self, body: dict) -> tuple[str, dict]:
        current = self.scenarios.pop(0) if len(self.scenarios) > 1 else self.scenarios[0]
        chat_id = str(uuid.uuid4())
        user = dict(body["user_message"])
        assistant_id = body["message_ids"][0]["message_id"]
        assistant = json.loads(json.dumps(current["message"]))
        if isinstance(assistant, dict):
            assistant = {"id": assistant_id, "parentId": user["id"], "role": "assistant",
                         "model": MODEL, "childrenIds": [], **assistant}
        messages = {user["id"]: user, assistant_id: assistant}
        if assistant is None:
            del messages[assistant_id]
        now = int(time.time())
        self.chats[chat_id] = {
            "id": chat_id, "user_id": "admin-1", "title": "New Chat", "archived": False,
            "chat": {"title": "New Chat", "models": [MODEL],
                     "history": {"messages": messages, "currentId": assistant_id}},
            "updated_at": now, "created_at": now,
        }
        self.state[chat_id] = {"busy": current["busy_polls"], "stopped": False, **current}
        if current["outputs"] is None:
            return chat_id, current
        outputs = self.eval_root / "data" / chat_id / "outputs"
        outputs.parent.mkdir(parents=True)
        if isinstance(current["outputs"], tuple):
            outputs.symlink_to(current["outputs"][1])
            return chat_id, current
        outputs.mkdir()
        for name, content in current["outputs"].items():
            kind = content[0] if isinstance(content, tuple) else None
            if kind == "sparse":
                with open(outputs / name, "wb") as stream:
                    stream.truncate(content[1])
            elif kind == "symlink":
                (outputs / name).symlink_to(content[1])
            elif kind == "directory":
                (outputs / name).mkdir()
            elif kind == "fifo":
                os.mkfifo(outputs / name)
            else:
                (outputs / name).write_bytes(content)
        return chat_id, current


class FakeHandler(BaseHTTPRequestHandler):
    server: FakeWebUI

    def log_message(self, *args):
        pass

    def reply(self, status: int, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self) -> bool:
        header = self.headers.get("Authorization", "")
        if header.removeprefix("Bearer ") in self.server.tokens:
            return True
        self.reply(401, {"detail": "Not authenticated"})
        return False

    def do_POST(self):
        server = self.server
        server.paths.append(("POST", self.path))
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        upload = self.path.split("?")[0] == "/api/v1/files/"
        if not upload:
            server.json_posts.append((self.path, self.headers.get("Content-Type"), raw))
            if self.headers.get("Content-Type") != "application/json":
                # FastAPI does not parse a body of another type as JSON.
                return self.reply(422, {"detail": "the body is not JSON"})
            body = json.loads(raw or b"{}")
        if self.path == "/api/v1/auths/signin":
            if body != {"email": ADMIN_EMAIL, "password": STACK["ADMIN_PASSWORD"]}:
                return self.reply(400, {"detail": "bad credentials"})
            server.on_signin()
            token = f"{SESSION_PREFIX}{len(server.tokens)}"
            server.tokens.add(token)
            return self.reply(200, {"token": token, "token_type": "Bearer", "id": "admin-1",
                                    "email": ADMIN_EMAIL, "name": "Eval Admin", "role": "admin"})
        if not self.authorized():
            return None
        if self.path == "/api/chat/completions":
            with server.lock:
                server.posts.append(body)
                chat_id, current = server.create_chat(body)
                if current["forget"]:
                    del server.chats[chat_id]
            if current["drop_answer"]:
                self.close_connection = True
                return None
            if current["post_status"]:
                return self.reply(current["post_status"], {"detail": "failure"})
            return self.reply(200, {"status": True, "task_ids": ["task-1"], "chat_id": chat_id})
        if upload:
            return self.reply(*server.record_upload(self.command, self.path, self.headers, raw))
        if self.path.startswith("/api/tasks/chat/") and self.path.endswith("/stop"):
            chat_id = self.path.split("/")[4]
            server.stops.append(chat_id)
            server.state[chat_id]["stopped"] = True
            return self.reply(200, {"status": True})
        return self.reply(404, {"detail": "Not Found"})

    def do_GET(self):
        server = self.server
        server.paths.append(("GET", self.path))
        if not self.authorized():
            return None
        if self.path == "/api/models":
            return self.reply(200, {"data": server.models})
        if self.path == "/api/v1/functions/":
            return self.reply(200, server.functions)
        if self.path == "/api/v1/images/config":
            return self.reply(200, server.image_config)
        if self.path == "/api/v1/configs/models":
            return self.reply(200, {"DEFAULT_MODELS": MODEL,
                                    "DEFAULT_MODEL_PARAMS": server.default_params})
        if self.path.startswith("/api/tasks/chat/"):
            chat_id = self.path.split("/")[4]
            if server.first_poll is None:
                server.first_poll = server.snapshot()
            state = server.state[chat_id]
            if state["tasks_status"]:
                return self.reply(state["tasks_status"], {"detail": "failure"})
            if state["stopped"]:
                return self.reply(200, {"task_ids": []})
            if state["until_stop"] or state["busy"] > 0:
                state["busy"] -= 1
                return self.reply(200, {"task_ids": ["task-1"]})
            return self.reply(200, {"task_ids": []})
        if self.path.startswith("/api/v1/files/") and self.path.endswith("/process/status"):
            name = next((file["filename"] for file in server.files
                         if file["id"] == self.path.split("/")[4]), "")
            return self.reply(*next(server.process_answers.get(name, iter(())),
                                    (200, {"status": "completed"}) if name else (404, {"detail": "Not Found"})))
        if self.path == "/api/v1/chats/?page=1":
            if server.list_status:
                return self.reply(server.list_status, {"detail": "failure"})
            listing = sorted(server.chats.values(), key=lambda chat: -chat["updated_at"])
            return self.reply(200, [{"id": chat["id"], "title": chat["title"],
                                     "updated_at": chat["updated_at"],
                                     "created_at": chat["created_at"]} for chat in listing])
        if self.path.startswith("/api/v1/chats/"):
            chat_id = self.path.rsplit("/", 1)[1]
            state = server.state.get(chat_id, {})
            if chat_id not in server.chats:
                # WebUI 6b95a4995 routers/chats.py: an unknown chat is a 401, not a 404.
                return self.reply(401, {"detail": "We could not find what you're looking for :/"})
            if state.get("chat_status"):
                return self.reply(state["chat_status"], {"detail": "Not Found"})
            return self.reply(200, server.chats[chat_id])
        return self.reply(404, {"detail": "Not Found"})


class DriverCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="ocu-eval-driver-")
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.eval_root = self.tmp / "eval-root"
        self.eval_root.mkdir(mode=0o700)
        self.state = self.tmp / "state"
        self.state.mkdir()
        self.docker_root = self.tmp / "docker-root"
        self.docker_root.mkdir()
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        for name, body in (("docker", DOCKER_STUB), ("df", DF_STUB)):
            path = self.bin / name
            path.write_text(body.replace("__PYTHON__", sys.executable)
                            .replace("__VALID__", repr(VALID_PROBE)), encoding="utf-8")
            path.chmod(0o755)
        self.write_state("secrets.json", self.secret_values())
        self.write_state("watched.json", [*STACK_NAMES, "EVAL_PROVIDER_KEY"])
        self.write_state("images.json", {DEFAULT_RELEASE_IMAGES[role]: IMAGE_IDS[role]
                                         for role in ROLES})
        self.write_state("containers.json", {
            "ocu-eval-computer-use-server": {"running": True, "image": IMAGE_IDS["computer-use-server"]},
            "ocu-eval-adapter": {"running": True, "image": IMAGE_IDS["computer-use-server"]},
            "ocu-eval-open-webui": {"running": True, "image": IMAGE_IDS["open-webui"]},
            "ocu-eval-postgres": {"running": True, "image": IMAGE_IDS["postgres"]},
        })
        self.package = self.tmp / "package"
        write_inventory(self.package / "release.json",
                        synthetic_inventory(ocu_sha="a" * 40, webui_sha="b" * 40))
        self.webui = FakeWebUI(self.eval_root).start()
        self.addCleanup(self.webui.server_close)
        self.addCleanup(self.webui.shutdown)
        for name, value in (("POLL_SECONDS", 0.02), ("RETRY_SECONDS", 0.01)):
            patcher = mock.patch.object(DRIVER, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def secret_values(self) -> list[str]:
        return [value for name, value in STACK.items() if name != "ADMIN_EMAIL"] + [PLANTED_KEY]

    def write_state(self, name: str, payload):
        (self.state / name).write_text(json.dumps(payload), encoding="utf-8")

    def environment(self, **extra) -> dict[str, str]:
        environment = {
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "HOME": str(self.tmp),
            "DOCKER_HOST": "unix://" + str(self.tmp / "stub.sock"),
            "EVAL_STUB_STATE": str(self.state),
            "EVAL_STUB_DOCKER_ROOT": str(self.docker_root),
            "EVAL_STUB_DF_KB": str(PLENTY_KB),
            "EVAL_ROOT": str(self.eval_root),
            "EVAL_WEBUI_PORT": str(self.webui.port),
        }
        environment.update(extra)
        return environment

    def driver_environment(self, **extra) -> dict[str, str]:
        """What run.sh exports into the driver: the stack and image variables and both name lists."""
        environment = self.environment(**extra)
        environment.update(STACK)
        environment["EVAL_STACK_NAMES"] = " ".join(STACK_NAMES)
        environment["EVAL_ROLES"] = " ".join(ROLES)
        for role in ROLES:
            environment[RUNTIME_IMAGE_VARS[role]] = DEFAULT_RELEASE_IMAGES[role]
        return environment

    def drive(self, *args: str, request: str | None = FIRST["id"], phase: str = "smoke",
              **extra) -> tuple[int, str, str]:
        argv = ["--package", str(self.package), "--phase", phase, *args]
        if request is not None:
            argv += ["--request", request]
        stdout, stderr = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, self.driver_environment(**extra), clear=True), \
                redirect_stdout(stdout), redirect_stderr(stderr):
            code = DRIVER.main(argv, io.StringIO(PLANTED_KEY + "\n"))
        self.assert_no_leak(stdout.getvalue() + stderr.getvalue())
        return code, stdout.getvalue(), stderr.getvalue()

    def calls(self, tool: str | None = None) -> list[dict]:
        path = self.state / "calls.jsonl"
        if not path.exists():
            return []
        entries = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
        return [entry for entry in entries if tool in (None, entry["tool"])]

    def run_dirs(self, request: str = FIRST["id"], phase: str = "smoke") -> list[Path]:
        base = self.eval_root / "runs" / phase / request
        return sorted(base.iterdir(), key=lambda path: path.name) if base.exists() else []

    def manifest(self, run_dir: Path) -> dict:
        return json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))

    def only_manifest(self) -> dict:
        dirs = self.run_dirs()
        self.assertEqual([path.name for path in dirs], ["r1-a1"])
        return self.manifest(dirs[0])

    def ledger(self) -> list[str]:
        path = self.eval_root / "chats.txt"
        return path.read_text(encoding="utf-8").splitlines() if path.exists() else []

    def secrets(self) -> dict[str, str]:
        values = {name: value for name, value in STACK.items() if name != "ADMIN_EMAIL"}
        values["provider key"] = PLANTED_KEY
        values.update({f"session token {index}": token
                       for index, token in enumerate(sorted(self.webui.tokens))})
        return values

    def guard_fifo(self):
        """Fail the test when the driver is still waiting for a FIFO writer after ten seconds."""
        def expire(_signal, _frame):
            raise AssertionError("the driver waited for a FIFO writer")

        self.addCleanup(signal.signal, signal.SIGALRM, signal.signal(signal.SIGALRM, expire))
        self.addCleanup(signal.alarm, 0)
        signal.alarm(10)

    def assert_no_leak(self, text: str):
        for label, value in self.secrets().items():
            self.assertNotIn(value, text, f"{label} reached driver output")

    def assert_no_leak_anywhere(self):
        for path in self.eval_root.rglob("*"):
            if path.is_file() and not path.is_symlink() and path.name != "stack.env":
                data = path.read_bytes()
                for label, value in self.secrets().items():
                    self.assertNotIn(value.encode(), data, f"{label} reached {path.relative_to(self.eval_root)}")
        for entry in self.calls():
            argv = json.dumps(entry["argv"])
            for label, value in self.secrets().items():
                self.assertNotIn(value, argv, f"{label} reached a {entry['tool']} command line")
        for entry in self.calls("docker"):
            self.assertEqual(entry["env_names"], [], "a stack variable reached a docker environment")
            self.assertFalse(entry["env_secret"], "a secret value reached a docker environment")


class DriverEntryPointTests(DriverCase):
    """run.sh: the key on stdin, the exported files, the done line."""

    def write_private(self, path: Path, text: str) -> Path:
        path.write_text(text, encoding="utf-8")
        path.chmod(0o600)
        return path

    def write_files(self):
        self.write_private(self.eval_root / "stack.env",
                           "".join(f"{name}={value}\n" for name, value in STACK.items()))
        self.write_private(self.eval_root / "images.env",
                           "".join(f"{RUNTIME_IMAGE_VARS[role]}={DEFAULT_RELEASE_IMAGES[role]}\n"
                                   for role in ROLES))
        self.write_private(self.tmp / ".ocu-eval-dmxapi.key", PLANTED_KEY + "\n")

    def run_script(self, *args: str, phase: str = "smoke", **extra) -> subprocess.CompletedProcess:
        argv = ["bash", str(RUN), "--package", str(self.package), "--phase", phase, *args]
        result = subprocess.run(argv, cwd=self.tmp, env=self.environment(**extra),
                                capture_output=True, text=True, timeout=120, check=False)
        self.assert_no_leak(result.stdout + result.stderr)
        return result

    def test_completion_body_matches_the_contract_key_for_key(self):
        self.write_files()
        before = int(time.time())
        result = self.run_script("--request", FIRST["id"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines()[-1], "eval: done 0")
        self.assertEqual(len(self.webui.posts), 1)
        body = self.webui.posts[0]
        self.assertEqual(set(body), {
            "stream", "model", "params", "files", "filter_ids", "tool_ids", "tool_servers",
            "features", "variables", "chat_variables", "session_id", "id", "message_ids",
            "parent_id", "user_message", "background_tasks"})
        self.assertIs(body["stream"], True)
        self.assertEqual(body["model"], MODEL)
        self.assertEqual(body["params"], {})
        self.assertEqual(body["files"], [])
        self.assertEqual(body["filter_ids"], ["video_production_filter"])
        self.assertEqual(body["tool_ids"], [])
        self.assertEqual(body["tool_servers"], [])
        self.assertEqual(body["features"], {"voice": False, "image_generation": True,
                                            "code_interpreter": False, "web_search": False})
        variables = body["variables"]
        self.assertEqual(set(variables), {
            "{{USER_NAME}}", "{{USER_EMAIL}}", "{{USER_LOCATION}}", "{{CURRENT_DATETIME}}",
            "{{CURRENT_DATE}}", "{{CURRENT_TIME}}", "{{CURRENT_WEEKDAY}}", "{{CURRENT_TIMEZONE}}",
            "{{USER_LANGUAGE}}"})
        self.assertEqual(variables["{{USER_NAME}}"], "Eval Admin")
        self.assertEqual(variables["{{USER_EMAIL}}"], ADMIN_EMAIL)
        self.assertEqual(variables["{{USER_LOCATION}}"], "Unknown")
        self.assertEqual(variables["{{CURRENT_TIMEZONE}}"], "Asia/Shanghai")
        self.assertEqual(variables["{{USER_LANGUAGE}}"], "zh-CN")
        self.assertEqual(variables["{{CURRENT_DATETIME}}"],
                         f"{variables['{{CURRENT_DATE}}']} {variables['{{CURRENT_TIME}}']}")
        self.assertRegex(variables["{{CURRENT_DATE}}"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertRegex(variables["{{CURRENT_TIME}}"], r"^\d{2}:\d{2}:\d{2}$")
        self.assertIn(variables["{{CURRENT_WEEKDAY}}"], ("Monday", "Tuesday", "Wednesday", "Thursday",
                                                         "Friday", "Saturday", "Sunday"))
        self.assertEqual(body["chat_variables"], {})
        self.assertTrue(body["session_id"].startswith("eval-"))
        self.assertEqual(uuid.UUID(body["session_id"][5:]).version, 4)
        assistant_id = body["id"]
        self.assertEqual(uuid.UUID(assistant_id).version, 4)
        self.assertEqual(body["message_ids"], [{"model_id": MODEL, "message_id": assistant_id,
                                                "modelIdx": 0}])
        self.assertIsNone(body["parent_id"])
        user = body["user_message"]
        self.assertEqual(set(user), {"id", "parentId", "childrenIds", "role", "content",
                                     "timestamp", "models"})
        self.assertEqual(uuid.UUID(user["id"]).version, 4)
        self.assertNotEqual(user["id"], assistant_id)
        self.assertIsNone(user["parentId"])
        self.assertEqual(user["childrenIds"], [assistant_id])
        self.assertEqual(user["role"], "user")
        self.assertEqual(user["content"], FIRST["prompt"])
        self.assertIs(type(user["timestamp"]), int)
        self.assertTrue(before <= user["timestamp"] <= int(time.time()))
        self.assertEqual(user["models"], [MODEL])
        self.assertEqual(body["background_tasks"], {"title_generation": True, "tags_generation": True,
                                                    "follow_up_generation": True})

    def test_secrets_never_reach_output_run_files_or_command_lines(self):
        self.write_files()
        # The WebUI echoes every secret in the chat: the content, a tool call and its result.
        planted = " ".join(self.secret_values())
        self.webui.scenarios = [scenario(message={
            "done": True, "content": f"planted {planted}",
            "output": [call("generate_speech", "c1", json.dumps({"text": planted})),
                       result("c1", f"Saved line1.mp3 {planted}")]})]
        completed = self.run_script("--request", FIRST["id"])
        self.assertEqual(completed.returncode, 0, completed.stderr)
        manifest = self.only_manifest()
        self.assertEqual(manifest["outcome"], "succeeded")
        transcript = (self.run_dirs()[0] / "transcript.json").read_text(encoding="utf-8")
        self.assertIn("[REDACTED]", transcript)
        self.assertGreaterEqual(len(self.webui.tokens), 1)
        self.assert_no_leak_anywhere()

    def test_low_free_space_refuses_with_both_values_before_any_post(self):
        self.write_files()
        result = self.run_script(EVAL_STUB_DF_KB=str(LOW_KB))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(str(LOW_KB * 1024), result.stderr)
        self.assertIn(str(FLOOR_BYTES), result.stderr)
        self.assertEqual(self.webui.posts, [])
        self.assertEqual(self.run_dirs(), [])
        self.assertRegex(result.stdout.splitlines()[-1], r"^eval: done [1-9][0-9]*$")

    def test_done_line_is_written_when_run_sh_refuses_early(self):
        self.write_files()
        (self.tmp / ".ocu-eval-dmxapi.key").chmod(0o644)
        result = self.run_script("--request", FIRST["id"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("0600", result.stderr)
        self.assertEqual(result.stdout.splitlines()[-1], f"eval: done {result.returncode}")
        self.assertEqual(self.webui.posts, [])

    def test_a_running_driver_holds_the_lock_against_cleanup_and_a_second_driver(self):
        self.write_files()
        if shutil.which("flock") is None:
            # macOS has no flock(1): the same flock(2) lock on fd 9; the host has util-linux flock.
            shim = self.bin / "flock"
            shim.write_text(FLOCK_SHIM.replace("__PYTHON__", sys.executable), encoding="utf-8")
            shim.chmod(0o755)
        self.webui.scenarios = [scenario(until_stop=True)]
        argv = ["bash", str(RUN), "--package", str(self.package), "--phase", "smoke",
                "--request", FIRST["id"]]
        driver = subprocess.Popen(argv, cwd=self.tmp, env=self.environment(), start_new_session=True,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            deadline = time.monotonic() + 60
            while self.webui.first_poll is None and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertIsNotNone(self.webui.first_poll, "the driver never polled")
            docker_calls = len(self.calls("docker"))
            cleanup = subprocess.run(["bash", str(EVAL_DIR / "cleanup.sh"), "--runs-only"], cwd=self.tmp,
                                     env=self.environment(), capture_output=True, text=True,
                                     timeout=60, check=False)
            self.assertNotEqual(cleanup.returncode, 0)
            self.assertIn("eval.lock", cleanup.stderr)
            self.assertEqual(len(self.calls("docker")), docker_calls, "cleanup ran a docker command")
            code, _, stderr = self.drive()
            self.assertNotEqual(code, 0)
            self.assertIn("eval.lock", stderr)
            self.assertEqual(len(self.webui.posts), 1)
        finally:
            os.killpg(driver.pid, signal.SIGTERM)
            driver.wait(timeout=30)

    def run_whole_phase(self, entries: list[dict], phase: str) -> list[tuple[str, int]]:
        """Run the phase without --request, check that it runs these entries, and return their slots."""
        self.write_files()
        result = self.run_script(phase=phase)
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = [(request["id"], repetition) for request in entries
                    for repetition in range(1, request["repetitions"] + 1)]
        prompts = [body["user_message"]["content"] for body in self.webui.posts]
        self.assertEqual(prompts, [next(r["prompt"] for r in REQUESTS if r["id"] == rid)
                                   for rid, _ in expected])
        for request_id, repetition in expected:
            self.assertTrue((self.eval_root / "runs" / phase / request_id / f"r{repetition}-a1"
                             / "manifest.json").is_file(), (request_id, repetition))
        self.assertEqual(len(result.stdout.splitlines()), len(expected) + 1)
        return expected

    def test_whole_request_set_runs_in_file_order_with_its_repetitions(self):
        slots = self.run_whole_phase([request for request in REQUESTS if "set" not in request], "smoke")
        self.assertEqual(len(slots), 13)

    def test_a_report_phase_runs_the_judged_requests_with_their_confirmed_attachments(self):
        judged = [entry for entry in NEW_ENTRIES if entry["set"] == "report"]
        slots = self.run_whole_phase(judged, "report-before")
        self.assertEqual(len(slots), 10)
        runs = self.eval_root / "runs"
        self.assertEqual(sorted(str(path.relative_to(runs)) for path in runs.glob("*/*/*")),
                         sorted(f"report-before/{request_id}/r{repetition}-a1"
                                for request_id, repetition in slots))
        attachments = {entry["id"]: [{"name": name, "sha256": ATTACHMENT_SHA256[name], "file_id": mock.ANY}
                                     for name in entry.get("attachments", [])] for entry in judged}
        for request_id, repetition in slots:
            manifest = self.manifest(runs / "report-before" / request_id / f"r{repetition}-a1")
            self.assertEqual(manifest["attachments"], attachments[request_id], (request_id, repetition))
        # The bytes that reached WebUI, against the confirmed hashes and not the files the driver read.
        self.assertEqual([(upload["name"], [hashlib.sha256(content).hexdigest() for _, content in upload["parts"]])
                          for upload in self.webui.uploads],
                         [(name, [ATTACHMENT_SHA256[name]])
                          for name in ["production-h1.csv"] * 2 + ["q3-regions.xlsx"] * 2])


class DriverFlowTests(DriverCase):
    def test_chat_is_in_the_ledger_and_pending_before_the_first_poll(self):
        self.webui.scenarios = [scenario(tasks_status=500)]
        code, stdout, _ = self.drive()
        self.assertEqual(code, 0)
        chat_ids = list(self.webui.chats)
        self.assertEqual(len(chat_ids), 3, "an infra outcome reruns twice")
        snapshot = self.webui.first_poll
        self.assertIsNotNone(snapshot)
        self.assertEqual(snapshot["ledger"].splitlines(), chat_ids[:1])
        self.assertEqual([entry.get("chat_id") for entry in snapshot["pending"]], chat_ids[:1])
        self.assertEqual(self.ledger(), chat_ids)
        for run_dir, chat_id in zip(self.run_dirs(), chat_ids, strict=True):
            pending = json.loads((run_dir / "pending.json").read_text(encoding="utf-8"))
            self.assertEqual(pending["chat_id"], chat_id)
            manifest = self.manifest(run_dir)
            self.assertEqual((manifest["failure_class"], manifest["chat_id"]), ("infra", chat_id))
            self.assertTrue(manifest["failure_reason"].startswith(f"GET /api/tasks/chat/{chat_id}"))

    def test_dropped_post_answer_is_found_through_the_chat_list_and_not_repeated(self):
        self.webui.scenarios = [scenario(drop_answer=True)]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual(len(self.webui.posts), 1)
        chat_id = next(iter(self.webui.chats))
        self.assertIn(("GET", "/api/v1/chats/?page=1"), self.webui.paths)
        self.assertEqual(self.ledger(), [chat_id])
        manifest = self.only_manifest()
        self.assertEqual((manifest["chat_id"], manifest["outcome"]), (chat_id, "succeeded"))

    def test_post_lost_without_a_chat_is_infra(self):
        self.webui.scenarios = [scenario(drop_answer=True, forget=True)]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifests = [self.manifest(path) for path in self.run_dirs()]
        self.assertEqual(len(manifests), 3)
        for manifest in manifests:
            self.assertEqual((manifest["failure_class"], manifest["failure_reason"], manifest["chat_id"]),
                             ("infra", "post lost", None))
        self.assertEqual(self.ledger(), [])

    def test_refused_connection_is_retried(self):
        real_open = DRIVER.OPENER.open
        refused = []

        def open_(request, *args, **kwargs):
            if request.full_url.endswith("/api/chat/completions") and len(refused) < 2:
                refused.append(request.full_url)
                raise urllib.error.URLError(ConnectionRefusedError(61, "Connection refused"))
            return real_open(request, *args, **kwargs)

        with mock.patch.object(DRIVER.OPENER, "open", open_):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual(len(refused), 2)
        self.assertEqual(len(self.webui.posts), 1)
        self.assertEqual(self.only_manifest()["outcome"], "succeeded")

    def test_post_http_error_with_the_chat_created_is_found_and_ledgered(self):
        self.webui.scenarios = [scenario(post_status=500)]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual(len(self.webui.posts), 1)
        chat_id = next(iter(self.webui.chats))
        self.assertEqual(self.ledger(), [chat_id])
        manifest = self.only_manifest()
        self.assertEqual((manifest["chat_id"], manifest["outcome"]), (chat_id, "succeeded"))

    def test_post_http_error_without_a_chat_names_the_status(self):
        self.webui.scenarios = [scenario(post_status=500, forget=True)]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.manifest(self.run_dirs()[0])
        self.assertEqual((manifest["failure_class"], manifest["failure_reason"], manifest["chat_id"]),
                         ("infra", "POST /api/chat/completions: HTTP 500", None))
        self.assertEqual(self.ledger(), [])

    def test_failed_lookup_after_a_lost_answer_stops_without_a_manifest(self):
        self.webui.scenarios = [scenario(drop_answer=True), scenario()]
        self.webui.list_status = 500
        code, _, stderr = self.drive()
        self.assertNotEqual(code, 0)
        self.assertIn("refused", stderr)
        self.assertIn("/api/v1/chats/?page=1", stderr)
        self.assertEqual(len(self.webui.posts), 1, "the request is never sent twice")
        run_dir = self.run_dirs()[0]
        self.assertEqual([path.name for path in self.run_dirs()], ["r1-a1"])
        self.assertFalse((run_dir / "manifest.json").exists())
        pending = json.loads((run_dir / "pending.json").read_text(encoding="utf-8"))
        self.assertNotIn("chat_id", pending)
        self.assertEqual(self.ledger(), [])
        # The next driver run repeats the lookup, records the chat and goes on.
        self.webui.list_status = None
        chat_id = next(iter(self.webui.chats))
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        recovered = self.manifest(run_dir)
        self.assertEqual((recovered["failure_reason"], recovered["chat_id"]),
                         ("driver interrupted", chat_id))
        self.assertEqual(self.ledger()[0], chat_id)

    def test_an_abandoned_chat_is_stopped_before_the_next_post(self):
        self.webui.scenarios = [scenario(tasks_status=500)]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        chat_ids = list(self.webui.chats)
        self.assertEqual(self.webui.stops, chat_ids)
        posts = [path for method, path in self.webui.paths if method == "POST"
                 and (path == "/api/chat/completions" or path.endswith("/stop"))]
        self.assertEqual(posts, [path for chat_id in chat_ids
                                 for path in ("/api/chat/completions", f"/api/tasks/chat/{chat_id}/stop")])
        for path in self.run_dirs():
            self.assertEqual(self.manifest(path)["failure_class"], "infra")

    def test_free_space_is_checked_before_every_attempt(self):
        self.webui.scenarios = [scenario(message={"done": False, "output": []})]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual(len(self.run_dirs()), 3)
        self.assertEqual(len(self.calls("df")), 3)

    def test_initial_sign_in_retries_a_reset_connection(self):
        real_open = DRIVER.OPENER.open
        resets = []

        def open_(request, *args, **kwargs):
            if request.full_url.endswith("/api/v1/auths/signin") and len(resets) < 2:
                resets.append(request.full_url)
                raise ConnectionResetError(54, "Connection reset by peer")
            return real_open(request, *args, **kwargs)

        with mock.patch.object(DRIVER, "SIGNIN_RETRY_SECONDS", 0.01), \
                mock.patch.object(DRIVER.OPENER, "open", open_):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual(len(resets), 2)
        self.assertEqual(self.only_manifest()["outcome"], "succeeded")

    def test_initial_sign_in_gives_up_after_its_tries(self):
        def refuse(request, *args, **kwargs):
            raise urllib.error.URLError(ConnectionRefusedError(61, "Connection refused"))

        with mock.patch.object(DRIVER, "SIGNIN_RETRY_SECONDS", 0.01), \
                mock.patch.object(DRIVER.OPENER, "open", refuse):
            code, _, stderr = self.drive()
        self.assertNotEqual(code, 0)
        self.assertIn("/api/v1/auths/signin", stderr)
        self.assertEqual(self.run_dirs(), [])

    def test_failure_reason_stays_on_one_stdout_line(self):
        self.webui.scenarios = [scenario(message={"done": True, "output": [],
                                                  "error": {"content": "first line\nsecond\r\nthird"}})]
        code, stdout, _ = self.drive()
        self.assertEqual(code, 0)
        lines = stdout.splitlines()
        self.assertEqual(len(lines), 3)
        for line in lines:
            self.assertTrue(line.startswith("eval: runs/smoke/"), line)
            self.assertIn("first line second third", line)

    def test_each_preflight_failure_refuses_before_any_post(self):
        def drop(items, key):
            return [item for item in items if item["id"] != key]

        cases = {
            "qwen3.8-27b": lambda w: setattr(w, "models", []),
            "video_production_filter": lambda w: w.models[0].update(filters=[]),
            "computer_use_filter": lambda w: setattr(w, "functions", drop(w.functions, "computer_use_filter")),
            "is not active": lambda w: w.functions[1].update(is_active=False),
            "is not global": lambda w: w.functions[0].update(is_global=False),
            "ENABLE_IMAGE_GENERATION": lambda w: w.image_config.update(ENABLE_IMAGE_GENERATION=False),
            "ENABLE_IMAGE_EDIT": lambda w: w.image_config.update(ENABLE_IMAGE_EDIT=False),
            "IMAGE_GENERATION_ENGINE": lambda w: w.image_config.update(IMAGE_GENERATION_ENGINE="comfyui"),
            "IMAGE_EDIT_ENGINE": lambda w: w.image_config.update(IMAGE_EDIT_ENGINE="gemini"),
            "IMAGES_OPENAI_API_BASE_URL": lambda w: w.image_config.update(
                IMAGES_OPENAI_API_BASE_URL="https://www.dmxapi.cn/v1"),
            "IMAGES_EDIT_OPENAI_API_BASE_URL": lambda w: w.image_config.update(
                IMAGES_EDIT_OPENAI_API_BASE_URL="https://www.dmxapi.cn/v1"),
            "function_calling": lambda w: w.default_params.update(function_calling="default"),
            "stream_response": lambda w: w.default_params.update(stream_response=False),
        }
        for reason, breaks in cases.items():
            with self.subTest(reason):
                self.webui.posts.clear()
                saved = json.loads(json.dumps([self.webui.models, self.webui.functions,
                                               self.webui.image_config, self.webui.default_params]))
                breaks(self.webui)
                code, _, stderr = self.drive()
                self.assertNotEqual(code, 0)
                self.assertIn("refused", stderr)
                self.assertIn(reason, stderr)
                self.assertEqual(self.webui.posts, [])
                self.assertEqual(self.run_dirs(), [])
                (self.webui.models, self.webui.functions, self.webui.image_config,
                 self.webui.default_params) = saved

    def test_release_mismatch_refuses_in_preflight(self):
        containers = json.loads((self.state / "containers.json").read_text(encoding="utf-8"))
        cases = {
            "ocu-eval-adapter": ("containers.json",
                                 {**containers, "ocu-eval-adapter": {"running": True,
                                                                     "image": IMAGE_IDS["postgres"]}}),
            "ocu-eval-postgres": ("containers.json",
                                  {**containers, "ocu-eval-postgres": {"running": False,
                                                                       "image": IMAGE_IDS["postgres"]}}),
        }
        for reason, (name, payload) in cases.items():
            with self.subTest(reason):
                self.write_state(name, payload)
                code, _, stderr = self.drive()
                self.assertNotEqual(code, 0)
                self.assertIn(reason, stderr)
                self.assertEqual(self.webui.posts, [])
        self.write_state("containers.json", containers)
        moved = synthetic_inventory(ocu_sha="a" * 40, webui_sha="b" * 40,
                                    images={"open-webui": {"reference": "ocu-open-webui:other"}})
        write_inventory(self.package / "release.json", moved)
        code, _, stderr = self.drive()
        self.assertNotEqual(code, 0)
        self.assertIn("ocu-open-webui:other", stderr)
        self.assertIn("OPENWEBUI_IMAGE", stderr)
        self.assertEqual(self.webui.posts, [])

    def test_time_limit_calls_stop_and_gives_model(self):
        self.webui.scenarios = [scenario(until_stop=True, message={"done": False, "output": []})]
        with mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 0.2), \
                mock.patch.object(DRIVER, "STOP_WAIT_SECONDS", 2):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        chat_id = next(iter(self.webui.chats))
        self.assertEqual(self.webui.stops, [chat_id])
        manifest = self.only_manifest()
        self.assertEqual((manifest["outcome"], manifest["failure_class"], manifest["failure_reason"]),
                         ("failed", "model", "time limit"))
        self.assertGreaterEqual(manifest["elapsed_seconds"], 0.2)

    def test_every_json_post_has_its_type_and_the_stop_call_sends_an_empty_object(self):
        self.webui.scenarios = [scenario(until_stop=True)]
        with mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 0):
            code, _, stderr = self.drive()
        self.assertEqual([(path, content_type) for path, content_type, _ in self.webui.json_posts
                          if not path.endswith("/stop")],
                         [("/api/v1/auths/signin", "application/json"),
                          ("/api/chat/completions", "application/json")])
        self.assertEqual([(content_type, raw) for path, content_type, raw in self.webui.json_posts
                          if path.endswith("/stop")], [("application/json", b"{}")])
        self.assertEqual(code, 0, stderr)

    def test_infra_outcome_reruns_twice_and_stops(self):
        self.webui.scenarios = [scenario(message={"done": False, "output": []})]
        code, stdout, _ = self.drive()
        self.assertEqual(code, 0)
        dirs = self.run_dirs()
        self.assertEqual([path.name for path in dirs], ["r1-a1", "r1-a2", "r1-a3"])
        for number, path in enumerate(dirs, start=1):
            manifest = self.manifest(path)
            self.assertEqual((manifest["attempt"], manifest["failure_class"], manifest["failure_reason"]),
                             (number, "infra", "task lost"))
        self.assertEqual(len(self.webui.posts), 3)
        self.assertEqual(len(stdout.splitlines()), 3)

    def test_success_on_the_second_attempt_stops_there(self):
        self.webui.scenarios = [scenario(message={"done": False, "output": []}), scenario()]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        dirs = self.run_dirs()
        self.assertEqual([path.name for path in dirs], ["r1-a1", "r1-a2"])
        self.assertEqual(self.manifest(dirs[0])["failure_class"], "infra")
        self.assertEqual(self.manifest(dirs[1])["outcome"], "succeeded")
        self.assertEqual(len(self.webui.posts), 2)

    def interrupted_dir(self, pending: dict) -> Path:
        run_dir = self.eval_root / "runs" / "smoke" / FIRST["id"] / "r1-a1"
        run_dir.mkdir(parents=True)
        (run_dir / "pending.json").write_text(json.dumps(pending), encoding="utf-8")
        return run_dir

    def test_interrupted_run_gets_a_manifest_and_the_next_attempt_number_is_free(self):
        chat_id = str(uuid.uuid4())
        (self.eval_root / "chats.txt").write_text(chat_id + "\n", encoding="utf-8")
        run_dir = self.interrupted_dir({"user_message_id": str(uuid.uuid4()),
                                        "started_at": "2026-11-17T08:00:00Z", "chat_id": chat_id})
        code, stdout, _ = self.drive()
        self.assertEqual(code, 0)
        recovered = self.manifest(run_dir)
        self.assertEqual((recovered["outcome"], recovered["failure_class"], recovered["failure_reason"],
                          recovered["chat_id"], recovered["attempt"], recovered["repetition"]),
                         ("failed", "infra", "driver interrupted", chat_id, 1, 1))
        self.assertEqual(recovered["started_at"], "2026-11-17T08:00:00Z")
        self.assertEqual(set(recovered), MANIFEST_KEYS)
        for name in ("release", "webui_image_id", "models", "counts", "elapsed_seconds", "check"):
            self.assertIsNone(recovered[name], name)
        self.assertEqual((recovered["mp4"], recovered["skipped_outputs"], recovered["version"],
                          recovered["phase"], recovered["request_id"], recovered["kind"]),
                         ([], [], 1, "smoke", FIRST["id"], FIRST["kind"]))
        self.assertEqual([path.name for path in self.run_dirs()], ["r1-a1", "r1-a2"])
        self.assertEqual(self.manifest(self.run_dirs()[1])["attempt"], 2)
        self.assertEqual(self.ledger()[0], chat_id)
        self.assertEqual(self.ledger().count(chat_id), 1)
        self.assertIn("driver interrupted", stdout)

    def test_an_interrupted_attempt_uses_up_one_of_the_three(self):
        chat_id = str(uuid.uuid4())
        self.interrupted_dir({"user_message_id": str(uuid.uuid4()),
                              "started_at": "2026-11-17T08:00:00Z", "chat_id": chat_id})
        self.webui.scenarios = [scenario(message={"done": False, "output": []})]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual([path.name for path in self.run_dirs()], ["r1-a1", "r1-a2", "r1-a3"])
        self.assertEqual(len(self.webui.posts), 2)

    def test_the_rerun_budget_counts_infra_attempts_of_earlier_batches(self):
        other = REQUESTS[1]["id"]
        run_dir = self.eval_root / "runs" / "smoke" / other / "r1-a1"
        run_dir.mkdir(parents=True)
        (run_dir / "pending.json").write_text(json.dumps({
            "user_message_id": str(uuid.uuid4()), "started_at": "2026-11-17T08:00:00Z",
            "chat_id": str(uuid.uuid4())}), encoding="utf-8")
        # A batch for another request recovers it.
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual(self.manifest(run_dir)["failure_reason"], "driver interrupted")
        posts = len(self.webui.posts)
        self.webui.scenarios = [scenario(message={"done": False, "output": []})]
        code, _, _ = self.drive(request=other)
        self.assertEqual(code, 0)
        self.assertEqual([path.name for path in self.run_dirs(other)], ["r1-a1", "r1-a2", "r1-a3"])
        self.assertEqual(len(self.webui.posts) - posts, 2)

    def test_the_rerun_budget_survives_a_preflight_refusal_after_recovery(self):
        run_dir = self.interrupted_dir({"user_message_id": str(uuid.uuid4()),
                                        "started_at": "2026-11-17T08:00:00Z", "chat_id": str(uuid.uuid4())})
        self.webui.default_params["stream_response"] = False
        code, _, _ = self.drive()
        self.assertNotEqual(code, 0)
        self.assertEqual(self.manifest(run_dir)["failure_reason"], "driver interrupted")
        self.webui.default_params["stream_response"] = True
        self.webui.scenarios = [scenario(message={"done": False, "output": []})]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual([path.name for path in self.run_dirs()], ["r1-a1", "r1-a2", "r1-a3"])
        self.assertEqual(len(self.webui.posts), 2)

    def test_a_slot_whose_last_attempt_was_not_infra_starts_fresh(self):
        self.webui.scenarios = [scenario()]
        self.assertEqual(self.drive()[0], 0)
        self.webui.scenarios = [scenario(message={"done": False, "output": []})]
        self.assertEqual(self.drive()[0], 0)
        self.assertEqual([path.name for path in self.run_dirs()], ["r1-a1", "r1-a2", "r1-a3", "r1-a4"])
        self.assertEqual(self.drive()[0], 0)
        self.assertEqual(len(self.run_dirs()), 4, "three infra attempts in a row leave no budget")

    def test_three_interrupted_attempts_leave_no_new_attempt(self):
        base = self.eval_root / "runs" / "smoke" / FIRST["id"]
        for number in (1, 2, 3):
            (base / f"r1-a{number}").mkdir(parents=True)
            (base / f"r1-a{number}" / "pending.json").write_text(json.dumps({
                "user_message_id": str(uuid.uuid4()), "started_at": "2026-11-17T08:00:00Z",
                "chat_id": str(uuid.uuid4())}), encoding="utf-8")
        code, stdout, _ = self.drive()
        self.assertEqual(code, 0)
        self.assertEqual(self.webui.posts, [])
        self.assertEqual([path.name for path in self.run_dirs()], ["r1-a1", "r1-a2", "r1-a3"])
        self.assertIn("no attempt left", stdout)

    def test_interrupted_run_without_a_chat_id_is_found_by_its_user_message(self):
        # An earlier driver sent the POST and died before it read the answer.
        self.webui.scenarios = [scenario(drop_answer=True), scenario()]
        lost_body = None
        real_open = DRIVER.OPENER.open

        def die_after_send(request, *args, **kwargs):
            nonlocal lost_body
            if request.full_url.endswith("/api/chat/completions") and lost_body is None:
                lost_body = json.loads(request.data)
                raise KeyboardInterrupt
            return real_open(request, *args, **kwargs)

        with mock.patch.object(DRIVER.OPENER, "open", die_after_send):
            with self.assertRaises(KeyboardInterrupt):
                self.drive()
        # The interrupted request reaches the WebUI, which creates the chat.
        with self.webui.lock:
            chat_id, _ = self.webui.create_chat(lost_body)
        self.assertEqual(self.ledger(), [])
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        recovered = self.manifest(self.run_dirs()[0])
        self.assertEqual((recovered["failure_reason"], recovered["chat_id"]),
                         ("driver interrupted", chat_id))
        self.assertEqual(self.ledger()[0], chat_id)
        self.assertEqual(len(self.run_dirs()), 2)

    def test_manifest_holds_every_field_with_its_type(self):
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.only_manifest()
        chat_id = next(iter(self.webui.chats))
        self.assertEqual(set(manifest), MANIFEST_KEYS)
        self.assertEqual(manifest["version"], 1)
        self.assertEqual((manifest["phase"], manifest["request_id"], manifest["kind"]),
                         ("smoke", FIRST["id"], FIRST["kind"]))
        self.assertEqual((manifest["repetition"], manifest["attempt"], manifest["chat_id"]),
                         (1, 1, chat_id))
        release_bytes = (self.package / "release.json").read_bytes()
        self.assertEqual(manifest["release"], {
            "ocu_source_sha": "a" * 40, "webui_source_sha": "b" * 40,
            "release_json_sha256": hashlib.sha256(release_bytes).hexdigest(),
            "images": {role: {"reference": DEFAULT_RELEASE_IMAGES[role], "image_id": IMAGE_IDS[role]}
                       for role in ROLES}})
        self.assertEqual(manifest["webui_image_id"], IMAGE_IDS["open-webui"])
        self.assertEqual(manifest["models"], {"chat": MODEL,
                                              "image": "doubao-seedream-5-0-flash-260915",
                                              "image_edit": "doubao-seedream-5-0-flash-260915",
                                              "speech": "mimo-v2.5-tts"})
        self.assertRegex(manifest["started_at"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertIsInstance(manifest["elapsed_seconds"], (int, float))
        self.assertEqual((manifest["outcome"], manifest["failure_class"], manifest["failure_reason"],
                          manifest["check"]), ("succeeded", None, None, "none"))
        self.assertEqual(manifest["counts"], {"tool_calls": 1, "image_calls": 0, "speech_calls": 0})
        self.assertEqual(manifest["mp4"], [{
            "name": "video.mp4", "size": len(MP4_BYTES),
            "sha256": hashlib.sha256(MP4_BYTES).hexdigest(),
            "duration": 12.5, "video_codec": "h264", "valid": True}])
        self.assertEqual(manifest["skipped_outputs"], [])
        run_dir = self.run_dirs()[0]
        self.assertEqual((run_dir / "video.mp4").read_bytes(), MP4_BYTES)
        self.assertEqual(sorted(path.name for path in run_dir.iterdir()),
                         ["manifest.json", "pending.json", "transcript.json", "video.mp4"])
        probes = [entry["argv"] for entry in self.calls("docker") if entry["argv"][:1] == ["run"]]
        self.assertEqual(probes, [[
            "run", "--rm", "--network", "none", "--entrypoint", "ffprobe",
            "-v", f"{run_dir}:/run:ro", DEFAULT_RELEASE_IMAGES["workspace"],
            "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name",
            "-of", "json", "/run/video.mp4"]])
        self.assert_no_leak_anywhere()

    def test_long_data_uri_is_replaced_in_the_transcript(self):
        long_uri = "data:image/png;base64," + "A" * 5000
        short_uri = "data:image/png;base64," + "B" * 100
        self.webui.scenarios = [scenario(message={"done": True, "content": long_uri,
                                                  "files": [{"url": short_uri}], "output": []})]
        self.drive()
        transcript = json.loads((self.run_dirs()[0] / "transcript.json").read_text(encoding="utf-8"))
        chat_id = next(iter(self.webui.chats))
        assistant_id = self.webui.posts[0]["id"]
        message = transcript["chat"]["history"]["messages"][assistant_id]
        digest = hashlib.sha256(long_uri.encode()).hexdigest()
        self.assertEqual(message["content"], f"<data-uri sha256={digest} bytes={len(long_uri)}>")
        self.assertEqual(message["files"], [{"url": short_uri}])
        self.assertEqual(transcript["id"], chat_id)

    def test_mp4_symlink_is_not_copied_and_is_listed(self):
        planted = self.tmp / "planted-secret"
        planted.write_text(PLANTED_KEY, encoding="utf-8")
        self.webui.scenarios = [scenario(outputs={"video.mp4": MP4_BYTES,
                                                  "leak.mp4": ("symlink", str(planted)),
                                                  "notes.txt": b"x"})]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        run_dir = self.run_dirs()[0]
        manifest = self.manifest(run_dir)
        self.assertFalse((run_dir / "leak.mp4").exists())
        self.assertFalse((run_dir / "notes.txt").exists())
        self.assertEqual(manifest["skipped_outputs"], [{"name": "leak.mp4", "reason": "symlink"}])
        self.assertEqual([entry["name"] for entry in manifest["mp4"]], ["video.mp4"])
        self.assert_no_leak_anywhere()

    def listdir_adding(self, *extra: str):
        real = os.listdir

        def listdir(path="."):
            names = real(path)
            return names + list(extra) if isinstance(path, int) else names

        return mock.patch.object(DRIVER.os, "listdir", listdir)

    def test_a_vanished_output_is_skipped(self):
        with self.listdir_adding("ghost.mp4"):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.only_manifest()
        self.assertEqual(manifest["skipped_outputs"],
                         [{"name": "ghost.mp4", "reason": "unreadable: No such file or directory"}])
        self.assertEqual([entry["name"] for entry in manifest["mp4"]], ["video.mp4"])

    def test_a_name_that_is_not_utf8_is_skipped(self):
        with self.listdir_adding("bad\udcff.mp4"):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.only_manifest()
        self.assertEqual(manifest["skipped_outputs"],
                         [{"name": "bad\\xff.mp4", "reason": "name is not UTF-8"}])
        self.assertEqual(manifest["outcome"], "succeeded")

    def test_an_mp4_over_the_size_cap_is_not_copied(self):
        self.webui.scenarios = [scenario(outputs={"video.mp4": MP4_BYTES,
                                                  "huge.mp4": ("sparse", 4 * 1024 ** 3 + 1)})]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        run_dir = self.run_dirs()[0]
        manifest = self.manifest(run_dir)
        self.assertEqual(manifest["skipped_outputs"], [{"name": "huge.mp4", "reason": "too large"}])
        self.assertFalse((run_dir / "huge.mp4").exists())
        self.assertEqual([entry["name"] for entry in manifest["mp4"]], ["video.mp4"])

    def assert_first_attempt(self, outcome: tuple, attempts: int = 3) -> dict:
        dirs = self.run_dirs()
        self.assertEqual(len(dirs), attempts)
        manifest = self.manifest(dirs[0])
        self.assertEqual((manifest["outcome"], manifest["failure_class"], manifest["failure_reason"]),
                         outcome)
        return manifest

    def test_an_mp4_larger_than_the_free_space_is_an_infra_failure(self):
        full = types.SimpleNamespace(f_bavail=0, f_frsize=4096)
        with mock.patch.object(DRIVER.os, "statvfs", return_value=full):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.assert_first_attempt(("failed", "infra", "disk: no space for video.mp4"))
        self.assertEqual(manifest["skipped_outputs"], [{"name": "video.mp4", "reason": "no space"}])
        self.assertFalse((self.run_dirs()[0] / "video.mp4").exists())

    def test_a_full_disk_while_copying_is_an_infra_failure_without_a_partial_file(self):
        real_write = os.write

        def write(descriptor, data):
            if bytes(data) == MP4_BYTES:
                raise OSError(errno.ENOSPC, "No space left on device")
            return real_write(descriptor, data)

        with mock.patch.object(DRIVER.os, "write", write):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.assert_first_attempt(("failed", "infra", "disk: no space for video.mp4"))
        self.assertEqual(manifest["skipped_outputs"], [{"name": "video.mp4", "reason": "no space"}])
        for run_dir in self.run_dirs():
            self.assertFalse((run_dir / "video.mp4").exists())

    def test_a_file_that_grows_or_fails_mid_copy_leaves_no_partial_file(self):
        real_read, real_fstat = os.read, os.fstat

        def grows(descriptor, count):
            data = real_read(descriptor, count)
            return data + b"!" if data else data

        def fails_at_the_end(descriptor, count):
            data = real_read(descriptor, count)
            if not data:
                raise OSError(errno.EIO, "Input/output error")
            return data

        cases = {"unreadable: the file grew while it was copied": grows,
                 "unreadable: Input/output error": fails_at_the_end}
        for reason, faulty in cases.items():
            with self.subTest(reason):
                def read(descriptor, count, faulty=faulty):
                    if stat.S_ISREG(real_fstat(descriptor).st_mode):
                        return faulty(descriptor, count)
                    return real_read(descriptor, count)

                with mock.patch.object(DRIVER.os, "read", read):
                    code, _, _ = self.drive()
                self.assertEqual(code, 0)
                run_dir = self.run_dirs()[-1]
                manifest = self.manifest(run_dir)
                self.assertEqual(manifest["skipped_outputs"], [{"name": "video.mp4", "reason": reason}])
                self.assertFalse((run_dir / "video.mp4").exists())
                self.assertEqual(manifest["failure_class"], "model")

    def test_entries_past_the_cap_get_one_summary(self):
        self.webui.scenarios = [scenario(outputs={"a.mp4": MP4_BYTES, "b.mp4": MP4_BYTES,
                                                  "c.mp4": MP4_BYTES, "d.mp4": MP4_BYTES})]
        with mock.patch.object(DRIVER, "MAX_MP4_FILES", 2):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.only_manifest()
        self.assertEqual([entry["name"] for entry in manifest["mp4"]], ["a.mp4", "b.mp4"])
        self.assertEqual(manifest["skipped_outputs"], [{"name": "outputs", "reason": "2 more .mp4 entries"}])

    def test_a_failure_while_collecting_is_an_infra_failure(self):
        with mock.patch.object(DRIVER.Driver, "copy", side_effect=RuntimeError("boom")):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.assert_first_attempt(("failed", "infra", "driver: collect failed: RuntimeError"))
        self.assertEqual(manifest["mp4"], [])
        self.assertEqual(manifest["skipped_outputs"], [{"name": "outputs", "reason": "collect failed: RuntimeError"}])

    def test_a_failure_while_collecting_keeps_the_entries_already_probed(self):
        self.webui.scenarios = [scenario(outputs={"a.mp4": MP4_BYTES, "b.mp4": MP4_BYTES})]
        real_copy = DRIVER.Driver.copy
        copies = []

        def copy(directory, name, target):
            copies.append(name)
            if len(copies) == 2:
                raise RuntimeError("boom")
            return real_copy(directory, name, target)

        with mock.patch.object(DRIVER.Driver, "copy", staticmethod(copy)):
            code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.only_manifest()
        self.assertEqual([(entry["name"], entry["valid"]) for entry in manifest["mp4"]], [("a.mp4", True)])
        self.assertEqual(manifest["skipped_outputs"], [{"name": "outputs", "reason": "collect failed: RuntimeError"}])
        self.assertEqual(manifest["outcome"], "succeeded")

    def test_counts_equal_the_hand_count(self):
        output = [
            call("bash_tool", "a"), result("a", "ok"),
            call("generate_image", "b"), result("b", '{"status": "ok"}'),
            call("generate_speech", "c"), result("c", "Saved line1.mp3"),
            call("edit_image", "d"), result("d", "{}"),
            call("generate_speech", "e"), result("e", "Saved line2.mp3"),
            call("view", "f"), result("f", "ok"),
            call("generate_image", "g"), result("g", "{}"),
            {"type": "message", "content": [{"type": "output_text", "text": "narration"}]},
        ]
        self.webui.scenarios = [scenario(message={"done": True, "output": output})]
        self.drive()
        self.assertEqual(self.only_manifest()["counts"],
                         {"tool_calls": 7, "image_calls": 3, "speech_calls": 2})


class OutcomeTableTests(DriverCase):
    """Each row of the outcome table, first match wins, from a fake chat."""

    def outcome(self, **overrides) -> dict:
        self.webui.scenarios = [scenario(**overrides)]
        code, _, _ = self.drive()
        self.assertEqual(code, 0)
        manifest = self.manifest(self.run_dirs()[0])
        return {"outcome": manifest["outcome"], "class": manifest["failure_class"],
                "reason": manifest["failure_reason"], "check": manifest["check"]}

    def assert_outcome(self, expected: tuple, **overrides):
        got = self.outcome(**overrides)
        self.assertEqual((got["outcome"], got["class"], got["reason"]), expected)

    def test_row_1_done_without_error_and_a_valid_mp4_succeeds(self):
        self.assert_outcome(("succeeded", None, None))

    def test_row_2_time_limit(self):
        with mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 0.1):
            # Even a finished message with a valid MP4 is a model failure once stopped.
            self.assert_outcome(("failed", "model", "time limit"), until_stop=True)

    def test_row_3_pending_ask_user(self):
        # Row 3 precedes row 6: the loop waits on the user, so the message is not done.
        output = [call("ask_user", "q", status="pending")]
        self.assert_outcome(("failed", "model", "asked the user"),
                            message={"done": False, "output": output}, outputs={})

    def test_row_4_tool_call_limit_with_a_valid_mp4_is_model(self):
        self.assert_outcome(("failed", "model", "tool-call limit"),
                            message={"done": True, "output": [],
                                     "error": {"content": "Tool-call limit reached (30 iterations)."}})

    def test_row_5_other_message_error_is_infra(self):
        error = f"502 upstream unavailable {PLANTED_KEY}"
        got = self.outcome(message={"done": True, "output": [], "error": {"content": error}})
        self.assertEqual((got["outcome"], got["class"]), ("failed", "infra"))
        self.assertEqual(got["reason"], "model API: 502 upstream unavailable [REDACTED]")

    def test_row_5_reason_is_cut_to_200_characters(self):
        got = self.outcome(message={"done": True, "output": [], "error": {"content": "x" * 500}})
        self.assertEqual(len(got["reason"]), 200)
        self.assertTrue(got["reason"].startswith("model API: xxx"))

    def test_row_6_empty_task_list_with_done_false_is_task_lost(self):
        self.assert_outcome(("failed", "infra", "task lost"), message={"done": False, "output": []})

    def test_row_7_failed_webui_call(self):
        got = self.outcome(tasks_status=503)
        self.assertEqual((got["outcome"], got["class"]), ("failed", "infra"))
        self.assertRegex(got["reason"], r"^GET /api/tasks/chat/[0-9a-f-]{36}: HTTP 503$")

    def test_row_7_missing_chat_answered_404(self):
        # The fixture's contract: a 404 for the chat is "chat missing".
        self.assert_outcome(("failed", "infra", "chat missing"), chat_status=404)

    def test_row_7_unknown_chat_is_refused_after_a_fresh_sign_in(self):
        # WebUI answers a chat it cannot find with 401: one new sign-in, then infra.
        got = self.outcome(forget=True)
        self.assertEqual((got["outcome"], got["class"]), ("failed", "infra"))
        self.assertRegex(got["reason"], r"^GET /api/v1/chats/[0-9a-f-]{36}: HTTP 401$")
        self.assertEqual(len(self.webui.tokens), 1 + 3, "one sign-in per batch and one per attempt")
        self.assert_no_leak_anywhere()

    def test_row_8_speech_synthesis_error_without_mp4_is_adapter(self):
        output = [call("generate_speech", "s"),
                  result("s", "Error: speech synthesis failed: HTTP 502: upstream HTTP 503")]
        self.assert_outcome(("failed", "infra", "adapter: generate_speech"),
                            message={"done": True, "output": output}, outputs={})

    def test_row_8_image_error_without_mp4_is_adapter(self):
        output = [call("generate_image", "i"),
                  result("i", json.dumps({"error": "400: [ERROR: upstream HTTP 502]"}))]
        self.assert_outcome(("failed", "infra", "adapter: generate_image"),
                            message={"done": True, "output": output}, outputs={})

    def test_row_8_image_without_status_without_mp4_is_adapter(self):
        output = [call("edit_image", "i"),
                  result("i", json.dumps({"error": "400: Something went wrong :/"}))]
        self.assert_outcome(("failed", "infra", "adapter: edit_image"),
                            message={"done": True, "output": output}, outputs={})

    def test_row_8_wrapper_transport_prefix_without_mp4_is_orchestrator(self):
        output = [call("bash_tool", "b"),
                  result("b", "[MCP TRANSPORT ERROR] session terminated")]
        self.assert_outcome(("failed", "infra", "orchestrator: bash_tool"),
                            message={"done": True, "output": output}, outputs={})

    def test_row_8_wrapper_crash_without_mp4_is_orchestrator(self):
        output = [call("view", "v"),
                  result("v", "[Error] view wrapper crashed: RuntimeError: boom")]
        self.assert_outcome(("failed", "infra", "orchestrator: view"),
                            message={"done": True, "output": output}, outputs={})

    def test_row_8_does_not_apply_with_a_valid_mp4(self):
        output = [call("generate_speech", "s"), result("s", "Error: speech synthesis timed out after 120s")]
        self.assert_outcome(("succeeded", None, None), message={"done": True, "output": output})

    def test_row_9_speech_argument_error_without_mp4_is_model(self):
        output = [call("generate_speech", "s"), result("s", "Error: text must be 1 to 2000 characters"),
                  call("bash_tool", "b"), result("b", "Error: command exited 1")]
        self.assert_outcome(("failed", "model", "no valid MP4"),
                            message={"done": True, "output": output}, outputs={})

    def test_row_9_invalid_mp4_is_model_and_keeps_the_file(self):
        self.write_state("probes.json", {"video.mp4": {
            "streams": [{"codec_type": "audio", "codec_name": "aac"}],
            "format": {"duration": "3.0"}}})
        self.assert_outcome(("failed", "model", "no valid MP4"))
        manifest = self.manifest(self.run_dirs()[0])
        self.assertEqual(manifest["mp4"][0]["valid"], False)
        self.assertIsNone(manifest["mp4"][0]["video_codec"])
        self.assertTrue((self.run_dirs()[0] / "video.mp4").is_file())

    # Row 8a and the manifest's check, from the kit status lines of the final message.
    def assert_kit(self, expected: tuple, check, **overrides):
        got = self.outcome(**overrides)
        self.assertEqual((got["outcome"], got["class"], got["reason"], got["check"]),
                         (*expected, check))

    def test_kit_row_check_failed(self):
        self.assert_kit(("failed", "kit", "kit status: check failed (2 reasons)"), "failed",
                        message=kit_message(CHECK_FAILED), outputs={})

    def test_kit_row_check_died(self):
        self.assert_kit(("failed", "kit", "kit status: check died without an exit (pid 41); see .kit/check/log"),
                        "failed", message=kit_message(CHECK_DIED), outputs={})

    def test_kit_row_render_failed(self):
        self.assert_kit(("failed", "kit", "kit status: render failed with exit 1 (1 reasons)"), "passed",
                        message=kit_message(CHECK_PASSED, RENDER_FAILED), outputs={})

    def test_kit_row_render_died(self):
        self.assert_kit(("failed", "kit", "kit status: render died without an exit (pid 77); see .kit/render/log"),
                        "passed", message=kit_message(CHECK_PASSED, RENDER_DIED), outputs={})

    def test_time_limit_precedes_a_kit_failure_line(self):
        with mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 0.1):
            self.assert_kit(("failed", "model", "time limit"), "failed", until_stop=True,
                            message=kit_message(CHECK_FAILED), outputs={})

    def test_an_adapter_fault_precedes_a_kit_failure_line(self):
        output = [call("generate_speech", "s"),
                  result("s", "Error: speech synthesis failed: HTTP 502: upstream HTTP 503"),
                  *kit_output(CHECK_FAILED)]
        self.assert_kit(("failed", "infra", "adapter: generate_speech"), "failed",
                        message={"done": True, "output": output}, outputs={})

    def test_a_last_check_passed_line_without_mp4_is_model(self):
        self.assert_kit(("failed", "model", "no valid MP4"), "passed",
                        message=kit_message(CHECK_PASSED), outputs={})

    def test_a_last_render_succeeded_line_without_mp4_is_model(self):
        self.assert_kit(("failed", "model", "no valid MP4"), "passed",
                        message=kit_message(CHECK_PASSED, RENDER_FAILED, RENDER_SUCCEEDED), outputs={})

    def test_a_last_line_that_is_neither_is_model_and_check_none(self):
        self.assert_kit(("failed", "model", "no valid MP4"), "none",
                        message=kit_message(RENDER_FAILED, NO_CHECK), outputs={})

    def test_only_the_last_kit_status_line_decides_the_row(self):
        self.assert_kit(("failed", "model", "no valid MP4"), "passed",
                        message=kit_message(CHECK_FAILED, CHECK_PASSED), outputs={})

    def test_a_succeeded_run_after_a_failed_check_has_check_passed(self):
        self.assert_kit(("succeeded", None, None), "passed",
                        message=kit_message(CHECK_FAILED, CHECK_PASSED, RENDER_SUCCEEDED))

    def test_any_pass_line_gives_check_passed_whatever_follows(self):
        self.assert_kit(("failed", "kit", "kit status: check failed (2 reasons)"), "passed",
                        message=kit_message(CHECK_PASSED, CHECK_FAILED), outputs={})

    def test_a_failed_or_died_check_without_a_pass_gives_check_failed(self):
        self.assert_kit(("succeeded", None, None), "failed",
                        message=kit_message(CHECK_FAILED, CHECK_DIED, RENDER_SUCCEEDED))

    def test_a_render_failure_alone_gives_check_none(self):
        self.assert_kit(("failed", "kit", "kit status: render failed with exit 1 (1 reasons)"), "none",
                        message=kit_message(RENDER_FAILED), outputs={})

    def test_a_kit_line_inside_a_result_line_is_not_a_status_line(self):
        output = kit_output("grep: '  kit status: check failed (1 reasons)' kit status: check passed\n")
        self.assert_kit(("failed", "model", "no valid MP4"), "none",
                        message={"done": True, "output": output}, outputs={})

    def test_check_is_null_when_the_transcript_was_not_read(self):
        self.assert_kit(("failed", "infra", "chat missing"), None,
                        chat_status=404, message=kit_message(CHECK_PASSED))

    def test_check_is_null_without_a_chat(self):
        self.assert_kit(("failed", "infra", "post lost"), None, drop_answer=True, forget=True)

    def test_kit_reason_is_redacted_and_cut_to_200_characters(self):
        line = f"kit status: render failed with exit 1 (1 reasons) {PLANTED_KEY} " + "x" * 300
        got = self.outcome(message=kit_message(line + "\n"), outputs={})
        expected = ("kit status: render failed with exit 1 (1 reasons) [REDACTED] " + "x" * 300)[:200]
        self.assertEqual((got["outcome"], got["class"], got["reason"]), ("failed", "kit", expected))
        self.assertEqual(len(got["reason"]), 200)
        self.assert_no_leak_anywhere()


EXPLAINER_ONE = {"id": "explainer-one", "kind": "explainer", "repetitions": 2, "prompt": "Explain one."}
REPORT_MAIN = {"id": "report-main", "kind": "report", "set": "report", "repetitions": 2,
               "prompt": "Report main."}
REPORT_UNCLEAR = {"id": "report-unclear", "kind": "report", "set": "report-smoke", "repetitions": 1,
                  "prompt": "Report unclear."}
EXPLAINER_TWO = {"id": "explainer-two", "kind": "explainer", "repetitions": 1, "prompt": "Explain two."}
# Set and explainer entries interleaved, so file order and each repetition are both visible.
SELECTION_REQUESTS = [EXPLAINER_ONE, REPORT_MAIN, REPORT_UNCLEAR, EXPLAINER_TWO]
EXPLAINER_PLAN = [("explainer-one", 1), ("explainer-one", 2), ("explainer-two", 1)]
REPORT_PLAN = [("report-main", 1), ("report-main", 2)]
PHASES = ("baseline", "after", "smoke", "report-before", "report-after")


class RequestFileCase(DriverCase):
    """A driver that reads a temporary requests.json."""

    def setUp(self):
        super().setUp()
        self.requests_path = self.tmp / "requests.json"
        patcher = mock.patch.object(DRIVER, "REQUESTS_PATH", self.requests_path)
        patcher.start()
        self.addCleanup(patcher.stop)

    def use_requests(self, *entries: dict):
        self.requests_path.write_text(json.dumps({"version": 1, "requests": list(entries)}), encoding="utf-8")

    def tree(self, phase: str) -> dict[str, bytes | None]:
        base = self.eval_root / "runs" / phase
        return {str(path.relative_to(base)): None if path.is_dir() else path.read_bytes()
                for path in sorted(base.rglob("*"))}

    def slots(self, phase: str) -> list[tuple[str, int]]:
        base = self.eval_root / "runs" / phase
        return [(run_dir.parent.name, int(run_dir.name[1:].split("-")[0]))
                for run_dir in sorted(base.glob("*/r*-a*"))] if base.is_dir() else []

    def assert_refused(self, text: str, *args: str, request: str | None, phase: str):
        code, stdout, stderr = self.drive(*args, request=request, phase=phase)
        self.assertEqual((code, stdout, stderr), (1, "", f"eval: refused: {text}\n"))
        self.assertEqual(self.webui.paths, [], "the driver called WebUI before refusing")
        self.assertFalse((self.eval_root / "runs").exists(), "the driver created a run directory")
        self.assertFalse((self.eval_root / "eval.lock").exists(), "the driver took the lock")


class RequestSelectionTests(RequestFileCase):
    """#951: each phase sends only the requests it owns and creates attempts only in its own directory."""

    def test_each_phase_without_request_runs_its_own_entries_in_file_order(self):
        self.use_requests(*SELECTION_REQUESTS)
        prompts = {request["id"]: request["prompt"] for request in SELECTION_REQUESTS}
        for phase in PHASES:
            with self.subTest(phase=phase):
                expected = REPORT_PLAN if phase.startswith("report-") else EXPLAINER_PLAN
                posts = len(self.webui.posts)
                code, _, stderr = self.drive(request=None, phase=phase)
                self.assertEqual(code, 0, stderr)
                self.assertEqual([body["user_message"]["content"] for body in self.webui.posts[posts:]],
                                 [prompts[request_id] for request_id, _ in expected])
                self.assertEqual(self.slots(phase), expected)

    def test_every_selection_refusal_comes_before_any_call_or_directory(self):
        cases = [
            ((EXPLAINER_ONE, REPORT_UNCLEAR), "report-before", None, (),
             "no request in requests.json belongs to phase report-before"),
            ((EXPLAINER_ONE, REPORT_UNCLEAR), "report-after", None, (),
             "no request in requests.json belongs to phase report-after"),
            ((REPORT_MAIN, REPORT_UNCLEAR), "baseline", None, (),
             "no request in requests.json belongs to phase baseline"),
            ((REPORT_MAIN, REPORT_UNCLEAR), "after", None, (),
             "no request in requests.json belongs to phase after"),
            ((REPORT_MAIN, REPORT_UNCLEAR), "smoke", None, (),
             "no request in requests.json belongs to phase smoke"),
            (SELECTION_REQUESTS, "baseline", "report-main", (),
             "request report-main has set report; set entries run only in report phases"),
            (SELECTION_REQUESTS, "after", "report-main", (),
             "request report-main has set report; set entries run only in report phases"),
            (SELECTION_REQUESTS, "smoke", "report-unclear", (),
             "request report-unclear has set report-smoke; set entries run only in report phases"),
            (SELECTION_REQUESTS, "report-before", "explainer-one", (),
             "request explainer-one has no set; report phases run only set entries"),
            (SELECTION_REQUESTS, "report-after", "explainer-two", (),
             "request explainer-two has no set; report phases run only set entries"),
            (SELECTION_REQUESTS, "report-before", "report-main", ("--repetition", "3"),
             "request report-main has 2 repetitions"),
            (SELECTION_REQUESTS, "report-after", None, ("--repetition", "1"), "--repetition needs --request"),
        ]
        for entries, phase, request, args, text in cases:
            with self.subTest(phase=phase, request=request, text=text):
                self.use_requests(*entries)
                self.assert_refused(text, *args, request=request, phase=phase)

    def test_an_unknown_set_is_refused_when_requests_json_is_loaded(self):
        self.use_requests(EXPLAINER_ONE, dict(REPORT_MAIN, id="report-odd", set="report-final"))
        for phase, request in (("smoke", "explainer-one"), ("report-before", None)):
            with self.subTest(phase=phase, request=request):
                self.assert_refused("request report-odd has unknown set report-final",
                                    request=request, phase=phase)

    def test_a_report_run_writes_only_under_its_own_phase(self):
        self.use_requests(*SELECTION_REQUESTS)
        # A finished attempt under every other phase, so an unchanged tree is a real check.
        for phase, request_id in (("baseline", "explainer-one"), ("after", "explainer-two"),
                                  ("smoke", "explainer-one"), ("report-after", "report-main")):
            run_dir = self.eval_root / "runs" / phase / request_id / "r1-a1"
            run_dir.mkdir(parents=True)
            (run_dir / "manifest.json").write_text(json.dumps({"phase": phase, "failure_class": "model"}),
                                                   encoding="utf-8")
            (run_dir / "transcript.json").write_text("{}", encoding="utf-8")
        others = [phase for phase in PHASES if phase != "report-before"]
        before = {phase: self.tree(phase) for phase in others}
        code, _, stderr = self.drive(request=None, phase="report-before")
        self.assertEqual(code, 0, stderr)
        self.assertEqual([body["user_message"]["content"] for body in self.webui.posts],
                         [REPORT_MAIN["prompt"]] * 2)
        self.assertEqual(sorted(path.name for path in (self.eval_root / "runs").iterdir()), sorted(PHASES))
        self.assertEqual(sorted(path.name for path in (self.eval_root / "runs" / "report-before").iterdir()),
                         ["report-main"])
        dirs = self.run_dirs("report-main", "report-before")
        self.assertEqual([path.name for path in dirs], ["r1-a1", "r2-a1"])
        for repetition, run_dir in enumerate(dirs, start=1):
            manifest = self.manifest(run_dir)
            self.assertEqual((manifest["phase"], manifest["request_id"], manifest["kind"],
                              manifest["repetition"], manifest["outcome"]),
                             ("report-before", "report-main", "report", repetition, "succeeded"))
        for phase in others:
            self.assertEqual(self.tree(phase), before[phase], phase)

    def test_a_named_report_smoke_entry_runs_in_a_report_phase_and_not_in_smoke(self):
        self.use_requests(*SELECTION_REQUESTS)
        code, _, stderr = self.drive(request="report-unclear", phase="report-after")
        self.assertEqual(code, 0, stderr)
        self.assertEqual([body["user_message"]["content"] for body in self.webui.posts],
                         [REPORT_UNCLEAR["prompt"]])
        dirs = self.run_dirs("report-unclear", "report-after")
        self.assertEqual([path.name for path in dirs], ["r1-a1"])
        self.assertEqual(self.manifest(dirs[0])["phase"], "report-after")
        paths = len(self.webui.paths)
        code, stdout, stderr = self.drive(request="report-unclear", phase="smoke")
        refusal = "request report-unclear has set report-smoke; set entries run only in report phases"
        self.assertEqual((code, stdout, stderr), (1, "", f"eval: refused: {refusal}\n"))
        self.assertEqual(self.webui.paths[paths:], [])
        self.assertFalse((self.eval_root / "runs" / "smoke").exists())

    def test_a_report_run_completes_an_interrupted_baseline_attempt_in_place(self):
        self.use_requests(*SELECTION_REQUESTS)
        chat_id = str(uuid.uuid4())
        run_dir = self.eval_root / "runs" / "baseline" / "explainer-one" / "r1-a1"
        run_dir.mkdir(parents=True)
        (run_dir / "pending.json").write_text(json.dumps({
            "user_message_id": str(uuid.uuid4()), "started_at": "2026-11-17T08:00:00Z",
            "chat_id": chat_id}), encoding="utf-8")
        code, stdout, stderr = self.drive(request=None, phase="report-before")
        self.assertEqual(code, 0, stderr)
        recovered = self.manifest(run_dir)
        self.assertEqual((recovered["phase"], recovered["request_id"], recovered["kind"],
                          recovered["failure_class"], recovered["failure_reason"], recovered["chat_id"]),
                         ("baseline", "explainer-one", "explainer", "infra", "driver interrupted", chat_id))
        self.assertIn("eval: runs/baseline/explainer-one/r1-a1 failed infra: driver interrupted", stdout)
        self.assertEqual(self.ledger()[0], chat_id)
        self.assertEqual(self.slots("baseline"), [("explainer-one", 1)])
        self.assertEqual(sorted(path.name for path in run_dir.parent.iterdir()), ["r1-a1"])
        self.assertEqual(self.slots("report-before"), REPORT_PLAN)


CSV_TYPE = "text/csv"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
CSV_BYTES = "区域,销售额(万元)\r\n华东,1260\r\n".encode()
# NUL, CRLF (also first and last), a lone CR and LF, a dash run and bytes that are not UTF-8.
XLSX_BYTES = b"\r\nPK\x03\x04\x00\x00\r\n\r\n--\xff\xfe\x80--\r\x00\n\xc3\r\n"
REPORT_FILES = {"id": "report-files", "kind": "report", "set": "report", "repetitions": 1,
                "prompt": "Report the files.", "attachments": ["q3.csv", "q3.xlsx"]}
UPLOAD = ("POST", "/api/v1/files/?process=true")
COMPLETION = ("POST", "/api/chat/completions")
FAILURE = (500, {"detail": "failure"})


def status_call(file_id: str) -> tuple[str, str]:
    return "GET", f"/api/v1/files/{file_id}/process/status"


def entries(csv_id: str | None, xlsx_id: str | None) -> list[dict]:
    """The attachments list of pending.json and the manifest, for REPORT_FILES."""
    return [{"name": "q3.csv", "sha256": hashlib.sha256(CSV_BYTES).hexdigest(), "file_id": csv_id},
            {"name": "q3.xlsx", "sha256": hashlib.sha256(XLSX_BYTES).hexdigest(), "file_id": xlsx_id}]


class AttachmentTests(RequestFileCase):
    """#952: the bytes read with the plan are uploaded, sent with the chat and recorded, or no chat is made."""

    def setUp(self):
        super().setUp()
        self.fixtures = self.tmp / "fixtures"
        self.fixtures.mkdir()
        (self.fixtures / "q3.csv").write_bytes(CSV_BYTES)
        (self.fixtures / "q3.xlsx").write_bytes(XLSX_BYTES)
        patcher = mock.patch.object(DRIVER, "FIXTURES_PATH", self.fixtures, create=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.use_requests(REPORT_FILES)

    def run_report(self) -> str:
        code, _, stderr = self.drive(request="report-files", phase="report-before")
        self.assertEqual(code, 0, stderr)
        return stderr

    def manifests(self) -> list[dict]:
        return [self.manifest(run_dir) for run_dir in self.run_dirs("report-files", "report-before")]

    def file_calls(self) -> list[tuple[str, str]]:
        """Every file and completion call, in order."""
        return [made for made in self.webui.paths if made[1].startswith("/api/v1/files/") or made == COMPLETION]

    def uploaded_ids(self, *names: str) -> list[str]:
        """The ids the fake returned, after a check that exactly these files were uploaded."""
        self.assertEqual([file["filename"] for file in self.webui.files], list(names), "uploaded files")
        return [file["id"] for file in self.webui.files]

    # Upload, message, manifest.
    def test_each_attachment_is_uploaded_as_one_exact_part_and_processed_before_the_chat(self):
        self.run_report()
        csv_id, xlsx_id = self.uploaded_ids("q3.csv", "q3.xlsx")
        self.assertEqual([(upload["method"], upload["path"], upload["authorization"])
                          for upload in self.webui.uploads],
                         [(*UPLOAD, f"Bearer {SESSION_PREFIX}0")] * 2)
        for upload in self.webui.uploads:
            self.assertRegex(upload["content_type"], r"^multipart/form-data; boundary=[0-9a-f]{32}$")
        self.assertEqual(len({upload["content_type"] for upload in self.webui.uploads}), 2, "a reused boundary")
        self.assertEqual([upload["parts"] for upload in self.webui.uploads], [
            [({"Content-Disposition": 'form-data; name="file"; filename="q3.csv"',
               "Content-Type": CSV_TYPE}, CSV_BYTES)],
            [({"Content-Disposition": 'form-data; name="file"; filename="q3.xlsx"',
               "Content-Type": XLSX_TYPE}, XLSX_BYTES)]])
        self.assertEqual(self.file_calls(),
                         [UPLOAD, status_call(csv_id), UPLOAD, status_call(xlsx_id), COMPLETION])
        self.assert_no_leak_anywhere()

    def test_the_message_carries_the_client_items_in_both_places(self):
        self.run_report()
        self.assertEqual(len(self.webui.posts), 1)
        body = self.webui.posts[0]
        self.assertEqual([item.get("name") for item in body["files"]], ["q3.csv", "q3.xlsx"])
        self.assertEqual(body["user_message"].get("files"), body["files"])
        item_ids = [item.pop("itemId", "") for item in body["files"]]
        self.assertEqual([str(uuid.UUID(item_id)) for item_id in item_ids], item_ids)
        self.assertEqual(len(set(item_ids)), 2)
        self.assertEqual(body["files"], [
            {"type": "file", "file": {**answer, "data": {"status": "completed"}}, "id": answer["id"],
             "url": answer["id"], "name": name, "status": "uploaded", "size": len(content), "error": "",
             "content_type": content_type}
            for answer, (name, content, content_type) in zip(
                self.webui.files, (("q3.csv", CSV_BYTES, CSV_TYPE), ("q3.xlsx", XLSX_BYTES, XLSX_TYPE)),
                strict=True)])

    def test_the_manifest_and_pending_hold_each_name_hash_and_id(self):
        self.run_report()
        csv_id, xlsx_id = self.uploaded_ids("q3.csv", "q3.xlsx")
        self.assertEqual([manifest.get("attachments") for manifest in self.manifests()],
                         [entries(csv_id, xlsx_id)])
        # pending.json holds the list before the first upload and each id before the next one.
        self.assertEqual([upload["pending"][0].get("attachments") for upload in self.webui.uploads],
                         [entries(None, None), entries(csv_id, None)])
        run_dir = self.run_dirs("report-files", "report-before")[0]
        pending = json.loads((run_dir / "pending.json").read_text(encoding="utf-8"))
        self.assertEqual((pending["attachments"], pending["chat_id"]),
                         (entries(csv_id, xlsx_id), next(iter(self.webui.chats))))

    def test_a_failed_second_upload_keeps_the_first_id_in_the_manifest(self):
        self.webui.upload_answers["q3.xlsx"] = repeat(FAILURE)
        self.run_report()
        ids = self.uploaded_ids("q3.csv", "q3.csv", "q3.csv")
        self.assertEqual([manifest.get("attachments") for manifest in self.manifests()],
                         [entries(csv_id, None) for csv_id in ids])
        self.assertEqual(self.webui.posts, [])

    def test_the_bytes_are_read_once_with_the_plan(self):
        self.webui.on_signin = lambda: (self.fixtures / "q3.csv").write_bytes(b"changed after the plan")
        self.run_report()
        self.assertEqual((self.fixtures / "q3.csv").read_bytes(), b"changed after the plan")
        ids = self.uploaded_ids("q3.csv", "q3.xlsx")
        self.assertEqual([upload["parts"][0][1] for upload in self.webui.uploads], [CSV_BYTES, XLSX_BYTES])
        self.assertEqual([manifest.get("attachments") for manifest in self.manifests()], [entries(*ids)])

    # Refusals when the plan is built.
    def assert_file_refused(self, name: str = "q3.csv"):
        self.assert_refused(f"request report-files: attachment {name} is missing, empty or unreadable",
                            request="report-files", phase="report-before")

    def test_a_missing_attachment_is_refused(self):
        (self.fixtures / "q3.xlsx").unlink()
        self.assert_file_refused("q3.xlsx")

    def test_an_empty_attachment_is_refused(self):
        (self.fixtures / "q3.csv").write_bytes(b"")
        self.assert_file_refused()

    def test_a_directory_is_refused(self):
        (self.fixtures / "q3.csv").unlink()
        (self.fixtures / "q3.csv").mkdir()
        self.assert_file_refused()

    def test_a_symlink_to_a_valid_file_is_refused(self):
        (self.fixtures / "q3.csv").rename(self.fixtures / "target.csv")
        (self.fixtures / "q3.csv").symlink_to(self.fixtures / "target.csv")
        self.assertEqual((self.fixtures / "q3.csv").read_bytes(), CSV_BYTES)
        self.assert_file_refused()

    def test_a_fifo_is_refused_without_waiting_for_a_writer(self):
        (self.fixtures / "q3.csv").unlink()
        os.mkfifo(self.fixtures / "q3.csv")
        self.guard_fifo()
        self.assert_file_refused()

    @unittest.skipIf(os.geteuid() == 0, "root reads a mode 000 file")
    def test_an_unreadable_attachment_is_refused(self):
        (self.fixtures / "q3.csv").chmod(0)
        self.assert_file_refused()

    def test_an_invalid_attachments_list_is_refused(self):
        # Each name below that could be opened has a valid file, so only the name rule refuses it.
        for path in (self.tmp / "q3.csv", self.fixtures / "q3.csv\n", self.fixtures / "q3.pdf",
                     self.fixtures / f"{'a' * 41}.csv", self.fixtures / f"q3-{'a' * 38}.csv",
                     self.fixtures / "-q3.csv"):
            path.write_bytes(CSV_BYTES)
        cases = ("q3.csv", {"q3.csv": 1}, None, [], ["q3.csv", 3], ["q3.csv", ["q3.xlsx"]],
                 ["q3.csv", "q3.xlsx", "q3.csv"], ["../q3.csv"], ["q3.csv/../x"], ["q3.csv\n"], ["Q3.csv"],
                 ["q3.pdf"], [f"{'a' * 41}.csv"], [f"q3-{'a' * 38}.csv"], ["-q3.csv"])
        for attachments in cases:
            with self.subTest(attachments=attachments):
                self.use_requests(dict(REPORT_FILES, attachments=attachments))
                self.assert_refused("request report-files has invalid attachments",
                                    request="report-files", phase="report-before")

    def test_hyphenated_names_up_to_a_40_character_stem_are_uploaded(self):
        names = ["q3-regions.xlsx", f"q3-{'a' * 37}.csv"]
        for name in names:
            (self.fixtures / name).write_bytes(CSV_BYTES)
        self.use_requests(dict(REPORT_FILES, attachments=names))
        self.run_report()
        ids = self.uploaded_ids(*names)
        self.assertEqual([item["id"] for item in self.webui.posts[0]["files"]], ids)

    def test_a_smoke_run_ignores_the_attachments_of_an_unselected_report_entry(self):
        self.use_requests(EXPLAINER_ONE, dict(REPORT_FILES, attachments=["missing.csv"]))
        code, _, stderr = self.drive(request=None, phase="smoke")
        self.assertEqual((code, stderr), (0, ""))
        self.assertEqual(self.slots("smoke"), [("explainer-one", 1), ("explainer-one", 2)])
        self.assertEqual(self.webui.uploads, [])

    def test_a_named_report_smoke_entry_ignores_the_attachments_of_a_judged_entry(self):
        self.use_requests(dict(REPORT_FILES, attachments=["missing.csv"]), REPORT_UNCLEAR)
        code, _, stderr = self.drive(request="report-unclear", phase="report-before")
        self.assertEqual((code, stderr), (0, ""))
        self.assertEqual(self.slots("report-before"), [("report-unclear", 1)])
        self.assertEqual(self.webui.uploads, [])

    def test_a_report_phase_that_selects_a_broken_entry_is_refused(self):
        self.use_requests(REPORT_MAIN, dict(REPORT_FILES, attachments=["missing.csv"]))
        self.assert_refused("request report-files: attachment missing.csv is missing, empty or unreadable",
                            request=None, phase="report-after")

    # Upload retries and failures.
    def test_an_upload_answered_500_is_repeated(self):
        self.webui.upload_answers["q3.csv"] = iter([FAILURE])
        self.run_report()
        self.assertEqual([upload["name"] for upload in self.webui.uploads], ["q3.csv", "q3.csv", "q3.xlsx"])
        self.assertEqual(self.webui.uploads[0]["parts"], self.webui.uploads[1]["parts"])
        ids = self.uploaded_ids("q3.csv", "q3.xlsx")
        self.assertEqual([item["id"] for item in self.webui.posts[0]["files"]], ids)

    def test_an_upload_answered_401_signs_in_once_and_is_repeated_with_the_new_token(self):
        self.webui.upload_answers["q3.csv"] = iter([(401, {"detail": "Not authenticated"})])
        self.run_report()
        self.assertEqual([(upload["name"], upload["authorization"]) for upload in self.webui.uploads],
                         [("q3.csv", f"Bearer {SESSION_PREFIX}0"), ("q3.csv", f"Bearer {SESSION_PREFIX}1"),
                          ("q3.xlsx", f"Bearer {SESSION_PREFIX}1")])
        self.assertEqual(self.webui.paths.count(("POST", "/api/v1/auths/signin")), 2)
        ids = self.uploaded_ids("q3.csv", "q3.xlsx")
        self.assertEqual([item["id"] for item in self.webui.posts[0]["files"]], ids)
        self.assert_no_leak_anywhere()

    def assert_infra_without_chat(self, reason: str, *, uploads: int = 1, polls: int = 0):
        """Three infra attempts with this reason, where <id> is the attempt's own file id, and no chat.

        `uploads` and `polls` are the calls for q3.csv per attempt; q3.xlsx is never reached."""
        self.run_report()
        self.assertEqual(self.webui.posts, [], "a chat was created after a failed upload")
        ids = [file["id"] for file in self.webui.files] or ["no id"] * 3
        self.assertEqual([(manifest["outcome"], manifest["failure_class"], manifest["failure_reason"],
                           manifest["chat_id"]) for manifest in self.manifests()],
                         [("failed", "infra", reason.replace("<id>", file_id), None) for file_id in ids])
        self.assertEqual(len(ids), 3)
        self.assertEqual([manifest["attachments"] for manifest in self.manifests()],
                         [entries(file_id if self.webui.files else None, None) for file_id in ids])
        self.assertEqual([upload["name"] for upload in self.webui.uploads], ["q3.csv"] * 3 * uploads)
        self.assertEqual([made for made in self.file_calls() if made[0] == "GET"],
                         [status_call(file_id) for file_id in ids for _ in range(polls)])
        self.assertEqual(self.webui.stops, [])
        self.assertFalse((self.eval_root / "chats.txt").exists(), "the ledger was written")

    def test_an_upload_that_always_fails_is_infra(self):
        self.webui.upload_answers["q3.csv"] = repeat(FAILURE)
        self.assert_infra_without_chat("POST /api/v1/files/?process=true: HTTP 500", uploads=4)

    def test_a_failed_upload_records_a_null_asked_user(self):
        self.webui.upload_answers["q3.csv"] = repeat(FAILURE)
        self.run_report()
        self.assertEqual(self.webui.posts, [])
        manifests = self.manifests()
        self.assertEqual(len(manifests), 3)
        for manifest in manifests:
            self.assertIn("asked_user", manifest)
            self.assertEqual((manifest["chat_id"], manifest["check"], manifest["asked_user"]), (None, None, None))
            self.assertEqual(manifest.get("figures"), [])

    def test_an_upload_answered_404_is_not_repeated(self):
        self.webui.upload_answers["q3.csv"] = repeat((404, {"detail": "Not Found"}))
        self.assert_infra_without_chat("POST /api/v1/files/?process=true: no file id")

    def test_an_upload_answer_without_a_valid_id_is_not_repeated(self):
        # One answer per attempt.
        self.webui.upload_answers["q3.csv"] = iter([
            (200, {"status": True}), (200, [str(uuid.uuid4())]), (200, {"id": f"{uuid.uuid4()}\n"})])
        self.assert_infra_without_chat("POST /api/v1/files/?process=true: no file id")

    # Processing.
    def test_processing_is_polled_until_it_completes(self):
        self.webui.process_answers = {name: iter([(200, {"status": status})])
                                      for name, status in (("q3.csv", "pending"), ("q3.xlsx", "queued"))}
        self.assertEqual(self.run_report(), "")
        csv_id, xlsx_id = self.uploaded_ids("q3.csv", "q3.xlsx")
        self.assertEqual(self.file_calls(), [UPLOAD, status_call(csv_id), status_call(csv_id), UPLOAD,
                                             status_call(xlsx_id), status_call(xlsx_id), COMPLETION])
        self.assertEqual([item["file"]["data"] for item in self.webui.posts[0]["files"]],
                         [{"status": "completed"}] * 2)

    def test_a_file_that_could_not_be_processed_is_reported_and_still_sent(self):
        self.webui.process_answers["q3.csv"] = iter([(200, {"status": "failed"})])
        self.assertEqual(self.run_report(), "eval: attachment q3.csv: WebUI could not process it\n")
        csv_id, xlsx_id = self.uploaded_ids("q3.csv", "q3.xlsx")
        self.assertEqual([(item["id"], item["status"], item["error"], item["file"]["data"])
                          for item in self.webui.posts[0]["files"]],
                         [(csv_id, "uploaded", "", {"status": "failed"}),
                          (xlsx_id, "uploaded", "", {"status": "completed"})])
        self.assertEqual([manifest["outcome"] for manifest in self.manifests()], ["succeeded"])

    def test_a_file_that_stays_pending_is_infra(self):
        self.webui.process_answers["q3.csv"] = repeat((200, {"status": "pending"}))
        with mock.patch.object(DRIVER, "PROCESS_WAIT_SECONDS", 0, create=True):
            self.assert_infra_without_chat("attachment q3.csv was not processed within 0 s", polls=1)

    def use_fake_clock(self) -> list[float]:
        """The driver's clock, which only its sleeps advance, with the real 5 s between status polls."""
        clock = [0.0]

        def advance(seconds):
            clock[0] += seconds

        fake_time = types.SimpleNamespace(time=time.time, monotonic=lambda: clock[0], sleep=advance)
        for name, value in (("RETRY_SECONDS", 5), ("time", fake_time)):
            patcher = mock.patch.object(DRIVER, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        return clock

    def take_100_seconds_per_file(self):
        """Each file is pending at 0, 5, ..., 95 s and completed at 100 s."""
        self.use_fake_clock()
        self.webui.process_answers = {name: iter([(200, {"status": "pending"})] * 20)
                                      for name in ("q3.csv", "q3.xlsx")}

    def test_each_file_has_its_own_wait_and_the_elapsed_time_includes_both(self):
        self.take_100_seconds_per_file()
        self.run_report()
        self.assertEqual([(manifest["outcome"], manifest["failure_reason"], manifest["elapsed_seconds"])
                          for manifest in self.manifests()], [("succeeded", None, 200)])

    def test_the_time_limit_includes_the_upload_time(self):
        self.take_100_seconds_per_file()
        # The chat would finish by the second poll, so only the 200 s of uploads can use up the limit.
        self.webui.scenarios = [scenario(busy_polls=1)]
        with mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 150):
            self.run_report()
        self.assertEqual([(manifest["failure_class"], manifest["failure_reason"])
                          for manifest in self.manifests()], [("model", "time limit")])
        self.assertEqual(self.webui.stops, list(self.webui.chats))

    def test_processing_is_polled_at_once_then_every_five_seconds_for_two_minutes(self):
        clock, polls = self.use_fake_clock(), []

        def pending():
            while True:
                polls.append(clock[0])
                yield 200, {"status": "pending"}

        self.webui.process_answers["q3.csv"] = pending()
        self.assert_infra_without_chat("attachment q3.csv was not processed within 120 s", polls=25)
        self.assertEqual(polls, [start + 5 * poll for start in (0, 120, 240) for poll in range(25)])
        self.assertEqual([manifest["elapsed_seconds"] for manifest in self.manifests()], [120] * 3)

    def test_a_status_answer_without_a_status_is_infra_at_once(self):
        # One answer per attempt: a 404, a non-object and a status that is not a string.
        self.webui.process_answers["q3.csv"] = iter([
            (404, {"detail": "Not Found"}), (200, ["completed"]), (200, {"status": ["completed"]})])
        self.assert_infra_without_chat("GET /api/v1/files/<id>/process/status: no status", polls=1)

    def test_a_status_call_that_always_fails_is_infra(self):
        self.webui.process_answers["q3.csv"] = repeat(FAILURE)
        self.assert_infra_without_chat("GET /api/v1/files/<id>/process/status: HTTP 500", polls=4)

    # Reruns and recovery.
    def test_a_rerun_uploads_and_sends_its_own_files(self):
        self.webui.upload_answers["q3.xlsx"] = iter([FAILURE] * 4)
        self.run_report()
        first_id, csv_id, xlsx_id = self.uploaded_ids("q3.csv", "q3.csv", "q3.xlsx")
        self.assertEqual([item["id"] for item in self.webui.posts[0]["files"]], [csv_id, xlsx_id])
        self.assertEqual([(manifest["outcome"], manifest["attachments"]) for manifest in self.manifests()],
                         [("failed", entries(first_id, None)), ("succeeded", entries(csv_id, xlsx_id))])

    def test_recovery_keeps_the_id_of_a_file_uploaded_before_the_driver_died(self):
        real_open = DRIVER.OPENER.open

        def die_at_the_first_poll(request, *args, **kwargs):
            if request.full_url.endswith("/process/status"):
                raise KeyboardInterrupt
            return real_open(request, *args, **kwargs)

        with mock.patch.object(DRIVER.OPENER, "open", die_at_the_first_poll):
            with self.assertRaises(KeyboardInterrupt):
                self.drive(request="report-files", phase="report-before")
        csv_id, = self.uploaded_ids("q3.csv")
        self.run_report()
        recovered = self.manifests()[0]
        self.assertEqual((recovered["failure_reason"], recovered["attachments"]),
                         ("driver interrupted", entries(csv_id, None)))

    def test_recovery_without_a_recorded_list_writes_null(self):
        base = self.eval_root / "runs" / "report-before" / "report-main"
        for number, pending in enumerate(('{"started_at": "2026-11-17T08:00:00Z"}', "{"), start=1):
            (base / f"r1-a{number}").mkdir(parents=True)
            (base / f"r1-a{number}" / "pending.json").write_text(pending, encoding="utf-8")
        self.use_requests(REPORT_MAIN)
        code, _, stderr = self.drive(request="report-main", phase="report-before")
        self.assertEqual(code, 0, stderr)
        for number in (1, 2):
            recovered = self.manifest(base / f"r1-a{number}")
            self.assertEqual(recovered["failure_reason"], "driver interrupted")
            self.assertIn("attachments", recovered)
            self.assertIsNone(recovered["attachments"])

    # Requests without attachments.
    def test_a_request_without_attachments_makes_no_file_call_and_sends_no_files(self):
        self.use_requests(REPORT_MAIN)
        code, _, stderr = self.drive(request="report-main", phase="report-before")
        self.assertEqual(code, 0, stderr)
        self.assertEqual(self.file_calls(), [COMPLETION])
        self.assertEqual(self.webui.posts[0]["files"], [])
        self.assertNotIn("files", self.webui.posts[0]["user_message"])

    def test_a_request_without_attachments_records_an_empty_list(self):
        self.use_requests(REPORT_MAIN)
        code, _, stderr = self.drive(request="report-main", phase="report-before")
        self.assertEqual(code, 0, stderr)
        run_dir, = self.run_dirs("report-main", "report-before")
        for name in ("manifest.json", "pending.json"):
            recorded = json.loads((run_dir / name).read_text(encoding="utf-8"))
            self.assertIn("attachments", recorded, name)
            self.assertEqual(recorded["attachments"], [], name)


NO_MP4 = ("failed", "model", "no valid MP4")
ASKED = ("failed", "model", "asked the user")
TOOL_ROUND = [call("bash_tool", "a"), result("a", "12 rows")]
PENDING_ASK = call("ask_user", "q", json.dumps({"question": "Name the quarter."}), status="pending")


class AskedUserTests(RequestFileCase):
    """#953: a report manifest says whether the attempt ended by asking the user instead of publishing."""

    def setUp(self):
        super().setUp()
        self.use_requests(*SELECTION_REQUESTS)

    def attempts(self, message, **overrides) -> list[dict]:
        """The manifests of this run's report-before attempts; the chat has no outputs by default."""
        known = self.run_dirs("report-main", "report-before")
        self.webui.scenarios = [scenario(**{"message": message, "outputs": {}, **overrides})]
        code, _, stderr = self.drive(request="report-main", phase="report-before")
        self.assertEqual(code, 0, stderr)
        return [self.manifest(run_dir) for run_dir in self.run_dirs("report-main", "report-before")
                if run_dir not in known]

    def assert_recorded(self, expected: bool | None, outcome: tuple, manifests: list[dict], attempts: int = 1):
        """Each attempt has this outcome and this asked_user, which is null only together with check."""
        self.assertEqual([(manifest["outcome"], manifest["failure_class"], manifest["failure_reason"])
                          for manifest in manifests], [outcome] * attempts)
        for manifest in manifests:
            self.assertIn("asked_user", manifest)
            self.assertIs(manifest["asked_user"], expected)
            self.assertEqual(manifest["check"] is None, expected is None, manifest["check"])

    def assert_asked(self, expected: bool | None, message, outcome: tuple = NO_MP4, attempts: int = 1, **overrides):
        """assert_recorded for a chat without any output."""
        manifests = self.attempts(message, **overrides)
        self.assertEqual([(manifest["mp4"], manifest["skipped_outputs"]) for manifest in manifests],
                         [([], [])] * attempts)
        self.assert_recorded(expected, outcome, manifests, attempts)

    # Asked in text.
    def test_a_closing_question_is_asked_and_stays_model(self):
        rounds = [message_item("我先检查数据。"), *TOOL_ROUND, call("view", "b"), result("b", "ok")]
        cases = {"full-width mark": [*rounds, message_item("材料缺少周期。请问是哪个季度？")],
                 "ASCII mark": [*rounds, message_item("Which quarter is this?")],
                 "no tool call": [reasoning_item("材料缺少周期"), message_item("请问是哪个季度？")],
                 "reasoning first": [*TOOL_ROUND, reasoning_item("材料缺少周期"),
                                     message_item("请问是哪个季度？")]}
        for name, output in cases.items():
            with self.subTest(name):
                self.assert_asked(True, turn(*output))

    # Asked through the tool.
    def test_a_pending_ask_user_call_is_asked_in_an_unfinished_turn(self):
        output = [message_item("需要补充材料。"), PENDING_ASK]
        for name, fields in (("not done", {}), ("error", {"error": {"content": "upstream unavailable"}})):
            with self.subTest(name):
                self.assert_asked(True, turn(*output, done=False, **fields), ASKED)

    def test_a_pending_ask_user_call_is_asked_when_the_chat_was_stopped(self):
        with mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 0):
            self.assert_asked(True, turn(PENDING_ASK, done=False), ("failed", "model", "time limit"),
                              until_stop=True)

    def test_an_answered_ask_user_call_is_not_asked(self):
        self.assert_asked(False, turn(call("ask_user", "q"), result("q", "第三季度"), message_item("已记录。")))

    def test_another_pending_call_is_not_asked(self):
        self.assert_asked(False, turn(message_item("开始渲染。"), call("bash_tool", "b", status="pending")))

    def test_a_question_without_an_outputs_directory_is_asked(self):
        cases = {"text": (turn(reasoning_item("材料缺少周期"), message_item("请问是哪个季度？")), NO_MP4),
                 "pending call": (turn(PENDING_ASK, done=False), ASKED)}
        for name, (message, outcome) in cases.items():
            with self.subTest(name):
                manifests = self.attempts(message, outputs=None)
                self.assertFalse((self.eval_root / "data").exists(), "the fake made an outputs directory")
                self.assert_recorded(True, outcome, manifests)
                self.assertEqual([(manifest["mp4"], manifest["figures"], manifest["skipped_outputs"])
                                  for manifest in manifests], [([], [], [])])

    # An unfinished turn: each case breaks one of the three conditions.
    PARTIAL = [*TOOL_ROUND, message_item("数据对吗？我先检")]

    def test_the_partial_text_of_a_stopped_chat_is_not_asked(self):
        with mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 0):
            self.assert_asked(False, turn(*self.PARTIAL), ("failed", "model", "time limit"), until_stop=True)

    def test_the_partial_text_of_a_failed_turn_is_not_asked(self):
        self.assert_asked(False, turn(*self.PARTIAL, error={"content": "upstream unavailable"}),
                          ("failed", "infra", "model API: upstream unavailable"), attempts=3)

    def test_the_partial_text_of_a_turn_that_is_not_done_is_not_asked(self):
        self.assert_asked(False, turn(*self.PARTIAL, done=False), ("failed", "infra", "task lost"), attempts=3)

    # The closing text.
    def test_only_the_closing_text_counts(self):
        failed = message_item("渲染失败。")
        cases = {
            "before the last call and result": [message_item("数据对吗？我先检查"), *TOOL_ROUND, failed],
            "in a tool result": [call("bash_tool", "a"), result("a", "对吗？"), failed],
            "in a call's arguments": [call("bash_tool", "a", '{"command": "echo ready?"}'),
                                      result("a", "ok"), failed],
            "in reasoning after the last tool item": [*TOOL_ROUND, reasoning_item("要不要问单位？"), failed],
            "no closing message": [message_item("数据对吗？"), *TOOL_ROUND],
            "between a call and its result": [TOOL_ROUND[0], message_item("对吗？"), TOOL_ROUND[1],
                                              message_item("失败。")],
            "before a call without a result": [*TOOL_ROUND, message_item("对吗？"), call("bash_tool", "b")],
        }
        for name, output in cases.items():
            with self.subTest(name):
                self.assert_asked(False, turn(*output))

    def test_the_closing_text_covers_every_item_and_part(self):
        cases = {"first of two items": [message_item("请问是哪个季度？"), message_item("我等你的回复。")],
                 "second of two parts": [message_item("请补充材料：", "单位是什么？")]}
        for name, closing in cases.items():
            with self.subTest(name):
                self.assert_asked(True, turn(*TOOL_ROUND, *closing))

    def test_a_message_without_usable_output_is_not_asked(self):
        for output in ({}, {"output": "请问是哪个季度？"}, {"output": message_item("请问是哪个季度？")},
                       {"output": []}):
            with self.subTest(output=output):
                self.assert_asked(False, {"done": True, "content": "请问是哪个季度？", **output})

    def test_malformed_items_and_parts_are_skipped_and_never_raise(self):
        parts = [None, "对吗？", 7, ["对吗？"], {}, *({"type": "output_text", "text": text}
                                                  for text in (None, 7, ["对吗？"], {"text": "对吗？"}))]
        malformed = [None, "对吗？", 7, ["对吗？"], {}, {"type": ["message"]}, {"type": {"message": "对吗？"}},
                     {"type": "message"}, *({"type": "message", "content": content}
                                            for content in (None, "对吗？", 7, {"text": "对吗？"}, parts))]
        valid = message_item("请问是哪个季度？")
        mixed = {**valid, "content": [*parts, *valid["content"], *parts]}
        cases = {"only malformed": (False, malformed), "a valid item": (True, [*malformed, valid, *malformed]),
                 "a valid part": (True, [mixed])}
        for name, (expected, output) in cases.items():
            with self.subTest(name):
                self.assert_asked(expected, {"done": True, "content": "", "output": output})

    def test_malformed_tool_items_never_raise(self):
        output = [call(["ask_user"], ["a"], status=["pending"]), result({"a": 1}, "ok"),
                  {"type": "function_call_output", "call_id": None, "output": "对吗？"}]
        self.assert_asked(False, turn(*output))
        self.assert_asked(True, turn(*output, message_item("请问是哪个季度？")))

    # A published MP4, or outputs that do not show that none was published.
    def test_a_turn_with_any_mp4_or_skipped_output_is_not_asked(self):
        target = self.tmp / "target.mp4"
        target.write_bytes(MP4_BYTES)
        empty = self.tmp / "outputs"
        empty.mkdir()
        self.write_state("probes.json", {"broken.mp4": INVALID_PROBE})
        question = turn(*TOOL_ROUND, message_item("需要再调整吗？"))
        pending = turn(PENDING_ASK, done=False)
        skipped = {"video.mp4": ("symlink", str(target))}
        succeeded = ("succeeded", None, None)
        cases = {
            "question, valid MP4": (question, {"video.mp4": MP4_BYTES}, succeeded, [True], []),
            "question, invalid MP4": (question, {"broken.mp4": MP4_BYTES}, NO_MP4, [False], []),
            "question, skipped MP4": (question, skipped, NO_MP4, [], ["video.mp4"]),
            "question, unreadable outputs": (question, ("symlink", str(empty)), NO_MP4, [], ["outputs"]),
            "pending call, valid MP4": (pending, {"video.mp4": MP4_BYTES}, ASKED, [True], []),
            "pending call, skipped MP4": (pending, skipped, ASKED, [], ["video.mp4"]),
        }
        for name, (message, outputs, outcome, valid, skipped_names) in cases.items():
            with self.subTest(name):
                manifest, = manifests = self.attempts(message, outputs=outputs)
                self.assertEqual([entry["valid"] for entry in manifest["mp4"]], valid)
                self.assertEqual([entry["name"] for entry in manifest["skipped_outputs"]], skipped_names)
                if skipped_names:
                    # The errno of a symlinked directory differs between systems.
                    self.assertRegex(manifest["skipped_outputs"][0]["reason"],
                                     "^unreadable: " if skipped_names == ["outputs"] else "^symlink$")
                self.assert_recorded(False, outcome, manifests)

    # Outcomes stay.
    def test_an_adapter_fault_with_a_closing_question_is_asked_and_still_rerun(self):
        output = [call("generate_speech", "s"), result("s", "Error: speech synthesis failed: HTTP 502"),
                  message_item("语音服务不可用，要继续吗？")]
        self.assert_asked(True, turn(*output), ("failed", "infra", "adapter: generate_speech"), attempts=3)

    def test_a_kit_failure_with_a_closing_question_is_asked_and_stays_kit(self):
        self.assert_asked(True, turn(*kit_output(CHECK_FAILED), message_item("检查未通过，要继续吗？")),
                          ("failed", "kit", "kit status: check failed (2 reasons)"))

    # A chat that was not read, and one that was read without an assistant message.
    def test_a_chat_that_cannot_be_read_is_null(self):
        self.assert_asked(None, turn(message_item("请问是哪个季度？")), ("failed", "infra", "chat missing"),
                          attempts=3, chat_status=404)

    def assert_no_message(self, message):
        self.assert_asked(False, message, ("failed", "infra", "task lost"), attempts=3)
        for run_dir in self.run_dirs("report-main", "report-before"):
            self.assertEqual(self.manifest(run_dir)["check"], "none")

    def test_a_chat_without_the_assistant_message_is_not_asked(self):
        self.assert_no_message(None)
        for chat in self.webui.chats.values():
            self.assertEqual([message["role"] for message in chat["chat"]["history"]["messages"].values()],
                             ["user"])

    def test_an_assistant_message_that_is_not_an_object_is_not_asked(self):
        self.assert_no_message(["请问是哪个季度？"])

    # The attempt's own phase.
    def test_only_the_manifests_of_report_phases_have_the_key(self):
        for phase in PHASES:
            with self.subTest(phase=phase):
                report = phase.startswith("report-")
                request = "report-main" if report else "explainer-one"
                code, _, stderr = self.drive(request=request, phase=phase)
                self.assertEqual(code, 0, stderr)
                run_dir, = self.run_dirs(request, phase)
                self.assertEqual(set(self.manifest(run_dir)),
                                 MANIFEST_KEYS | {"asked_user"} if report else MANIFEST_KEYS)

    def recovered(self, phase: str, *, by: str, request: str) -> dict:
        """The manifest of runs/<phase>/report-main/r1-a1 once a run of `request` in phase `by` completed it."""
        base = self.eval_root / "runs" / phase / "report-main"
        (base / "r1-a1").mkdir(parents=True)
        (base / "r1-a1" / "pending.json").write_text(json.dumps({
            "user_message_id": str(uuid.uuid4()), "started_at": "2026-11-17T08:00:00Z",
            "chat_id": str(uuid.uuid4())}), encoding="utf-8")
        code, _, stderr = self.drive(request=request, phase=by)
        self.assertEqual(code, 0, stderr)
        self.assertEqual(self.slots(phase), [("report-main", 1)])
        self.assertEqual([path.name for path in base.iterdir()], ["r1-a1"])
        self.assertEqual(self.slots(by), [(request, 1)])
        manifest = self.manifest(base / "r1-a1")
        self.assertEqual((manifest["phase"], manifest["failure_reason"], manifest["check"]),
                         (phase, "driver interrupted", None))
        self.assertEqual(manifest.get("figures"), [])
        return manifest

    def test_a_baseline_run_completes_an_interrupted_report_attempt_in_place(self):
        manifest = self.recovered("report-before", by="baseline", request="explainer-one")
        self.assertIn("asked_user", manifest)
        self.assertIsNone(manifest["asked_user"])
        self.assertEqual(set(manifest), MANIFEST_KEYS | {"asked_user"})

    def test_a_report_run_adds_no_key_to_a_recovered_baseline_attempt_of_a_set_entry(self):
        self.assertNotIn("asked_user", self.recovered("baseline", by="report-before", request="report-main"))


INVALID_PROBE = {"streams": [{"codec_type": "audio", "codec_name": "aac"}], "format": {"duration": "3.0"}}
A_FIGURES = '{"figures": [{"text": "1260万元"}]}'.encode()
B_FIGURES = b"not JSON"
FIGURES_LIMIT = 4 * 1024 ** 2


def copied(name: str, content: bytes) -> dict:
    """The entry of a copied file."""
    return {"name": name, "size": len(content), "sha256": hashlib.sha256(content).hexdigest()}


def probed(name: str) -> dict:
    """The entry of a valid MP4 file."""
    return {**copied(name, MP4_BYTES), "duration": 12.5, "video_codec": "h264", "valid": True}


class FiguresTests(RequestFileCase):
    """#953: the figures file beside each collected MP4 is copied; no figures fault changes the MP4 files."""

    def setUp(self):
        super().setUp()
        self.use_requests(*SELECTION_REQUESTS)

    def collected(self, outputs: dict, request: str = "report-main",
                  phase: str = "report-before", **overrides) -> list[tuple[dict, dict[str, bytes]]]:
        """Per attempt of this run: its manifest, and every output in its run directory with its bytes."""
        known = self.run_dirs(request, phase)
        self.webui.scenarios = [scenario(outputs=outputs, **overrides)]
        code, _, stderr = self.drive(request=request, phase=phase)
        self.assertEqual(code, 0, stderr)
        return [(self.manifest(run_dir),
                 {path.name: path.read_bytes() for path in run_dir.iterdir()
                  if path.name not in ("pending.json", "transcript.json", "manifest.json")})
                for run_dir in self.run_dirs(request, phase) if run_dir not in known]

    def assert_collected(self, manifest: dict, mp4: list, figures: list, skipped: list):
        self.assertEqual(manifest.get("figures"), figures)
        self.assertEqual(manifest["mp4"], mp4)
        self.assertEqual(manifest["skipped_outputs"], skipped)

    # Collected.
    def test_the_figures_file_of_each_mp4_is_copied_and_never_probed(self):
        outputs = {"b.mp4": MP4_BYTES, "a.mp4": MP4_BYTES, "b.figures.json": B_FIGURES,
                   "c.figures.json": A_FIGURES, "a.figures.json.bak": A_FIGURES}
        (manifest, copies), = self.collected(outputs)
        self.assert_collected(manifest, [probed("a.mp4"), probed("b.mp4")],
                              [copied("b.figures.json", B_FIGURES)], [])
        self.assertEqual(copies, {"a.mp4": MP4_BYTES, "b.mp4": MP4_BYTES, "b.figures.json": B_FIGURES})
        self.assertEqual(manifest["outcome"], "succeeded")
        self.assertEqual([entry["argv"][-1] for entry in self.calls("docker") if entry["argv"][:1] == ["run"]],
                         ["/run/a.mp4", "/run/b.mp4"])

    def test_figures_follow_the_mp4_order(self):
        outputs = {"b.figures.json": B_FIGURES, "b.mp4": MP4_BYTES, "a.figures.json": A_FIGURES,
                   "a.mp4": MP4_BYTES}
        (manifest, copies), = self.collected(outputs)
        self.assert_collected(manifest, [probed("a.mp4"), probed("b.mp4")],
                              [copied("a.figures.json", A_FIGURES), copied("b.figures.json", B_FIGURES)], [])
        self.assertEqual(copies, outputs)

    def test_a_smoke_run_collects_one_and_records_an_empty_list_without_one(self):
        for figures in ({"a.figures.json": A_FIGURES}, {}):
            with self.subTest(figures=figures):
                outputs = {"a.mp4": MP4_BYTES, **figures}
                (manifest, copies), = self.collected(outputs, "explainer-one", "smoke")
                self.assert_collected(manifest, [probed("a.mp4")],
                                      [copied(name, content) for name, content in figures.items()], [])
                self.assertEqual(copies, outputs)

    def test_only_the_mp4_suffix_is_replaced_in_a_dotted_name(self):
        outputs = {"b.v2.mp4": MP4_BYTES, "b.v2.figures.json": A_FIGURES, "b.figures.json": B_FIGURES}
        (manifest, copies), = self.collected(outputs)
        self.assert_collected(manifest, [probed("b.v2.mp4")], [copied("b.v2.figures.json", A_FIGURES)], [])
        self.assertEqual(copies, {"b.v2.mp4": MP4_BYTES, "b.v2.figures.json": A_FIGURES})

    def test_an_mp4_name_too_long_for_a_figures_name_records_nothing(self):
        name = "v" * 251 + ".mp4"
        (manifest, copies), = self.collected({name: MP4_BYTES})
        self.assert_collected(manifest, [probed(name)], [], [])
        self.assertEqual(copies, {name: MP4_BYTES})

    def test_the_bytes_are_kept(self):
        content = b"\xff\xfe " + ADMIN_EMAIL.encode() + b" \x80\r\n"
        (manifest, copies), = self.collected({"a.mp4": MP4_BYTES, "a.figures.json": content})
        self.assert_collected(manifest, [probed("a.mp4")], [copied("a.figures.json", content)], [])
        self.assertEqual(copies["a.figures.json"], content)

    # Skipped: the MP4 stays, and the next MP4 and its figures file are still collected.
    def assert_skipped(self, content, reason: str, outcome: tuple = ("succeeded", None, None), attempts: int = 1,
                       **overrides):
        valid = outcome[0] == "succeeded"
        if not valid:
            self.write_state("probes.json", {"a.mp4": INVALID_PROBE, "b.mp4": INVALID_PROBE})
        runs = self.collected({"a.mp4": MP4_BYTES, "a.figures.json": content,
                               "b.mp4": MP4_BYTES, "b.figures.json": B_FIGURES}, **overrides)
        self.assertEqual([(manifest["outcome"], manifest["failure_class"], manifest["failure_reason"])
                          for manifest, _ in runs], [outcome] * attempts)
        for manifest, copies in runs:
            self.assert_collected(
                manifest, [probed(name) if valid else {**probed(name), "duration": 3.0, "video_codec": None,
                                                       "valid": False} for name in ("a.mp4", "b.mp4")],
                [copied("b.figures.json", B_FIGURES)], [{"name": "a.figures.json", "reason": reason}])
            self.assertEqual(copies, {"a.mp4": MP4_BYTES, "b.mp4": MP4_BYTES, "b.figures.json": B_FIGURES})

    def test_a_symlink_is_skipped(self):
        target = self.tmp / "target.figures.json"
        target.write_bytes(A_FIGURES)
        self.assert_skipped(("symlink", str(target)), "symlink")

    def test_a_directory_is_skipped(self):
        self.assert_skipped(("directory",), "not a regular file")

    def test_a_fifo_is_skipped_without_waiting_for_a_writer(self):
        self.guard_fifo()
        self.assert_skipped(("fifo",), "not a regular file")

    def test_a_file_over_the_limit_is_skipped_and_one_at_the_limit_is_copied(self):
        # b.figures.json is exactly at the limit.
        with mock.patch.object(DRIVER, "MAX_FIGURES_BYTES", len(B_FIGURES), create=True):
            self.assert_skipped(B_FIGURES + b"!", "too large")

    def test_the_default_limit_is_4_mib(self):
        outputs = {"a.mp4": MP4_BYTES, "a.figures.json": ("sparse", FIGURES_LIMIT)}
        (manifest, copies), = self.collected(outputs)
        self.assert_collected(manifest, [probed("a.mp4")], [copied("a.figures.json", bytes(FIGURES_LIMIT))], [])
        self.assertEqual(sorted(copies), ["a.figures.json", "a.mp4"])
        self.assert_skipped(("sparse", FIGURES_LIMIT + 1), "too large")

    def without_space(self):
        """Free space for an MP4 file and for b.figures.json, and not for one more byte than an MP4."""
        self.assertLess(len(B_FIGURES), len(MP4_BYTES))
        return mock.patch.object(DRIVER.os, "statvfs", return_value=types.SimpleNamespace(
            f_bavail=len(MP4_BYTES), f_frsize=1))

    def test_a_file_without_space_is_skipped(self):
        with self.without_space():
            self.assert_skipped(MP4_BYTES + b"!", "no space")

    def test_a_file_without_space_and_no_valid_mp4_is_an_infra_failure(self):
        with self.without_space():
            self.assert_skipped(MP4_BYTES + b"!", "no space",
                                ("failed", "infra", "disk: no space for a.figures.json"), attempts=3)

    def test_the_time_limit_precedes_a_file_without_space_and_no_valid_mp4(self):
        with self.without_space(), mock.patch.object(DRIVER, "TIME_LIMIT_SECONDS", 0):
            self.assert_skipped(MP4_BYTES + b"!", "no space", ("failed", "model", "time limit"),
                                until_stop=True)

    def test_a_read_error_mid_copy_is_skipped_without_a_partial_file(self):
        real_read, real_fstat = os.read, os.fstat

        def read(descriptor, count):
            data = real_read(descriptor, count)
            info = real_fstat(descriptor)
            if not data and stat.S_ISREG(info.st_mode) and info.st_size == len(A_FIGURES):
                raise OSError(errno.EIO, "Input/output error")
            return data

        self.assertNotIn(len(A_FIGURES), (len(B_FIGURES), len(MP4_BYTES)))
        with mock.patch.object(DRIVER.os, "read", read):
            self.assert_skipped(A_FIGURES, "unreadable: Input/output error")

    def test_an_unexpected_error_is_skipped_and_stays_out_of_the_outcome(self):
        real_copy = DRIVER.Driver.copy

        def copy(directory, name, target, *limit):
            if name == "a.figures.json":
                raise RuntimeError("boom")
            return real_copy(directory, name, target, *limit)

        with mock.patch.object(DRIVER.Driver, "copy", staticmethod(copy)):
            self.assert_skipped(A_FIGURES, "unreadable: RuntimeError")
            self.assert_skipped(A_FIGURES, "unreadable: RuntimeError", NO_MP4)

    # The lookup follows the MP4's probe and uses the directory opened before it.
    def before_probing_a(self, action):
        """Call action when the driver probes a.mp4, before the real probe."""
        real_probe = DRIVER.Driver.probe

        def probe(driver, run_dir, entry):
            if entry["name"] == "a.mp4":
                action()
            return real_probe(driver, run_dir, entry)

        return mock.patch.object(DRIVER.Driver, "probe", probe)

    def test_a_figures_file_written_during_the_probe_comes_from_the_opened_directory(self):
        moved, decoy = self.tmp / "moved", self.tmp / "decoy"
        decoy.mkdir()
        # Only a.figures.json: a lookup through the path would not find b.figures.json.
        (decoy / "a.figures.json").write_bytes(b"decoy")
        swapped = []

        def swap():
            outputs, = self.eval_root.glob("data/*/outputs")
            (outputs / "a.figures.json").write_bytes(A_FIGURES)
            outputs.rename(moved)
            outputs.symlink_to(decoy)
            swapped.append(outputs)

        with self.before_probing_a(swap):
            (manifest, copies), = self.collected({"a.mp4": MP4_BYTES, "b.mp4": MP4_BYTES,
                                                  "b.figures.json": B_FIGURES})
        outputs, = swapped
        self.assertEqual(((outputs / "a.figures.json").read_bytes(), (moved / "a.figures.json").read_bytes()),
                         (b"decoy", A_FIGURES), "the directories were not swapped")
        self.assertEqual(copies, {"a.mp4": MP4_BYTES, "a.figures.json": A_FIGURES,
                                  "b.mp4": MP4_BYTES, "b.figures.json": B_FIGURES})
        self.assert_collected(manifest, [probed("a.mp4"), probed("b.mp4")],
                              [copied("a.figures.json", A_FIGURES), copied("b.figures.json", B_FIGURES)], [])

    def test_the_figures_file_of_an_mp4_whose_probe_failed_is_neither_collected_nor_listed(self):
        fault = mock.Mock(side_effect=OSError(errno.EAGAIN, "Resource temporarily unavailable"))
        with self.before_probing_a(fault):
            (manifest, copies), = self.collected({"a.mp4": MP4_BYTES, "a.figures.json": A_FIGURES,
                                                  "b.mp4": MP4_BYTES, "b.figures.json": B_FIGURES})
        fault.assert_called_once_with()
        self.assertNotIn("a.figures.json", copies)
        self.assert_collected(
            manifest, [probed("b.mp4")], [copied("b.figures.json", B_FIGURES)],
            [{"name": "a.mp4", "reason": "unreadable: Resource temporarily unavailable"}])
        self.assertEqual((copies["b.mp4"], copies["b.figures.json"]), (MP4_BYTES, B_FIGURES))

    # The MP4 decides whether its figures file is looked for.
    def test_the_figures_file_of_a_skipped_mp4_is_neither_collected_nor_listed(self):
        target = self.tmp / "target.mp4"
        target.write_bytes(MP4_BYTES)
        (manifest, copies), = self.collected({"a.mp4": ("symlink", str(target)), "a.figures.json": A_FIGURES})
        self.assert_collected(manifest, [], [], [{"name": "a.mp4", "reason": "symlink"}])
        self.assertEqual(copies, {})

    def test_figures_files_do_not_count_toward_the_mp4_limit(self):
        for count, beyond in ((20, []), (21, [{"name": "outputs", "reason": "1 more .mp4 entries"}])):
            with self.subTest(count=count):
                names = [f"v{number:02}" for number in range(1, count + 1)]
                (manifest, copies), = self.collected({
                    name + suffix: content for name in names
                    for suffix, content in ((".mp4", MP4_BYTES), (".figures.json", name.encode()))})
                self.assert_collected(manifest, [probed(f"{name}.mp4") for name in names[:20]],
                                      [copied(f"{name}.figures.json", name.encode()) for name in names[:20]],
                                      beyond)
                self.assertEqual(len(copies), 40)


if __name__ == "__main__":
    unittest.main()

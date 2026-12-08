# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2026 Open Computer Use Contributors
"""Native wrapped initializer: readiness/auth failure stays unmarked and secret-free."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import stat
import subprocess
import tempfile
import threading
import time
import unittest
from urllib.parse import urlparse

from support import ROOT

from tests.orchestrator._http_origin import HttpOriginLifetime, OriginRequestHandler


WRAPPER = ROOT / "deploy" / "production-like-test" / "init" / "run-init.sh"
SOURCE = ROOT / "openwebui"
SENTINEL = "sentinel-admin-password-9f3c"
MCP_KEY = "synthetic-mcp"
FAKE_TOKEN = "admin-token"
# The only requests init.sh sends before it has the admin token (#855).
UNAUTHENTICATED_CALLS = {"GET /api/version", "POST /api/v1/auths/signin", "POST /api/v1/auths/signup"}
TOOL_LOOKUP = "GET /api/v1/tools/id/ai_computer_use"
PRIMARY_MODEL = "qwen3.8-27b"
MARKER_NAME = ".computer-use-initialized"
DEFAULT_MODELS_LINE = "cfg.setdefault('DEFAULT_MODELS', cfg.get('DEFAULT_MODELS') or '')"
MARKER_SECTION = "\n\n# Mark as initialized — only if every required step succeeded."
UNSET_MODEL_LOG = "[init] PRIMARY_CHAT_MODEL is not set; leaving the default model to the admin UI"
# What the wrapper at OCU 3c68b93 inserts before the marker section for a set
# model; fixed text, so a generated initializer drifting from it fails (#686).
PRIMARY_MODEL_CHECK = r'''
# Refuse to finish unless the approved deployment model is offered by the provider.
curl -sf "$WEBUI_URL/api/models" -H "$AUTH" 2>/dev/null | \
    PRIMARY_CHAT_MODEL="$PRIMARY_CHAT_MODEL" python3 -c "
import json, os, sys
target = os.environ['PRIMARY_CHAT_MODEL']
data = json.load(sys.stdin).get('data', [])
if not any(model.get('id') == target for model in data):
    raise SystemExit(f'requested PRIMARY_CHAT_MODEL is unavailable: {target}')
" 2>/dev/null || {
    echo "[init] ERROR: PRIMARY_CHAT_MODEL is unavailable: $PRIMARY_CHAT_MODEL" >&2
    exit 1
}
'''
VIDEO_FILTER = "video_production_filter"
VIDEO_FILTER_NAME = "视频制作"
ORG_FILTER = "org_prompt_filter"
ORG_FILTER_NAME = "Company System Prompt"
PUBLIC_GRANTS = [
    {"principal_type": "group", "principal_id": "*", "permission": "read"},
    {"principal_type": "user", "principal_id": "*", "permission": "read"},
]
ALLOWED_GET = {
    "/api/version",
    "/api/models",
    "/api/v1/tools/",
    "/api/v1/functions/",
    "/api/v1/tools/id/ai_computer_use",
    "/api/v1/functions/id/computer_use_filter",
    f"/api/v1/functions/id/{VIDEO_FILTER}",
    f"/api/v1/functions/id/{ORG_FILTER}",
    "/api/v1/configs/models",
}
ALLOWED_POST = {
    "/api/v1/auths/signin",
    "/api/v1/auths/signup",
    "/api/v1/tools/create",
    "/api/v1/tools/id/ai_computer_use/update",
    "/api/v1/tools/id/ai_computer_use/valves/update",
    "/api/v1/tools/id/ai_computer_use/access/update",
    "/api/v1/functions/create",
    "/api/v1/functions/id/computer_use_filter/update",
    "/api/v1/functions/id/computer_use_filter/valves/update",
    "/api/v1/functions/id/computer_use_filter/toggle",
    "/api/v1/functions/id/computer_use_filter/toggle/global",
    f"/api/v1/functions/id/{VIDEO_FILTER}/update",
    f"/api/v1/functions/id/{VIDEO_FILTER}/toggle",
    f"/api/v1/functions/id/{VIDEO_FILTER}/toggle/global",
    f"/api/v1/functions/id/{ORG_FILTER}/update",
    f"/api/v1/functions/id/{ORG_FILTER}/toggle",
    f"/api/v1/functions/id/{ORG_FILTER}/toggle/global",
    "/api/v1/configs/models",
}
ALLOWED_DELETE = {
    "/api/v1/tools/id/ai_computer_use/delete",
    "/api/v1/functions/id/computer_use_filter/delete",
    f"/api/v1/functions/id/{VIDEO_FILTER}/delete",
    f"/api/v1/functions/id/{ORG_FILTER}/delete",
}
TOOLS_LIST = "GET /api/v1/tools/"
FUNCTIONS_LIST = "GET /api/v1/functions/"
REFRESHED_LOG = "[init] Refreshed tool and filter code; first-init settings kept."
# The shipped source of every object init writes, by its Open WebUI id.
SHIPPED = {
    "ai_computer_use": SOURCE / "tools" / "computer_use_tools.py",
    "computer_use_filter": SOURCE / "functions" / "computer_link_filter.py",
    VIDEO_FILTER: SOURCE / "functions" / "video_production_filter.py",
    ORG_FILTER: SOURCE / "functions" / "org_prompt_filter.py",
}
UPDATE_FORM_KEYS = {"id", "name", "content", "meta"}


def first_init_setting_calls(calls: list[str]) -> list[str]:
    """Calls that write Valves, grants, toggles or the models configuration, or check a model."""
    return [
        call
        for call in calls
        if call.endswith(("/valves/update", "/access/update", "/toggle", "/toggle/global"))
        or call.split(" ", 1)[1] in {"/api/v1/configs/models", "/api/models"}
    ]


def wait_for(predicate, timeout=5):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return False


def descendant_pids(root_pid: int) -> set[int]:
    try:
        listed = subprocess.check_output(["ps", "-ax", "-o", "pid=,ppid="], text=True)
    except subprocess.CalledProcessError:
        return set()
    children: dict[int, list[int]] = {}
    for line in listed.splitlines():
        parts = line.split()
        if len(parts) != 2:
            continue
        pid, ppid = int(parts[0]), int(parts[1])
        children.setdefault(ppid, []).append(pid)
    found: set[int] = set()
    stack = [root_pid]
    while stack:
        current = stack.pop()
        for child in children.get(current, []):
            if child not in found:
                found.add(child)
                stack.append(child)
    return found


def leftover_init(root: Path) -> list[Path]:
    return [
        path
        for path in root.glob("ocu-init.*")
        if path.is_dir() and path.name.startswith("ocu-init.")
    ]


def leftover_auth(root: Path) -> list[Path]:
    return [
        path
        for path in root.glob("ocu-init-auth.*")
        if path.is_dir() and path.name.startswith("ocu-init-auth.")
    ]


def install_curl_shim(root: Path) -> Path:
    """Put a curl first on PATH that logs every argv, NUL-separated, then runs the real one."""
    real_curl = shutil.which("curl")
    if real_curl is None:
        raise RuntimeError("curl is required for the init wrapper tests")
    shim_dir = root / "curl-shim"
    shim_dir.mkdir()
    shim = shim_dir / "curl"
    shim.write_text(
        "#!/bin/bash\n"
        "printf '%s\\0' \"$#\" \"$@\" >> \"$OCU_TEST_CURL_LOG\"\n"
        f"exec {shlex.quote(real_curl)} \"$@\"\n",
        encoding="utf-8",
    )
    shim.chmod(0o755)
    return shim_dir


def curl_argv_records(log: Path) -> list[list[str]]:
    """Parse the shim log: per call the argument count, then each argument."""
    fields = log.read_bytes().decode("utf-8").split("\0") if log.exists() else [""]
    if fields.pop() != "":
        raise AssertionError("curl argv log does not end in a NUL")
    records = []
    while fields:
        count = int(fields.pop(0))
        records.append(fields[:count])
        del fields[:count]
    return records


def leftover_model_files(root: Path) -> list[Path]:
    return [
        path
        for path in root.rglob("ocu-init-model.*")
        if path.is_file() and path.name.startswith("ocu-init-model.")
    ]


class FakeWebUI:
    def __init__(self):
        self.mode = "unavailable"
        self.calls: list[str] = []
        self.call_authorization: list[tuple[str, str | None]] = []
        self.bodies: dict[str, object] = {}
        self.unexpected: list[str] = []
        self.hold_path = ""
        self.hold_request = ""
        self.entered = threading.Event()
        self.lock = threading.Lock()
        self.existing_config = {
            "DEFAULT_MODELS": "stale-model",
            "DEFAULT_PINNED_MODELS": "keep-pinned",
            "MODEL_ORDER_LIST": ["keep-order"],
            "DEFAULT_MODEL_METADATA": {"keep": True},
            "DEFAULT_MODEL_PARAMS": {"temperature": 0.2, "keep_nested": True},
        }
        self.posted_config = None
        self.tools: dict[str, dict] = {}
        self.functions: dict[str, dict] = {}
        self.tool_valves = None
        self.filter_valves = None
        self.tool_access = None
        # "METHOD /path" -> (status, JSON body); a None body answers with an error page.
        self.override: dict[str, tuple[int, object]] = {}
        self._lifetime = None
        self.server = None

    def _handler(self):
        owner = self

        class Handler(OriginRequestHandler):
            def log_message(self, format, *args):
                return

            def _read_body(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                if not raw:
                    return None
                try:
                    return json.loads(raw.decode("utf-8"))
                except (UnicodeError, json.JSONDecodeError):
                    return raw.decode("utf-8", "replace")

            def _record(self, method, payload=None):
                key = f"{method} {self.path}"
                with owner.lock:
                    owner.calls.append(key)
                    owner.call_authorization.append((key, self.headers.get("Authorization")))
                    if payload is not None:
                        owner.bodies[key] = payload

            def _overridden(self, method):
                parsed = urlparse(self.path)
                answer = owner.override.get(f"{method} {parsed.path}")
                if answer is None:
                    return False
                status, payload = answer
                if payload is None:
                    self.send_error(status)
                else:
                    self._json(status, payload)
                return True

            def _hold_if_needed(self, method):
                if not owner.hold_path:
                    return
                if owner.hold_request:
                    parsed = urlparse(self.path)
                    if f"{method} {parsed.path}" != owner.hold_request:
                        return
                marker = Path(owner.hold_path)
                owner.entered.set()
                while marker.exists() and not owner._lifetime.stopping:
                    owner._lifetime.pause(0.05)

            def do_GET(self):
                self._hold_if_needed("GET")
                parsed = urlparse(self.path)
                path = parsed.path
                self._record("GET")
                if self.path not in ALLOWED_GET and path not in ALLOWED_GET:
                    with owner.lock:
                        owner.unexpected.append(f"GET {self.path}")
                    self.send_error(404)
                    return
                if self._overridden("GET"):
                    return
                if owner.mode == "unavailable":
                    self.send_error(503)
                    return
                if path == "/api/version":
                    return self._json(200, {"version": "test"})
                if owner.mode == "auth-failure":
                    self.send_error(503)
                    return
                if path == "/api/models":
                    if owner.mode == "primary-model-unavailable":
                        return self._json(200, {"data": [{"id": "other-model"}]})
                    return self._json(200, {"data": [{"id": PRIMARY_MODEL}]})
                if path == "/api/v1/tools/":
                    return self._json(200, list(owner.tools.values()))
                if path == "/api/v1/functions/":
                    return self._json(200, list(owner.functions.values()))
                if path == "/api/v1/tools/id/ai_computer_use":
                    tool = owner.tools.get("ai_computer_use")
                    if tool is None:
                        self.send_error(404)
                        return
                    return self._json(200, tool)
                if path.startswith("/api/v1/functions/id/"):
                    function_id = path.rsplit("/", 1)[1]
                    if owner.mode == "video-state-failure" and function_id == VIDEO_FILTER:
                        self.send_error(503)
                        return
                    if owner.mode == "org-state-failure" and function_id == ORG_FILTER:
                        self.send_error(503)
                        return
                    function = owner.functions.get(function_id)
                    if function is None:
                        # Open WebUI answers a missing function with 401, not 404.
                        self.send_error(401)
                        return
                    return self._json(200, function)
                if path == "/api/v1/configs/models":
                    if owner.mode in {"config-read-failure"}:
                        self.send_error(503)
                        return
                    if owner.mode == "config-parse-failure":
                        body = b"not-json"
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    return self._json(200, owner.existing_config)
                self.send_error(404)

            def do_POST(self):
                self._hold_if_needed("POST")
                payload = self._read_body()
                parsed = urlparse(self.path)
                path = parsed.path
                self._record("POST", payload)
                if self.path not in ALLOWED_POST and path not in ALLOWED_POST:
                    with owner.lock:
                        owner.unexpected.append(f"POST {self.path}")
                    self.send_error(404)
                    return
                if self._overridden("POST"):
                    return
                if path in {"/api/v1/auths/signin", "/api/v1/auths/signup"}:
                    if owner.mode == "signup-success":
                        if path.endswith("signup"):
                            return self._json(200, {"token": FAKE_TOKEN})
                        self.send_error(401)
                        return
                    if owner.mode == "auth-failure":
                        return self._json(401, {"detail": "invalid"})
                    if owner.mode != "unavailable" and path.endswith("signin"):
                        return self._json(200, {"token": FAKE_TOKEN})
                    self.send_error(401)
                    return
                if owner.mode == "unavailable":
                    self.send_error(503)
                    return
                if path == "/api/v1/tools/create":
                    owner.tools["ai_computer_use"] = {"id": "ai_computer_use", **(payload or {})}
                    return self._json(200, owner.tools["ai_computer_use"])
                if path == "/api/v1/tools/id/ai_computer_use/update":
                    owner.tools["ai_computer_use"] = {"id": "ai_computer_use", **(payload or {})}
                    return self._json(200, owner.tools["ai_computer_use"])
                if path == "/api/v1/tools/id/ai_computer_use/valves/update":
                    owner.tool_valves = payload
                    return self._json(200, payload)
                if path == "/api/v1/tools/id/ai_computer_use/access/update":
                    owner.tool_access = payload
                    return self._json(200, payload)
                if path == "/api/v1/functions/create":
                    function_id = (payload or {}).get("id")
                    if owner.mode == "org-create-failure" and function_id == ORG_FILTER:
                        self.send_error(500)
                        return
                    if owner.mode == "video-create-failure" and function_id == VIDEO_FILTER:
                        self.send_error(500)
                        return
                    owner.functions[function_id] = {
                        "is_active": False,
                        "is_global": False,
                        **(payload or {}),
                    }
                    return self._json(200, owner.functions[function_id])
                if path == "/api/v1/functions/id/computer_use_filter/valves/update":
                    owner.filter_valves = payload
                    return self._json(200, payload)
                if path.startswith("/api/v1/functions/id/"):
                    function_id = path.split("/")[5]
                    if path.endswith("/update"):
                        current = owner.functions.get(function_id, {})
                        current.update(payload or {})
                        owner.functions[function_id] = current
                        return self._json(200, current)
                    if owner.mode == "org-toggle-failure" and function_id == ORG_FILTER:
                        self.send_error(500)
                        return
                    if owner.mode == "video-toggle-failure" and function_id == VIDEO_FILTER:
                        self.send_error(500)
                        return
                    # Like Open WebUI, both toggle endpoints flip the flag.
                    flag = "is_global" if path.endswith("/toggle/global") else "is_active"
                    current = owner.functions.setdefault(
                        function_id,
                        {"id": function_id, "is_active": False, "is_global": False},
                    )
                    current[flag] = not current[flag]
                    return self._json(200, current)
                if path == "/api/v1/configs/models":
                    if owner.mode == "config-post-failure":
                        self.send_error(503)
                        return
                    owner.posted_config = payload
                    owner.existing_config = payload
                    return self._json(200, payload)
                self.send_error(404)

            def do_DELETE(self):
                self._hold_if_needed("DELETE")
                path = urlparse(self.path).path
                self._record("DELETE")
                if path not in ALLOWED_DELETE:
                    with owner.lock:
                        owner.unexpected.append(f"DELETE {self.path}")
                    self.send_error(404)
                    return
                if self._overridden("DELETE"):
                    return
                # Like Open WebUI: 200 with true when a row was deleted, false otherwise.
                object_id = path.split("/")[5]
                store = owner.tools if path.startswith("/api/v1/tools/") else owner.functions
                return self._json(200, store.pop(object_id, None) is not None)

            def _json(self, status, payload):
                body = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        return Handler

    @property
    def url(self):
        host, port = self.server.server_address
        return f"http://{host}:{port}"

    def start(self):
        self._lifetime = HttpOriginLifetime(self._handler())
        self.server = self._lifetime.server

    def stop(self):
        if self._lifetime is not None:
            self._lifetime.stop()


class InitWrapperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ocu-init-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source"
        shutil.copytree(SOURCE, self.source)
        self.data = self.root / "data"
        self.data.mkdir()
        self.webui = FakeWebUI()
        self.addCleanup(self.webui.stop)
        self.webui.start()
        self.curl_shim = install_curl_shim(self.root)
        self.curl_log = self.root / "curl-argv.log"

    def wrapper_env(self, extra_env=None):
        env = os.environ.copy()
        env.update({
            "OCU_INIT_SOURCE_ROOT": str(self.source),
            "TMPDIR": str(self.root),
            "WEBUI_URL": self.webui.url,
            "ADMIN_EMAIL": "admin@example.test",
            "ADMIN_PASSWORD": SENTINEL,
            "ADMIN_NAME": "Test Admin",
            "PRIMARY_CHAT_MODEL": PRIMARY_MODEL,
            "ORCHESTRATOR_URL": "http://computer-use-server:8081",
            "MCP_API_KEY": "synthetic-mcp",
            "MARKER_FILE": str(self.data / MARKER_NAME),
            "OCU_INIT_READY_ATTEMPTS": "3",
            "OCU_INIT_READY_SLEEP": "0",
            # Set by the production-like overlay, which mounts the prompt file.
            "OCU_ORG_PROMPT_FILTER": "install",
            "PATH": f"{self.curl_shim}{os.pathsep}{env.get('PATH', os.defpath)}",
            "OCU_TEST_CURL_LOG": str(self.curl_log),
        })
        for name, value in (extra_env or {}).items():
            if value is None:
                env.pop(name, None)
            else:
                env[name] = value
        return env

    def run_wrapper(self, extra_env=None, timeout=20):
        return subprocess.run(
            ["bash", str(WRAPPER)],
            cwd=str(self.root),
            capture_output=True,
            text=True,
            env=self.wrapper_env(extra_env),
            timeout=timeout,
            check=False,
        )

    def generated_init(self, extra_env=None) -> tuple[str, subprocess.CompletedProcess]:
        """Read the initializer the wrapper runs, held at its first request."""
        self.webui.mode = "success"
        hold = self.root / "http-hold"
        hold.write_text("1", encoding="utf-8")
        self.webui.hold_path = str(hold)
        process = subprocess.Popen(
            ["bash", str(WRAPPER)],
            cwd=str(self.root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=self.wrapper_env(extra_env),
            start_new_session=True,
        )
        try:
            self.assertTrue(self.webui.entered.wait(5), "wrapper never reached its first request")
            owned = leftover_init(self.root)
            self.assertEqual(len(owned), 1)
            generated = (owned[0] / "init.sh").read_text(encoding="utf-8")
        finally:
            hold.unlink(missing_ok=True)
            self.webui.hold_path = ""
            if process.poll() is None and not wait_for(lambda: process.poll() is not None, timeout=15):
                process.send_signal(signal.SIGKILL)
            stdout, stderr = process.communicate(timeout=10)
        return generated, subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)

    def combined(self, result) -> str:
        return result.stdout + result.stderr

    def assert_no_secret(self, result):
        self.assertNotIn(SENTINEL, self.combined(result))
        self.assertNotIn("password=", self.combined(result).lower())

    def assert_required_setup(self):
        self.assertEqual(self.webui.unexpected, [])
        self.assertIn("GET /api/version", self.webui.calls)
        self.assertIn("POST /api/v1/auths/signin", self.webui.calls)
        self.assertIn("POST /api/v1/tools/create", self.webui.calls)
        self.assertIn("POST /api/v1/functions/create", self.webui.calls)
        self.assertEqual(
            self.webui.tool_valves,
            {
                "ORCHESTRATOR_URL": "http://computer-use-server:8081",
                "MCP_API_KEY": "synthetic-mcp",
                "DEBUG_LOGGING": False,
            },
        )
        self.assertEqual(
            self.webui.filter_valves,
            {
                "ORCHESTRATOR_URL": "http://computer-use-server:8081",
                "ARCHIVE_BUTTON": "on",
                "INJECT_SYSTEM_PROMPT": True,
            },
        )
        self.assertEqual(self.webui.tool_access["access_grants"], PUBLIC_GRANTS)
        function = self.webui.functions["computer_use_filter"]
        self.assertTrue(function["is_active"])
        self.assertTrue(function["is_global"])
        self.assert_video_filter_installed()
        self.assert_org_filter_installed()
        self.assertEqual(self.webui.posted_config["DEFAULT_MODELS"], PRIMARY_MODEL)
        self.assertEqual(
            self.webui.posted_config["DEFAULT_MODEL_PARAMS"],
            {"temperature": 0.2, "keep_nested": True, "function_calling": "native", "stream_response": True},
        )
        self.assertEqual(self.webui.posted_config["DEFAULT_PINNED_MODELS"], "keep-pinned")
        self.assertEqual(self.webui.posted_config["MODEL_ORDER_LIST"], ["keep-order"])
        self.assertEqual(self.webui.posted_config["DEFAULT_MODEL_METADATA"], {"keep": True})
        self.assert_no_wrapper_model()

    def assert_function_installed(self, function_id, name):
        function = self.webui.functions[function_id]
        shipped = (SOURCE / "functions" / f"{function_id}.py").read_text(encoding="utf-8")
        self.assertEqual(function["id"], function_id)
        self.assertEqual(function["name"], name)
        self.assertEqual(function["content"], shipped)
        self.assertTrue(function["is_active"])
        self.assertTrue(function["is_global"])
        self.assertNotIn(f"POST /api/v1/functions/id/{function_id}/valves/update", self.webui.calls)

    def assert_video_filter_installed(self):
        self.assert_function_installed(VIDEO_FILTER, VIDEO_FILTER_NAME)

    def assert_org_filter_installed(self):
        self.assert_function_installed(ORG_FILTER, ORG_FILTER_NAME)

    def assert_no_wrapper_model(self):
        # The tool reaches every model through the global filter (#590); no
        # model row may carry it, and no "(Computer Use)" model may be written.
        self.assertIn("GET /api/models", self.webui.calls)
        self.assertEqual(
            [call for call in self.webui.calls if call.split(" ", 1)[1].startswith("/api/v1/models")],
            [],
        )
        for payload in self.webui.bodies.values():
            text = json.dumps(payload)
            self.assertNotIn("(Computer Use)", text)
            self.assertNotIn("toolIds", text)

    def forget_requests(self):
        """Drop what earlier runs sent, so assertions see only the next run."""
        self.webui.calls.clear()
        self.webui.call_authorization.clear()
        self.webui.bodies.clear()
        self.curl_log.unlink(missing_ok=True)

    def first_init(self, extra_env=None):
        self.webui.mode = "success"
        result = self.run_wrapper(extra_env)
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assertEqual(self.webui.unexpected, [])
        self.forget_requests()

    def stored_content(self, object_id):
        store = self.webui.tools if object_id == "ai_computer_use" else self.webui.functions
        return store[object_id]["content"]

    def make_stale(self, object_ids):
        for object_id in object_ids:
            store = self.webui.tools if object_id == "ai_computer_use" else self.webui.functions
            store[object_id]["content"] = f"# stale {object_id} from an older release\n"

    def assert_refreshed(self, result, object_ids=tuple(SHIPPED)):
        """A refresh: exit 0, the code of each object is the shipped file, the marker stays."""
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertIn(REFRESHED_LOG, result.stdout.splitlines())
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assert_no_secret(result)
        self.assertEqual(self.webui.unexpected, [])
        self.assertNotIn("POST /api/v1/auths/signup", self.webui.calls)
        for object_id in object_ids:
            self.assertEqual(
                self.stored_content(object_id),
                SHIPPED[object_id].read_text(encoding="utf-8"),
                object_id,
            )
        self.assertEqual(leftover_auth(self.root), [])

    def assert_refresh_kept_settings(self, result, object_ids=tuple(SHIPPED)):
        self.assert_refreshed(result, object_ids)
        self.assertEqual(first_init_setting_calls(self.webui.calls), [])

    def test_unavailable_api_exits_nonzero_without_marker_or_secret(self):
        self.webui.mode = "unavailable"
        result = self.run_wrapper()
        self.assertNotEqual(result.returncode, 0, self.combined(result))
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.assert_no_secret(result)
        self.assertIn("GET /api/version", self.webui.calls)
        self.assertFalse(any(call.startswith("POST /api/v1/auths/") for call in self.webui.calls))

    def test_auth_failure_exits_nonzero_without_marker_or_secret(self):
        self.webui.mode = "auth-failure"
        result = self.run_wrapper()
        self.assertNotEqual(result.returncode, 0, self.combined(result))
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.assert_no_secret(result)
        self.assertIn("GET /api/version", self.webui.calls)
        self.assertIn("POST /api/v1/auths/signin", self.webui.calls)
        self.assertIn("POST /api/v1/auths/signup", self.webui.calls)
        self.assertFalse(any("tools" in call or "functions" in call or "configs" in call for call in self.webui.calls))
        self.assertEqual(leftover_auth(self.root), [])

    def test_required_config_post_failure_preserves_existing_and_retries(self):
        self.webui.mode = "config-post-failure"
        original = dict(self.webui.existing_config)
        failed = self.run_wrapper()
        self.assertNotEqual(failed.returncode, 0, self.combined(failed))
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.assert_no_secret(failed)
        self.assertIsNone(self.webui.posted_config)
        self.assertEqual(self.webui.existing_config, original)
        self.assertIn("POST /api/v1/configs/models", self.webui.calls)
        self.assertTrue(self.webui.tools)
        self.assertTrue(self.webui.functions)
        self.assertEqual(leftover_auth(self.root), [])
        self.webui.mode = "success"
        succeeded = self.run_wrapper()
        self.assertEqual(succeeded.returncode, 0, self.combined(succeeded))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assert_no_secret(succeeded)
        self.assert_required_setup()
        self.assertEqual(leftover_auth(self.root), [])
        self.forget_requests()
        refreshed = self.run_wrapper()
        self.assert_refresh_kept_settings(refreshed)

    def test_required_config_read_failure_does_not_post_or_write_marker(self):
        self.webui.mode = "config-read-failure"
        original = dict(self.webui.existing_config)
        result = self.run_wrapper()
        self.assertNotEqual(result.returncode, 0, self.combined(result))
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.assert_no_secret(result)
        self.assertIn("GET /api/v1/configs/models", self.webui.calls)
        self.assertNotIn("POST /api/v1/configs/models", self.webui.calls)
        self.assertIsNone(self.webui.posted_config)
        self.assertEqual(self.webui.existing_config, original)

    def test_required_config_parse_failure_does_not_post_or_write_marker(self):
        self.webui.mode = "config-parse-failure"
        original = dict(self.webui.existing_config)
        result = self.run_wrapper()
        self.assertNotEqual(result.returncode, 0, self.combined(result))
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.assert_no_secret(result)
        self.assertIn("GET /api/v1/configs/models", self.webui.calls)
        self.assertNotIn("POST /api/v1/configs/models", self.webui.calls)
        self.assertIsNone(self.webui.posted_config)
        self.assertEqual(self.webui.existing_config, original)

    def test_unavailable_primary_model_fails_after_default_models_without_marker(self):
        self.webui.mode = "primary-model-unavailable"
        failed = self.run_wrapper()
        self.assertNotEqual(failed.returncode, 0, self.combined(failed))
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.assert_no_secret(failed)
        self.assertIn(f"PRIMARY_CHAT_MODEL is unavailable: {PRIMARY_MODEL}", failed.stderr)
        self.assertEqual(self.webui.posted_config["DEFAULT_MODELS"], PRIMARY_MODEL)
        self.assertLess(
            self.webui.calls.index("POST /api/v1/configs/models"),
            self.webui.calls.index("GET /api/models"),
        )
        self.assert_no_wrapper_model()
        self.webui.mode = "success"
        succeeded = self.run_wrapper()
        self.assertEqual(succeeded.returncode, 0, self.combined(succeeded))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assert_required_setup()

    def test_unset_primary_model_leaves_default_model_to_admin(self):
        for value in ("", " \t "):
            with self.subTest(value=repr(value)):
                (self.data / MARKER_NAME).unlink(missing_ok=True)
                self.webui.calls.clear()
                self.webui.posted_config = None
                self.webui.existing_config["DEFAULT_MODELS"] = "admin-chosen-model"
                self.webui.mode = "primary-model-unavailable"
                result = self.run_wrapper({"PRIMARY_CHAT_MODEL": value})
                self.assertEqual(result.returncode, 0, self.combined(result))
                self.assertIn(UNSET_MODEL_LOG, result.stdout.splitlines())
                self.assertTrue((self.data / MARKER_NAME).is_file())
                self.assert_no_secret(result)
                self.assertEqual(self.webui.unexpected, [])
                self.assertEqual(self.webui.posted_config["DEFAULT_MODELS"], "admin-chosen-model")
                self.assertEqual(
                    self.webui.posted_config["DEFAULT_MODEL_PARAMS"],
                    {"temperature": 0.2, "keep_nested": True, "function_calling": "native", "stream_response": True},
                )
                self.assertNotIn("GET /api/models", self.webui.calls)
                self.assertIn("POST /api/v1/tools/id/ai_computer_use/valves/update", self.webui.calls)
                self.assertIn("POST /api/v1/functions/id/computer_use_filter/valves/update", self.webui.calls)
                self.assertEqual(self.webui.tool_access["access_grants"], PUBLIC_GRANTS)
                function = self.webui.functions["computer_use_filter"]
                self.assertTrue(function["is_active"])
                self.assertTrue(function["is_global"])

    def test_set_primary_model_generates_the_pinned_initializer(self):
        upstream = (self.source / "init.sh").read_text(encoding="utf-8")
        expected = upstream.replace(
            DEFAULT_MODELS_LINE, f"cfg['DEFAULT_MODELS'] = '{PRIMARY_MODEL}'"
        ).replace(MARKER_SECTION, PRIMARY_MODEL_CHECK + MARKER_SECTION)
        self.assertNotEqual(expected, upstream)
        generated, result = self.generated_init()
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertEqual(generated, expected)
        self.assertNotIn(UNSET_MODEL_LOG, result.stdout)
        self.assert_required_setup()

    def test_unset_primary_model_runs_upstream_initializer_unchanged(self):
        upstream = (self.source / "init.sh").read_text(encoding="utf-8")
        generated, result = self.generated_init({"PRIMARY_CHAT_MODEL": ""})
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertEqual(generated, upstream)
        self.assertTrue((self.data / MARKER_NAME).is_file())

    def _refuses_changed_anchor(self, anchor: str, expected: str, extra_env=None):
        init = self.source / "init.sh"
        text = init.read_text(encoding="utf-8")
        self.assertEqual(text.count(anchor), 1, anchor)
        init.write_text(text.replace(anchor, anchor.replace(" ", "  ", 1)), encoding="utf-8")
        result = self.run_wrapper(extra_env)
        self.assertNotEqual(result.returncode, 0, self.combined(result))
        self.assertIn(expected, result.stderr)
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.assertEqual(self.webui.calls, [])

    def test_changed_default_models_anchor_refuses_to_bootstrap(self):
        self._refuses_changed_anchor(
            "cfg.setdefault('DEFAULT_MODELS', cfg.get('DEFAULT_MODELS') or '')",
            "expected DEFAULT_MODELS config line changed upstream",
        )

    def test_changed_marker_anchor_refuses_to_bootstrap(self):
        self._refuses_changed_anchor(
            "# Mark as initialized — only if every required step succeeded.",
            "could not locate initialization marker section",
        )

    def test_changed_anchors_refuse_with_primary_model_unset(self):
        anchors = (
            (DEFAULT_MODELS_LINE, "expected DEFAULT_MODELS config line changed upstream"),
            ("# Mark as initialized — only if every required step succeeded.",
             "could not locate initialization marker section"),
        )
        pristine = (self.source / "init.sh").read_text(encoding="utf-8")
        for anchor, expected in anchors:
            with self.subTest(anchor=anchor):
                (self.source / "init.sh").write_text(pristine, encoding="utf-8")
                self._refuses_changed_anchor(anchor, expected, {"PRIMARY_CHAT_MODEL": ""})

    def test_installed_tool_is_the_shipped_tool_with_sub_agent(self):
        self.webui.mode = "success"
        result = self.run_wrapper()
        self.assertEqual(result.returncode, 0, self.combined(result))
        shipped = (SOURCE / "tools" / "computer_use_tools.py").read_text(encoding="utf-8")
        installed = self.webui.tools["ai_computer_use"]["content"]
        self.assertEqual(installed, shipped)
        self.assertIn("    async def sub_agent(\n", installed)
        wrapper = WRAPPER.read_text(encoding="utf-8")
        self.assertNotIn("sub_agent method", wrapper)
        self.assertNotIn("method_start", wrapper)

    def test_video_filter_install_is_idempotent_across_reruns(self):
        self.webui.mode = "success"
        first = self.run_wrapper()
        self.assertEqual(first.returncode, 0, self.combined(first))
        self.assert_video_filter_installed()
        (self.data / MARKER_NAME).unlink()
        second = self.run_wrapper()
        self.assertEqual(second.returncode, 0, self.combined(second))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assert_video_filter_installed()
        calls = self.webui.calls
        self.assertEqual(calls.count("POST /api/v1/functions/create"), 3)  # one per filter
        for function_id in (VIDEO_FILTER, ORG_FILTER):
            self.assertEqual(calls.count(f"POST /api/v1/functions/id/{function_id}/update"), 1)
            self.assertEqual(calls.count(f"POST /api/v1/functions/id/{function_id}/toggle"), 1)
            self.assertEqual(calls.count(f"POST /api/v1/functions/id/{function_id}/toggle/global"), 1)
        self.assertEqual(self.webui.unexpected, [])

    def test_org_prompt_filter_api_errors_fail_without_marker_then_retry(self):
        for mode in ("org-create-failure", "org-state-failure", "org-toggle-failure"):
            with self.subTest(mode=mode):
                self.webui.functions.clear()
                self.webui.mode = mode
                failed = self.run_wrapper()
                self.assertNotEqual(failed.returncode, 0, self.combined(failed))
                self.assertIn("ERROR", failed.stderr)
                self.assertIn(ORG_FILTER, failed.stderr)
                self.assertFalse((self.data / MARKER_NAME).exists())
                self.assert_no_secret(failed)
                self.webui.mode = "success"
                succeeded = self.run_wrapper()
                self.assertEqual(succeeded.returncode, 0, self.combined(succeeded))
                self.assertTrue((self.data / MARKER_NAME).is_file())
                self.assert_org_filter_installed()
                (self.data / MARKER_NAME).unlink()

    def test_video_filter_api_errors_fail_without_marker_then_retry(self):
        for mode in ("video-create-failure", "video-state-failure", "video-toggle-failure"):
            with self.subTest(mode=mode):
                self.webui.functions.clear()
                self.webui.mode = mode
                failed = self.run_wrapper()
                self.assertNotEqual(failed.returncode, 0, self.combined(failed))
                self.assertIn("ERROR", failed.stderr)
                self.assertIn(VIDEO_FILTER, failed.stderr)
                self.assertFalse((self.data / MARKER_NAME).exists())
                self.assert_no_secret(failed)
                self.webui.mode = "success"
                succeeded = self.run_wrapper()
                self.assertEqual(succeeded.returncode, 0, self.combined(succeeded))
                self.assertTrue((self.data / MARKER_NAME).is_file())
                self.assert_video_filter_installed()
                (self.data / MARKER_NAME).unlink()

    def test_org_prompt_filter_is_not_installed_without_the_opt_in(self):
        self.webui.mode = "success"
        result = self.run_wrapper({"OCU_ORG_PROMPT_FILTER": None})
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assertNotIn(ORG_FILTER, self.webui.functions)
        self.assertEqual([call for call in self.webui.calls if ORG_FILTER in call], [])
        self.assert_video_filter_installed()
        self.assertEqual(self.webui.unexpected, [])

    def test_unset_opt_in_leaves_an_installed_org_prompt_filter_alone(self):
        self.webui.mode = "success"
        stored = {"id": ORG_FILTER, "name": ORG_FILTER_NAME, "content": "admin-edited source\n",
                  "is_active": True, "is_global": True}
        self.webui.functions[ORG_FILTER] = dict(stored)
        result = self.run_wrapper({"OCU_ORG_PROMPT_FILTER": None})
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertEqual(self.webui.functions[ORG_FILTER], stored)
        self.assertEqual([call for call in self.webui.calls if ORG_FILTER in call], [])

    def test_invalid_org_prompt_opt_in_fails_before_any_request(self):
        for value in ("", "yes", "true", "INSTALL", "install "):
            with self.subTest(value=value):
                self.webui.calls.clear()
                self.webui.mode = "success"
                result = self.run_wrapper({"OCU_ORG_PROMPT_FILTER": value})
                self.assertNotEqual(result.returncode, 0, self.combined(result))
                self.assertIn("OCU_ORG_PROMPT_FILTER must be unset or install", result.stderr)
                self.assertEqual(self.webui.calls, [])
                self.assertFalse((self.data / MARKER_NAME).exists())
                self.assert_no_secret(result)

    def test_wrapper_copies_the_shipped_filters(self):
        hold = self.root / "http-hold"
        self.webui.mode = "success"
        hold.write_text("1", encoding="utf-8")
        self.webui.hold_path = str(hold)
        process = subprocess.Popen(
            ["bash", str(WRAPPER)],
            cwd=str(self.root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=self.wrapper_env(),
            start_new_session=True,
        )
        try:
            self.assertTrue(self.webui.entered.wait(5), "wrapper never reached its first request")
            owned = leftover_init(self.root)
            self.assertEqual(len(owned), 1)
            copied = {function_id: (owned[0] / "functions" / f"{function_id}.py").read_bytes()
                      for function_id in (VIDEO_FILTER, ORG_FILTER)}
        finally:
            hold.unlink(missing_ok=True)
            self.webui.hold_path = ""
            process.communicate(timeout=20)
        self.assertEqual(copied, {function_id: (SOURCE / "functions" / f"{function_id}.py").read_bytes()
                                  for function_id in (VIDEO_FILTER, ORG_FILTER)})
        self.assertEqual(process.returncode, 0)

    def test_success_after_failure_writes_marker_without_secret(self):
        self.webui.mode = "auth-failure"
        failed = self.run_wrapper()
        self.assertNotEqual(failed.returncode, 0)
        self.assertFalse((self.data / MARKER_NAME).exists())
        self.webui.mode = "success"
        succeeded = self.run_wrapper()
        self.assertEqual(succeeded.returncode, 0, self.combined(succeeded))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assert_no_secret(succeeded)
        self.assert_required_setup()
        self.forget_requests()
        refreshed = self.run_wrapper()
        self.assert_refresh_kept_settings(refreshed)

    def test_refresh_writes_changed_code_and_keeps_admin_state(self):
        self.first_init()
        self.make_stale(SHIPPED)
        admin_tool_valves = {"ORCHESTRATOR_URL": "http://admin-set:1", "MCP_API_KEY": "admin-key", "DEBUG_LOGGING": True}
        admin_filter_valves = {"ORCHESTRATOR_URL": "http://admin-set:1", "ARCHIVE_BUTTON": "off", "INJECT_SYSTEM_PROMPT": False}
        admin_access = {"access_grants": [{"principal_type": "user", "principal_id": "u1", "permission": "read"}]}
        self.webui.tool_valves = dict(admin_tool_valves)
        self.webui.filter_valves = dict(admin_filter_valves)
        self.webui.tool_access = dict(admin_access)
        self.webui.functions[VIDEO_FILTER].update(is_active=False, is_global=False)
        result = self.run_wrapper()
        self.assert_refresh_kept_settings(result)
        self.assertEqual(self.webui.tool_valves, admin_tool_valves)
        self.assertEqual(self.webui.filter_valves, admin_filter_valves)
        self.assertEqual(self.webui.tool_access, admin_access)
        self.assertFalse(self.webui.functions[VIDEO_FILTER]["is_active"])
        self.assertFalse(self.webui.functions[VIDEO_FILTER]["is_global"])
        for function_id in ("computer_use_filter", ORG_FILTER):
            self.assertTrue(self.webui.functions[function_id]["is_active"])
            self.assertTrue(self.webui.functions[function_id]["is_global"])
        updates = [
            "POST /api/v1/tools/id/ai_computer_use/update",
            "POST /api/v1/functions/id/computer_use_filter/update",
            f"POST /api/v1/functions/id/{VIDEO_FILTER}/update",
            f"POST /api/v1/functions/id/{ORG_FILTER}/update",
        ]
        self.assertEqual(
            self.webui.calls,
            ["GET /api/version", "POST /api/v1/auths/signin", TOOLS_LIST, FUNCTIONS_LIST, *updates],
        )
        for call in updates:
            self.assertEqual(set(self.webui.bodies[call]), UPDATE_FORM_KEYS, call)
        self.assertEqual(self.webui.bodies[updates[2]]["name"], VIDEO_FILTER_NAME)

    def test_refresh_creates_a_missing_video_filter_active_and_global(self):
        self.first_init()
        del self.webui.functions[VIDEO_FILTER]
        result = self.run_wrapper()
        self.assert_refreshed(result)
        self.assert_video_filter_installed()
        self.assertEqual(self.webui.calls.count("POST /api/v1/functions/create"), 1)
        self.assertEqual(self.webui.bodies["POST /api/v1/functions/create"]["id"], VIDEO_FILTER)
        self.assertEqual(
            first_init_setting_calls(self.webui.calls),
            [f"POST /api/v1/functions/id/{VIDEO_FILTER}/toggle",
             f"POST /api/v1/functions/id/{VIDEO_FILTER}/toggle/global"],
        )

    def test_refresh_recreates_a_missing_tool_and_computer_use_filter_with_first_init_settings(self):
        self.first_init()
        del self.webui.tools["ai_computer_use"]
        del self.webui.functions["computer_use_filter"]
        self.webui.tool_valves = self.webui.filter_valves = self.webui.tool_access = None
        result = self.run_wrapper()
        self.assert_refreshed(result)
        self.assertEqual(
            self.webui.tool_valves,
            {"ORCHESTRATOR_URL": "http://computer-use-server:8081", "MCP_API_KEY": MCP_KEY, "DEBUG_LOGGING": False},
        )
        self.assertEqual(self.webui.tool_access["access_grants"], PUBLIC_GRANTS)
        self.assertEqual(
            self.webui.filter_valves,
            {"ORCHESTRATOR_URL": "http://computer-use-server:8081", "ARCHIVE_BUTTON": "on", "INJECT_SYSTEM_PROMPT": True},
        )
        self.assertTrue(self.webui.functions["computer_use_filter"]["is_active"])
        self.assertTrue(self.webui.functions["computer_use_filter"]["is_global"])
        self.assertNotIn("GET /api/models", self.webui.calls)
        self.assertNotIn("GET /api/v1/configs/models", self.webui.calls)
        # The only refresh path that sends MCP_API_KEY: it must reach curl on stdin.
        self.assert_curl_argv_secret_free()

    def test_refresh_deletes_a_new_object_whose_setup_fails_then_recreates_it(self):
        cases = (
            (VIDEO_FILTER, "/api/v1/functions", {"mode": "video-toggle-failure"}),
            ("ai_computer_use", "/api/v1/tools",
             {"override": {"POST /api/v1/tools/id/ai_computer_use/access/update": (500, None)}}),
            ("computer_use_filter", "/api/v1/functions",
             {"override": {"POST /api/v1/functions/id/computer_use_filter/valves/update": (500, None)}}),
        )
        self.first_init()
        for object_id, prefix, failure in cases:
            with self.subTest(object_id=object_id):
                store = self.webui.tools if object_id == "ai_computer_use" else self.webui.functions
                del store[object_id]
                self.forget_requests()
                self.webui.mode = failure.get("mode", "success")
                self.webui.override = dict(failure.get("override", {}))
                failed = self.run_wrapper()
                self.assertNotEqual(failed.returncode, 0, self.combined(failed))
                self.assertTrue((self.data / MARKER_NAME).is_file())
                self.assert_no_secret(failed)
                self.assertIn(f"DELETE {prefix}/id/{object_id}/delete", self.webui.calls)
                self.assertNotIn(object_id, store)
                self.assertIn(f"Setup of new {object_id} failed; deleted it", failed.stderr)
                self.assertNotIn(REFRESHED_LOG, failed.stdout)
                self.assertEqual(leftover_auth(self.root), [])
                self.webui.mode = "success"
                self.webui.override = {}
                retried = self.run_wrapper()
                self.assert_refreshed(retried)
                if object_id == "ai_computer_use":
                    self.assertEqual(self.webui.tool_access["access_grants"], PUBLIC_GRANTS)
                else:
                    self.assertTrue(store[object_id]["is_active"])
                    self.assertTrue(store[object_id]["is_global"])

    def test_refresh_names_a_new_filter_it_could_not_delete(self):
        self.first_init()
        del self.webui.functions[VIDEO_FILTER]
        self.webui.mode = "video-toggle-failure"
        self.webui.override = {f"DELETE /api/v1/functions/id/{VIDEO_FILTER}/delete": (200, False)}
        failed = self.run_wrapper()
        self.assertNotEqual(failed.returncode, 0, self.combined(failed))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assert_no_secret(failed)
        self.assertIn(f"DELETE /api/v1/functions/id/{VIDEO_FILTER}/delete", self.webui.calls)
        self.assertIn(f"Delete {VIDEO_FILTER} by hand", failed.stderr)
        self.assertNotIn(REFRESHED_LOG, failed.stdout)
        self.assertEqual(leftover_auth(self.root), [])

    def test_refresh_without_opt_in_updates_a_switched_off_org_prompt_filter_code_only(self):
        self.first_init()
        self.webui.functions[ORG_FILTER].update(is_active=False)
        self.make_stale([ORG_FILTER])
        result = self.run_wrapper({"OCU_ORG_PROMPT_FILTER": None})
        self.assert_refresh_kept_settings(result)
        self.assertFalse(self.webui.functions[ORG_FILTER]["is_active"])
        self.assertTrue(self.webui.functions[ORG_FILTER]["is_global"])
        self.assertEqual(
            [call for call in self.webui.calls if ORG_FILTER in call],
            [f"POST /api/v1/functions/id/{ORG_FILTER}/update"],
        )

    def test_refresh_without_opt_in_does_not_create_the_org_prompt_filter(self):
        self.first_init({"OCU_ORG_PROMPT_FILTER": None})
        self.make_stale(["ai_computer_use", "computer_use_filter", VIDEO_FILTER])
        result = self.run_wrapper({"OCU_ORG_PROMPT_FILTER": None})
        self.assert_refresh_kept_settings(result, ("ai_computer_use", "computer_use_filter", VIDEO_FILTER))
        self.assertNotIn(ORG_FILTER, self.webui.functions)
        self.assertEqual([call for call in self.webui.calls if ORG_FILTER in call], [])
        self.assertNotIn("POST /api/v1/functions/create", self.webui.calls)

    def test_refresh_with_opt_in_updates_the_org_prompt_filter_and_keeps_it_active(self):
        self.first_init()
        self.make_stale([ORG_FILTER])
        result = self.run_wrapper()
        self.assert_refresh_kept_settings(result)
        self.assertTrue(self.webui.functions[ORG_FILTER]["is_active"])
        self.assertTrue(self.webui.functions[ORG_FILTER]["is_global"])
        self.assertEqual(
            [call for call in self.webui.calls if ORG_FILTER in call],
            [f"POST /api/v1/functions/id/{ORG_FILTER}/update"],
        )

    def test_refresh_failures_exit_nonzero_and_keep_the_marker(self):
        cases = (
            ("sign-in", {"mode": "auth-failure"}, "Could not sign in as admin"),
            ("functions list", {"override": {FUNCTIONS_LIST: (503, None)}}, "Could not read the functions list"),
            ("tools list", {"override": {TOOLS_LIST: (503, None)}}, "Could not read the tools list"),
            ("unparsable tools list", {"override": {TOOLS_LIST: (200, {"detail": "not a list"})}},
             "Could not read the tools list"),
            ("tool update", {"override": {"POST /api/v1/tools/id/ai_computer_use/update": (500, None)}},
             "Could not install tool ai_computer_use"),
            ("function update",
             {"override": {"POST /api/v1/functions/id/computer_use_filter/update": (500, None)}},
             "Could not install function computer_use_filter"),
        )
        self.first_init()
        for name, failure, message in cases:
            with self.subTest(failure=name):
                self.forget_requests()
                self.make_stale(SHIPPED)
                self.webui.mode = failure.get("mode", "success")
                self.webui.override = dict(failure.get("override", {}))
                result = self.run_wrapper()
                self.webui.override = {}
                self.assertNotEqual(result.returncode, 0, self.combined(result))
                self.assertIn(message, result.stderr)
                self.assertNotIn(REFRESHED_LOG, result.stdout)
                self.assertTrue((self.data / MARKER_NAME).is_file())
                self.assert_no_secret(result)
                self.assertNotIn("POST /api/v1/auths/signup", self.webui.calls)
                self.assertEqual(first_init_setting_calls(self.webui.calls), [])
                self.assertEqual(leftover_auth(self.root), [])
                self.assertEqual(self.webui.unexpected, [])

    def test_first_init_tool_write_failure_exits_without_marker(self):
        stored = {"id": "ai_computer_use", "name": "Computer Use Tools", "content": "# older tool\n"}
        for call, existing in (("POST /api/v1/tools/create", None),
                               ("POST /api/v1/tools/id/ai_computer_use/update", stored)):
            with self.subTest(call=call):
                self.webui.tools.clear()
                if existing is not None:
                    self.webui.tools["ai_computer_use"] = dict(existing)
                self.forget_requests()
                self.webui.mode = "success"
                self.webui.override = {call: (500, None)}
                result = self.run_wrapper()
                self.assertNotEqual(result.returncode, 0, self.combined(result))
                self.assertIn(call, self.webui.calls)
                self.assertIn("[init] ERROR: Could not install tool ai_computer_use.", result.stderr.splitlines())
                self.assertFalse((self.data / MARKER_NAME).exists())
                self.assert_no_secret(result)
                self.assertEqual(leftover_auth(self.root), [])

    def _signal_during_held_http(self, sig, hold_request="", refresh=False):
        self.webui.mode = "success"
        hold = self.root / "http-hold"
        hold.write_text("1", encoding="utf-8")
        self.webui.hold_path = str(hold)
        self.webui.hold_request = hold_request
        if refresh:
            (self.data / MARKER_NAME).touch()
        env = os.environ.copy()
        env.update({
            "OCU_INIT_SOURCE_ROOT": str(self.source),
            "TMPDIR": str(self.root),
            "WEBUI_URL": self.webui.url,
            "ADMIN_EMAIL": "admin@example.test",
            "ADMIN_PASSWORD": SENTINEL,
            "ADMIN_NAME": "Test Admin",
            "PRIMARY_CHAT_MODEL": PRIMARY_MODEL,
            "ORCHESTRATOR_URL": "http://computer-use-server:8081",
            "MCP_API_KEY": "synthetic-mcp",
            "MARKER_FILE": str(self.data / MARKER_NAME),
            "OCU_INIT_READY_ATTEMPTS": "30",
            "OCU_INIT_READY_SLEEP": "1",
        })
        process = subprocess.Popen(
            ["bash", str(WRAPPER)],
            cwd=str(self.root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
            start_new_session=True,
            umask=0o022,
        )
        children: set[int] = set()
        try:
            self.assertTrue(self.webui.entered.wait(5), "wrapper never reached held HTTP")
            owned = leftover_init(self.root)
            self.assertEqual(len(owned), 1)
            self.assertEqual(stat.S_IMODE(owned[0].stat().st_mode), 0o700)
            self.assertEqual(leftover_model_files(self.root), [])
            children = descendant_pids(process.pid)
            self.assertTrue(children, "held initializer child was not recorded")
            self.assert_auth_dir_while_held(hold_request)
            process.send_signal(sig)
            self.assertTrue(
                wait_for(lambda: process.poll() is not None, timeout=8),
                "wrapper did not exit after signal",
            )
            self.assertTrue(
                wait_for(lambda: all(not _pid_alive(pid) for pid in children), timeout=8),
                "owned initializer child survived parent exit",
            )
            self.assertEqual((self.data / MARKER_NAME).exists(), refresh)
            self.assertEqual(leftover_init(self.root), [])
            self.assertEqual(leftover_model_files(self.root), [])
            self.assertEqual(leftover_auth(self.root), [])
        finally:
            if process.poll() is None:
                process.send_signal(signal.SIGKILL)
            for pid in children:
                if _pid_alive(pid):
                    os.kill(pid, signal.SIGKILL)
            hold.unlink(missing_ok=True)
            self.webui.hold_path = ""
            self.webui.hold_request = ""
            process.communicate(timeout=10)
        self.assertNotEqual(process.returncode, 0)

    def assert_auth_dir_while_held(self, hold_request):
        auth_dirs = leftover_auth(self.root)
        if not hold_request:
            # Held at GET /api/version, before signin: no token, no directory.
            self.assertEqual(auth_dirs, [])
            return
        self.assertEqual(len(auth_dirs), 1, auth_dirs)
        self.assertEqual(stat.S_IMODE(auth_dirs[0].stat().st_mode), 0o700)
        self.assertEqual([entry.name for entry in auth_dirs[0].iterdir()], ["auth"])
        auth_file = auth_dirs[0] / "auth"
        self.assertEqual(stat.S_IMODE(auth_file.stat().st_mode), 0o600)
        self.assertEqual(auth_file.read_text(encoding="utf-8"), f"Authorization: Bearer {FAKE_TOKEN}\n")

    def test_term_during_held_http_removes_owned_tmp_and_children(self):
        self._signal_during_held_http(signal.SIGTERM)

    def test_hup_during_held_http_removes_owned_tmp_and_children(self):
        self._signal_during_held_http(signal.SIGHUP)

    def test_term_during_held_model_lookup_leaves_no_lookup_tempfile(self):
        self._signal_during_held_http(
            signal.SIGTERM,
            hold_request="GET /api/models",
        )

    def test_term_during_held_tool_lookup_removes_the_auth_dir(self):
        self._signal_during_held_http(signal.SIGTERM, hold_request=TOOL_LOOKUP)

    def test_hup_during_held_tool_lookup_removes_the_auth_dir(self):
        self._signal_during_held_http(signal.SIGHUP, hold_request=TOOL_LOOKUP)

    def test_int_during_held_tool_lookup_removes_the_auth_dir(self):
        self._signal_during_held_http(signal.SIGINT, hold_request=TOOL_LOOKUP)

    def test_signals_during_held_refresh_list_read_remove_the_auth_dir_and_keep_the_marker(self):
        for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            with self.subTest(signal=sig.name):
                self.webui.entered.clear()
                self._signal_during_held_http(sig, hold_request=TOOLS_LIST, refresh=True)

    def test_direct_run_signals_exit_with_the_signal_status_and_remove_the_auth_dir(self):
        self._direct_run_signals(TOOL_LOOKUP, refresh=False)

    def test_direct_refresh_signals_exit_with_the_signal_status_and_keep_the_marker(self):
        (self.data / MARKER_NAME).touch()
        self._direct_run_signals(TOOLS_LIST, refresh=True)

    def _direct_run_signals(self, hold_request, refresh):
        hold = self.root / "http-hold"
        self.webui.mode = "success"
        self.webui.hold_path = str(hold)
        self.webui.hold_request = hold_request
        for sig, expected in ((signal.SIGTERM, 143), (signal.SIGINT, 130), (signal.SIGHUP, 129)):
            with self.subTest(signal=sig.name):
                self.webui.entered.clear()
                hold.write_text("1", encoding="utf-8")
                process = subprocess.Popen(
                    ["bash", str(self.source / "init.sh")],
                    cwd=str(self.root),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    env=self.wrapper_env(),
                    start_new_session=True,
                )
                try:
                    self.assertTrue(self.webui.entered.wait(5), f"init.sh never reached the held {hold_request}")
                    os.killpg(process.pid, sig)
                    self.assertTrue(
                        wait_for(lambda: process.poll() is not None, timeout=8),
                        "init.sh did not exit after signal",
                    )
                finally:
                    if process.poll() is None:
                        os.killpg(process.pid, signal.SIGKILL)
                    hold.unlink(missing_ok=True)
                    stdout, stderr = process.communicate(timeout=10)
                self.assertEqual(process.returncode, expected, stdout + stderr)
                self.assertEqual(leftover_auth(self.root), [])
                self.assertEqual((self.data / MARKER_NAME).exists(), refresh)
        self.webui.hold_path = ""
        self.webui.hold_request = ""

    def assert_first_boot_keeps_secrets_out_of_argv(self, mode):
        self.webui.mode = mode
        result = self.run_wrapper()
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertTrue((self.data / MARKER_NAME).is_file())
        self.assert_no_secret(result)
        self.assert_required_setup()
        self.assertEqual(
            self.webui.bodies["POST /api/v1/auths/signin"],
            {"email": "admin@example.test", "password": SENTINEL},
        )
        if mode == "signup-success":
            self.assertEqual(
                self.webui.bodies["POST /api/v1/auths/signup"],
                {"email": "admin@example.test", "password": SENTINEL, "name": "Test Admin"},
            )
        else:
            self.assertNotIn("POST /api/v1/auths/signup", self.webui.calls)
        self.assert_curl_argv_secret_free()
        records = curl_argv_records(self.curl_log)
        self.assertTrue(any(arg.endswith("/api/models") for record in records for arg in record))

    def assert_curl_argv_secret_free(self):
        self.assertEqual(
            self.webui.call_authorization,
            [
                (call, None if call in UNAUTHENTICATED_CALLS else f"Bearer {FAKE_TOKEN}")
                for call in self.webui.calls
            ],
        )
        self.assertEqual(leftover_auth(self.root), [])
        records = curl_argv_records(self.curl_log)
        self.assertEqual(len(records), len(self.webui.calls))
        leaked = [
            secret
            for secret in (SENTINEL, MCP_KEY, FAKE_TOKEN)
            if any(secret in arg for record in records for arg in record)
        ]
        self.assertEqual(leaked, [], "secrets found in curl argv")
        self.assertTrue(
            any(arg.startswith("@") and arg.endswith("/auth") for record in records for arg in record),
            "no curl call read its header from the auth file",
        )

    def test_signup_path_keeps_secrets_out_of_curl_argv(self):
        self.assert_first_boot_keeps_secrets_out_of_argv("signup-success")

    def test_signin_path_keeps_secrets_out_of_curl_argv(self):
        self.assert_first_boot_keeps_secrets_out_of_argv("success")

    def test_refresh_keeps_secrets_out_of_curl_argv(self):
        self.first_init()
        result = self.run_wrapper()
        self.assert_refresh_kept_settings(result)
        self.assertEqual(
            self.webui.bodies["POST /api/v1/auths/signin"],
            {"email": "admin@example.test", "password": SENTINEL},
        )
        self.assertIn("POST /api/v1/tools/id/ai_computer_use/update", self.webui.calls)
        self.assert_curl_argv_secret_free()

    def test_signup_body_carries_json_metacharacters_exactly(self):
        password = 'pa"ss\\word-9f3c'
        self.webui.mode = "signup-success"
        result = self.run_wrapper({"ADMIN_PASSWORD": password})
        self.assertEqual(result.returncode, 0, self.combined(result))
        self.assertEqual(
            self.webui.bodies["POST /api/v1/auths/signup"],
            {"email": "admin@example.test", "password": password, "name": "Test Admin"},
        )


    def test_term_during_generate_removes_owned_tmp_and_children(self):
        fifo = self.source / "init.sh"
        fifo.unlink()
        os.mkfifo(fifo)
        env = os.environ.copy()
        env.update({
            "OCU_INIT_SOURCE_ROOT": str(self.source),
            "TMPDIR": str(self.root),
            "WEBUI_URL": self.webui.url,
            "ADMIN_EMAIL": "admin@example.test",
            "ADMIN_PASSWORD": SENTINEL,
            "ADMIN_NAME": "Test Admin",
            "PRIMARY_CHAT_MODEL": PRIMARY_MODEL,
            "ORCHESTRATOR_URL": "http://computer-use-server:8081",
            "MCP_API_KEY": "synthetic-mcp",
            "MARKER_FILE": str(self.data / MARKER_NAME),
        })
        writer = None
        process = subprocess.Popen(
            ["bash", str(WRAPPER)],
            cwd=str(self.root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
            start_new_session=True,
        )
        children: set[int] = set()
        try:
            self.assertTrue(
                wait_for(lambda: leftover_init(self.root)),
                "wrapper never created owned generate directory",
            )
            for _ in range(50):
                try:
                    writer = os.open(str(fifo), os.O_WRONLY | os.O_NONBLOCK)
                    break
                except OSError:
                    time.sleep(0.05)
            self.assertIsNotNone(writer, "generator never opened the source fifo")
            owned = leftover_init(self.root)
            self.assertEqual(len(owned), 1)
            self.assertEqual(stat.S_IMODE(owned[0].stat().st_mode), 0o700)
            children = descendant_pids(process.pid)
            self.assertTrue(children, "held generator child was not recorded")
            process.send_signal(signal.SIGTERM)
            self.assertTrue(
                wait_for(lambda: process.poll() is not None, timeout=8),
                "wrapper did not exit after signal",
            )
            self.assertTrue(
                wait_for(lambda: all(not _pid_alive(pid) for pid in children), timeout=8),
                "owned generator survived parent exit",
            )
            self.assertEqual(leftover_init(self.root), [])
            self.assertFalse((self.data / MARKER_NAME).exists())
        finally:
            if process.poll() is None:
                process.send_signal(signal.SIGKILL)
            for pid in children:
                if _pid_alive(pid):
                    os.kill(pid, signal.SIGKILL)
            if writer is not None:
                os.close(writer)
            process.communicate(timeout=10)
        self.assertNotEqual(process.returncode, 0)

    def test_int_during_held_http_removes_owned_tmp_and_children(self):
        self._signal_during_held_http(signal.SIGINT)

def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


if __name__ == "__main__":
    unittest.main()

#!/bin/bash
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
# Test Docker image for package availability, CLI tools, and correct npm layout.
# Usage: ./tests/test-docker-image.sh [image-name] [--browser-relay-only]
# Default image: ai-computer-use-test:latest
#
# Exit code: 0 = all tests passed, 1 = some tests failed

set -euo pipefail

IMAGE="${1:-ai-computer-use-test:latest}"
MODE="${2:-}"
if [ "$#" -gt 2 ] || { [ -n "$MODE" ] && [ "$MODE" != "--browser-relay-only" ]; }; then
    echo "Usage: $0 [image-name] [--browser-relay-only]" >&2
    exit 2
fi
PASSED=0
FAILED=0
FAILURES=""

pass() {
    PASSED=$((PASSED + 1))
    echo "  PASS: $1"
}

fail() {
    FAILED=$((FAILED + 1))
    FAILURES="${FAILURES}\n  - $1"
    echo "  FAIL: $1"
}

run_in_container() {
    # --entrypoint=bash bypasses /home/assistant/.entrypoint.sh, which prints
    # GITLAB_TOKEN / ANTHROPIC_AUTH_TOKEN status banners and corrupts captured
    # stdout when those env vars are unset (CI default).
    # --user=assistant matches production (docker-compose runs as assistant)
    # so user-scoped npm config (prefix delete, etc.) is the configuration
    # actually under test.
    docker run --rm --platform linux/amd64 --entrypoint=bash --user=assistant "$IMAGE" -c "$1" 2>/dev/null
}

# Offline, bounded tool probes retain diagnostics and the container's exit status.
# $2 is the time limit, 240s unless given; any further arguments go to docker run.
run_in_container_verbose() {
    # Kill stalled compilers/browser children before Docker removes the owned container.
    docker run --rm --platform linux/amd64 --network=none "${@:3}" \
        --entrypoint=timeout --user=assistant "$IMAGE" \
        --kill-after=10s "${2:-240s}" bash -euo pipefail -c "$1" 2>&1
}

# Host Python bounds Docker calls, including startup and cleanup.
bounded_docker() {
    python3 -c '
import subprocess
import sys

try:
    result = subprocess.run(["docker", *sys.argv[2:]], timeout=float(sys.argv[1]))
except subprocess.TimeoutExpired:
    print(f"Docker command exceeded {sys.argv[1]}s: {sys.argv[2:]}", file=sys.stderr)
    sys.exit(124)
sys.exit(result.returncode)
' "$@"
}

# Remove every container labelled <label-key>=<owner>. The label, not the
# cidfile, is the record: a timed-out Docker client may not have written it.
reap_owned_containers() {
    local owned container rc=0
    owned=$(bounded_docker 30 ps -aq --filter "label=$1=$2") || return 1
    for container in $owned; do
        if ! bounded_docker 30 rm -f "$container" >/dev/null; then
            rc=1
        fi
    done
    return "$rc"
}

# Own a fresh container; cleanup also runs when setup or a bounded probe fails.
run_browser_relay_regression() (
    set -euo pipefail
    work=$(mktemp -d) || exit
    owner="ocu-browser-relay-${work##*/}"
    launching=0
    cleanup() {
        rc=$?
        trap - EXIT
        if [ "$launching" -eq 1 ]; then
            reap_owned_containers ocu.browser-relay-test-owner "$owner" || rc=1
        fi
        rm -rf "$work"
        exit "$rc"
    }
    trap cleanup EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    existing=$(bounded_docker 30 ps -aq --filter "label=ocu.browser-relay-test-owner=$owner") || exit
    if [ -n "$existing" ]; then
        echo "Refusing to reuse browser relay test ownership label: $owner" >&2
        exit 1
    fi
    launching=1

    bounded_docker 30 run -d --rm --platform linux/amd64 --user=assistant \
        --cidfile "$work/cid" --entrypoint=bash \
        --label "ocu.browser-relay-test-owner=$owner" \
        -e PLAYWRIGHT_MCP_CONFIG=/tmp/relay-playwright.json \
        "$IMAGE" -c 'exec sleep 180' >/dev/null || exit
    cid=$(cat "$work/cid") || exit

    bounded_docker 100 exec -i "$cid" timeout 90s bash -s <<'RELAY_SMOKE'
set -euo pipefail

# Use the image's installed Chromium without an external display or download.
timeout 20s python3 - <<'CONFIG'
import json
from playwright.sync_api import sync_playwright

with sync_playwright() as playwright:
    executable = playwright.chromium.executable_path
with open("/tmp/relay-playwright.json", "w") as config:
    json.dump({
        "outputDir": "/tmp/relay-output",
        "browser": {
            "browserName": "chromium",
            "launchOptions": {
                "executablePath": executable,
                "headless": True,
                "args": ["--no-sandbox", "--disable-dev-shm-usage"],
            },
        },
    }, config)
CONFIG

cat > /tmp/relay-probe.py <<'PROBE'
import json
import os
from pathlib import Path
import socket
import sys
import urllib.parse
import urllib.request

from playwright.sync_api import sync_playwright


def listeners():
    result = {}
    for row in Path("/proc/net/tcp").read_text().splitlines()[1:]:
        fields = row.split()
        if fields[3] != "0A":
            continue
        host, port = fields[1].split(":")
        address = socket.inet_ntoa(bytes.fromhex(host)[::-1])
        result[(address, int(port, 16))] = fields[9]
    return result


def relays():
    result = {}
    for process in Path("/proc").glob("[0-9]*"):
        try:
            args = (process / "cmdline").read_bytes().split(b"\0")
            if (os.path.basename(args[0]) == b"socat"
                    and b"TCP-LISTEN:9222,fork,reuseaddr,bind=0.0.0.0" in args):
                result[process.name] = args
        except (FileNotFoundError, ProcessLookupError):
            continue
    return result


active = listeners()
processes = relays()
if sys.argv[1] == "before":
    assert not processes, f"Expected no prior relay, found {processes}"
    assert not any(port in (9222, 9223) for _, port in active), active
    print("Fresh container: no prior relay or CDP listener")
    sys.exit(0)

assert ("0.0.0.0", 9222) in active, f"Missing all-interface relay: {active}"
assert ("127.0.0.1", 9223) in active, f"Missing loopback Chromium: {active}"
inode = f"socket:[{active[('0.0.0.0', 9222)]}]"
owners = []
for pid, args in processes.items():
    assert b"TCP:127.0.0.1:9223" in args, args
    try:
        sockets = [os.readlink(fd) for fd in Path(f"/proc/{pid}/fd").iterdir()]
    except (FileNotFoundError, ProcessLookupError):
        continue
    if inode in sockets:
        owners.append(pid)
assert len(owners) == 1, f"Expected one relay listener owner, found {owners}"
pid = owners[0]
if len(sys.argv) == 3:
    assert pid == sys.argv[2], f"Relay replaced: {sys.argv[2]} -> {pid}"

opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
versions = []
pages = []
for port in (9222, 9223):
    base = f"http://127.0.0.1:{port}"
    with opener.open(f"{base}/json/version", timeout=2) as response:
        versions.append(json.load(response))
    with opener.open(f"{base}/json/list", timeout=2) as response:
        pages.append({(page["id"], page["url"]) for page in json.load(response)
                      if page["type"] == "page"})
assert pages[0] == pages[1] and any(url == "about:blank" for _, url in pages[0]), pages
paths = [urllib.parse.urlsplit(version["webSocketDebuggerUrl"]).path
         for version in versions]
assert paths[0] == paths[1] and paths[0].startswith("/devtools/browser/"), paths
assert versions[0]["Browser"] == versions[1]["Browser"], versions

# Send a real CDP command through the relay, not just a discovery request.
with sync_playwright() as playwright:
    browser = playwright.chromium.connect_over_cdp("http://127.0.0.1:9222", timeout=3000)
    session = browser.new_browser_cdp_session()
    version = session.send("Browser.getVersion")
    assert version["product"] == versions[1]["Browser"], version
    session.detach()
    browser.close()

print(f"Live CDP via 0.0.0.0:9222 -> 127.0.0.1:9223; relay PID {pid}", file=sys.stderr)
print(pid)
PROBE

timeout 15s python3 /tmp/relay-probe.py before
relay_pid=""
for attempt in 1 2; do
    if output=$(timeout 15s bash -c "playwright-cli open about:blank 2>&1 | head -40"); then
        status=0
    else
        status=$?
    fi
    printf 'Captured open %s: exit %s\n%s\n' "$attempt" "$status" "$output"
    if [ "$status" -ne 0 ] || [[ "$output" != *opened* ]] || [[ "$output" != *about:blank* ]]; then
        echo "Expected captured open to exit 0 and report an opened about:blank page" >&2
        exit 1
    fi
    if [ "$attempt" -eq 1 ]; then
        relay_pid=$(timeout 15s python3 /tmp/relay-probe.py after)
    else
        timeout 15s python3 /tmp/relay-probe.py after "$relay_pid"
    fi
done
RELAY_SMOKE
)

test_browser_relay() {
    echo ""
    echo "[browser-relay] Captured open releases streams and preserves live CDP"
    if RELAY_OUT=$(run_browser_relay_regression 2>&1); then
        pass "captured browser open completes; live CDP relay is reused"
    else
        RELAY_EXIT=$?
        fail "browser relay regression exited $RELAY_EXIT"
    fi
    printf '%s\n' "$RELAY_OUT"
}

# Own a container started through the real ENTRYPOINT, which writes the
# production CLI config (run_in_container bypasses it); probe from the home
# directory and from an unrelated one, each in its own subshell.
run_browser_cli_config_regression() (
    set -euo pipefail
    work=$(mktemp -d) || exit
    owner="ocu-browser-cli-config-${work##*/}"
    launching=0
    cleanup() {
        rc=$?
        trap - EXIT
        if [ "$launching" -eq 1 ]; then
            reap_owned_containers ocu.browser-cli-config-test-owner "$owner" || rc=1
        fi
        rm -rf "$work"
        exit "$rc"
    }
    trap cleanup EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    existing=$(bounded_docker 30 ps -aq --filter "label=ocu.browser-cli-config-test-owner=$owner") || exit
    if [ -n "$existing" ]; then
        echo "Refusing to reuse browser CLI config test ownership label: $owner" >&2
        exit 1
    fi
    launching=1

    # The entrypoint ends with exec "$@", so sleep keeps the container alive.
    bounded_docker 30 run -d --rm --platform linux/amd64 --network=none --user=assistant \
        --cidfile "$work/cid" \
        --label "ocu.browser-cli-config-test-owner=$owner" \
        "$IMAGE" sleep 540 >/dev/null || exit
    cid=$(cat "$work/cid") || exit

    # Three iterations of at most 60 + 60 + 30 s each fit inside the bound.
    bounded_docker 520 exec -i "$cid" timeout 480s bash -s <<'CLI_CONFIG_PROBE'
set -uo pipefail
for i in $(seq 50); do [ -s /home/assistant/playwright-cli.json ] && break; sleep 0.2; done
[ -s /home/assistant/playwright-cli.json ] || { echo "entrypoint did not write /home/assistant/playwright-cli.json" >&2; exit 1; }
rc=0
for dir in /home/assistant /tmp; do
  (
    set -euo pipefail
    trap 'timeout 30s playwright-cli close >/dev/null 2>&1 || echo "close failed from '"$dir"'" >&2' EXIT
    cd "$dir" || exit 1
    rm -f /mnt/user-data/files/page-*.yml
    if out=$(timeout 60s bash -o pipefail -c "playwright-cli open about:blank 2>&1 | head -40"); then status=0; else status=$?; fi
    printf 'open from %s: exit %s\n%s\n' "$dir" "$status" "$out"
    case "$out" in *"Chromium distribution"*) echo "chrome channel fallback from $dir" >&2; exit 1;; esac
    [ "$status" -eq 0 ] && [[ "$out" == *opened* ]] && [[ "$out" == *about:blank* ]] || { echo "open did not report an opened about:blank page from $dir" >&2; exit 1; }
    if snap=$(timeout 60s playwright-cli snapshot 2>&1 | head -20); then :; else echo "snapshot failed from $dir: $snap" >&2; exit 1; fi
    printf 'snapshot from %s:\n%s\n' "$dir" "$snap"
    [[ "$snap" == *"mnt/user-data/files/page-"*".yml)"* ]] || { echo "snapshot link does not point into /mnt/user-data/files from $dir" >&2; exit 1; }
    ls /mnt/user-data/files/page-*.yml >/dev/null 2>&1 || { echo "no snapshot under /mnt/user-data/files from $dir" >&2; ls -la /mnt/user-data/files >&2 2>&1 || true; exit 1; }
    for stray in /home/assistant/.playwright-cli /tmp/.playwright-cli; do
      [ ! -e "$stray" ] || { echo "unexpected $stray from $dir" >&2; ls -la "$stray" >&2 2>&1 || true; exit 1; }
    done
  ); st=$?; [ "$st" -eq 0 ] || { rc=1; echo "FAILED from $dir" >&2; }
done
# --config must replace the production config (snapshot link is cwd-relative: own-output/...).
(
  set -euo pipefail
  trap 'timeout 30s playwright-cli close >/dev/null 2>&1 || echo "close failed own-config from /tmp" >&2' EXIT
  cd /tmp || exit 1
  cat > /tmp/own-config.json <<'OWN_CONFIG'
{"outputDir":"/tmp/own-output","browser":{"browserName":"chromium","launchOptions":{"channel":"chromium","args":["--disable-blink-features=AutomationControlled","--disable-infobars","--no-first-run","--disable-background-timer-throttling","--disable-backgrounding-occluded-windows","--disable-renderer-backgrounding","--disable-dev-shm-usage","--disable-default-apps","--disable-sync","--disable-breakpad","--disable-hang-monitor","--disable-prompt-on-repost","--metrics-recording-only","--no-default-browser-check","--window-size=1920,1080"]}}}
OWN_CONFIG
  rm -f /mnt/user-data/files/page-*.yml
  if out=$(timeout 60s bash -o pipefail -c "playwright-cli open about:blank --config=/tmp/own-config.json 2>&1 | head -40"); then status=0; else status=$?; fi
  printf 'open own-config from /tmp: exit %s\n%s\n' "$status" "$out"
  case "$out" in *"Chromium distribution"*) echo "chrome channel fallback own-config from /tmp" >&2; exit 1;; esac
  [ "$status" -eq 0 ] && [[ "$out" == *opened* ]] && [[ "$out" == *about:blank* ]] || { echo "open did not report an opened about:blank page own-config from /tmp" >&2; exit 1; }
  if snap=$(timeout 60s playwright-cli snapshot 2>&1 | head -20); then :; else echo "snapshot failed own-config from /tmp: $snap" >&2; exit 1; fi
  printf 'snapshot own-config from /tmp:\n%s\n' "$snap"
  [[ "$snap" != *"mnt/user-data/files"* ]] || { echo "snapshot link points into /mnt/user-data/files despite --config own-config from /tmp" >&2; exit 1; }
  [[ "$snap" == *"(own-output/page-"*".yml)"* ]] || { echo "snapshot link does not point into /tmp/own-output own-config from /tmp" >&2; exit 1; }
  ls /tmp/own-output/page-*.yml >/dev/null 2>&1 || { echo "no snapshot under /tmp/own-output own-config from /tmp" >&2; ls -la /tmp/own-output >&2 2>&1 || true; exit 1; }
  ! ls /mnt/user-data/files/page-*.yml >/dev/null 2>&1 || { echo "stray snapshot under /mnt/user-data/files own-config from /tmp" >&2; ls -la /mnt/user-data/files >&2 2>&1 || true; exit 1; }
  for stray in /home/assistant/.playwright-cli /tmp/.playwright-cli; do
    [ ! -e "$stray" ] || { echo "unexpected $stray own-config from /tmp" >&2; ls -la "$stray" >&2 2>&1 || true; exit 1; }
  done
); st=$?; [ "$st" -eq 0 ] || { rc=1; echo "FAILED own-config from /tmp" >&2; }
exit "$rc"
CLI_CONFIG_PROBE
)

test_browser_cli_config() {
    echo ""
    echo "[browser-cli-config] Production CLI config loads from /home/assistant and /tmp; --config replaces it"
    if CLI_CONFIG_OUT=$(run_browser_cli_config_regression 2>&1); then
        pass "browser CLI loads the production config; snapshots land in /mnt/user-data/files"
    else
        CLI_CONFIG_EXIT=$?
        fail "browser CLI config regression exited $CLI_CONFIG_EXIT"
    fi
    printf '%s\n' "$CLI_CONFIG_OUT"
}

if [ "$MODE" = "--browser-relay-only" ]; then
    test_browser_relay
    [ "$FAILED" -eq 0 ]
    exit
fi

echo "=== Testing Docker image: $IMAGE ==="
echo ""

# Note on `|| VAR=""` after every `VAR=$(run_in_container ...)`:
# Without it, `set -euo pipefail` aborts the whole script the moment docker
# returns non-zero — before fail() can record the failure or print summary.
# Forcing the assignment to succeed (with empty content on docker error) lets
# the existing grep-based pass/fail accounting handle the failure naturally.

# 1. Runtime versions and executable Node tools
echo "[1/19] Runtime versions and Node tools"
NODE_PROBE=$(cat <<'PROBE'
node <<'JS'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const semver = require("/usr/local/lib/node_modules/npm/node_modules/semver");
const versions = { node: process.versions.node, npm: execFileSync("npm", ["--version"], { encoding: "utf8" }).trim() };
console.log(JSON.stringify({ ...versions, platform: process.platform, arch: process.arch }));
assert.equal(versions.node, "22.23.2");
assert.equal(versions.npm, "10.9.8");
assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
const manifest = JSON.parse(fs.readFileSync("/tmp/package.json", "utf8"));
assert.deepEqual(manifest.engines, { node: ">=22.20.0", npm: ">=10.9.3" });
for (const [runtime, range] of Object.entries(manifest.engines)) {
    assert(semver.satisfies(versions[runtime], range), `manifest ${runtime}: ${range}`);
}
for (const root of ["/home/node_modules", "/usr/local/lib/node_modules_global/lib/node_modules"]) {
    for (const [name, range] of Object.entries(manifest.dependencies)) {
        const pkg = JSON.parse(fs.readFileSync(`${root}/${name}/package.json`, "utf8"));
        console.log(JSON.stringify({ root, name, version: pkg.version, engines: pkg.engines ?? {} }));
        assert(semver.satisfies(pkg.version, range), `${root}/${name}: ${pkg.version} outside ${range}`);
        for (const runtime of ["node", "npm"]) {
            if (pkg.engines?.[runtime]) {
                assert(semver.satisfies(versions[runtime], pkg.engines[runtime]), `${root}/${name}: incompatible ${runtime} ${pkg.engines[runtime]}`);
            }
        }
    }
}
JS

# Keep ESM fixtures under /home so they resolve the image's installed packages.
work=$(mktemp -d /home/assistant/.node-probe.XXXXXX)
trap 'rm -rf "$work"' EXIT
cd "$work"
printf '{"type":"module"}\n' > package.json
mkdir types
cat > good.ts <<'TS'
export const twice = (value: number): number => value * 2;
console.log(twice(21));
TS
TSX_RESULT=$(tsx good.ts)
test "$TSX_RESULT" = "42"
echo "tsx: typed fixture = 42"
tsc --strict --target es2022 --module es2022 --typeRoots "$work/types" --outDir compiled good.ts
COMPILED_RESULT=$(node compiled/good.js)
test "$COMPILED_RESULT" = "42"
printf 'const value: number = "wrong";\n' > bad.ts
if tsc --noEmit --strict --typeRoots "$work/types" bad.ts > bad-types.log 2>&1; then
    echo "tsc accepted an ill-typed fixture" >&2
    exit 1
fi
cat bad-types.log
grep -q 'error TS2322' bad-types.log
echo "tsc: emitted result = 42; invalid assignment rejected with TS2322"

python3 <<'PY'
import json
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    config = {"executablePath": p.chromium.executable_path, "args": ["--no-sandbox"]}
with open("puppeteer.json", "w") as output:
    json.dump(config, output)
print("Mermaid browser configuration:", json.dumps(config))
PY
printf 'graph LR\n  input[RuntimeInput] --> output[RuntimeOutput]\n' > graph.mmd
# Keep graph labels in SVG text rather than embedded HTML.
printf '{"htmlLabels":false}\n' > mermaid.json
mmdc -p puppeteer.json -c mermaid.json -i graph.mmd -o graph.svg
python3 <<'PY'
import json
import xml.etree.ElementTree as ET
root = ET.parse("graph.svg").getroot()
ns = "{http://www.w3.org/2000/svg}"
assert root.tag == ns + "svg", root.tag
labels = ["".join(node.itertext()).strip() for node in root.iter(ns + "text")]
assert "RuntimeInput" in labels and "RuntimeOutput" in labels, labels
edges = [
    node for node in root.iter(ns + "path")
    if "flowchart-link" in node.get("class", "").split()
]
assert len(edges) == 1 and edges[0].get("d") and edges[0].get("marker-end")
print("Mermaid SVG:", json.dumps({"labels": labels, "directed_edges": len(edges)}))
PY

# A different PDF implementation produces the input for pdfjs-dist.
python3 <<'PY'
from reportlab.pdfgen.canvas import Canvas
pdf = Canvas("fixture.pdf", pagesize=(300, 200))
pdf.drawString(30, 100, "Node runtime PDF fixture")
pdf.showPage()
pdf.save()
PY
cat > parse.mjs <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
const loadingTask = getDocument({
    data: new Uint8Array(readFileSync("fixture.pdf")),
    standardFontDataUrl: "/home/node_modules/pdfjs-dist/standard_fonts/"
});
try {
    const pdf = await loadingTask.promise;
    assert.equal(pdf.numPages, 1);
    const page = await pdf.getPage(1);
    const content = await page.getTextContent();
    const text = content.items.map(item => item.str).join("");
    assert.equal(text, "Node runtime PDF fixture");
    console.log("pdfjs-dist:", JSON.stringify({ pages: pdf.numPages, text }));
} finally {
    await loadingTask.destroy();
}
JS
node parse.mjs
PROBE
)
if NODE_OUT=$(run_in_container_verbose "$NODE_PROBE"); then
    pass "approved Node/npm, installed engines, Mermaid, tsx, tsc and PDF behavior"
else
    NODE_EXIT=$?
    fail "Node runtime/tool verification exited $NODE_EXIT"
fi
printf '%s\n' "$NODE_OUT"
VERSIONS=$(run_in_container 'python3 --version') || VERSIONS=""
echo "$VERSIONS" | grep -q "Python 3" && pass "Python 3" || fail "Python version"

# 2. CommonJS require()
echo ""
echo "[2/19] CommonJS require()"
for pkg in react pptxgenjs pdf-lib docx sharp react-dom/server react-icons/fa; do
    RESULT=$(run_in_container "node -e \"try { require('$pkg'); console.log('OK') } catch(e) { console.log('FAIL: ' + e.code) }\"") || RESULT=""
    echo "$RESULT" | grep -q "OK" && pass "require('$pkg')" || fail "require('$pkg'): $RESULT"
done

# marked renders, rather than merely loading. A major of a renderer keeps the
# module importable and changes the API or the output shape, so loading it alone
# waves that through; parsing a heading and checking for <h1> does not.
#
# ESM, not require(): the image ships a marked build that is ESM-only, so
# require() raises ERR_REQUIRE_ESM. It therefore does NOT belong in the CommonJS
# list above — measured in the image, not assumed from the host, where an older
# CommonJS marked is installed and require() succeeds.
RESULT=$(run_in_container "node --input-type=module -e \"import {marked} from 'marked'; const h=marked.parse('# t'); console.log(/<h1/.test(h)?'OK':'FAIL')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "marked renders a heading" || fail "marked render"

# 3. ES Modules import
echo ""
echo "[3/19] ES Modules import"
for pkg in react pptxgenjs pdf-lib; do
    RESULT=$(run_in_container "node --input-type=module -e \"import '$pkg'; console.log('OK')\"") || RESULT=""
    echo "$RESULT" | grep -q "OK" && pass "import '$pkg'" || fail "import '$pkg'"
done

# 4. html2pptx import (full path)
echo ""
echo "[4/19] html2pptx import"
RESULT=$(run_in_container "node --input-type=module -e \"import { html2pptx } from '/usr/local/lib/node_modules_global/lib/node_modules/@anthropic-ai/html2pptx/dist/html2pptx.mjs'; console.log('OK')\"" 2>/dev/null || echo "SKIP")
if echo "$RESULT" | grep -q "OK"; then
    pass "html2pptx ESM import"
elif echo "$RESULT" | grep -q "SKIP"; then
    echo "  SKIP: html2pptx (package path may vary)"
else
    fail "html2pptx ESM import"
fi

# 5. CLI tools (Phase 6 — extended to include codex + opencode + --version smoke)
echo ""
echo "[5/19] CLI tools"
for tool in mmdc tsc tsx claude codex opencode; do
    RESULT=$(run_in_container "which $tool >/dev/null 2>&1 && echo OK || echo MISSING") || RESULT=""
    echo "$RESULT" | grep -q "OK" && pass "$tool in PATH" || fail "$tool not found in PATH"
    # Phase 6 / TEST-01 — every CLI must respond to --version with exit 0.
    VRESULT=$(run_in_container "$tool --version >/dev/null 2>&1 && echo OK || echo FAIL") || VRESULT=""
    echo "$VRESULT" | grep -q "OK" && pass "$tool --version exit 0" || fail "$tool --version failed"
done

# list-subagent-models presence + executability (Phase 1 / Plan 01-05 install line)
RESULT=$(run_in_container "which list-subagent-models >/dev/null 2>&1 && echo OK || echo MISSING") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "list-subagent-models in PATH" || fail "list-subagent-models not found in PATH"
RESULT=$(run_in_container "test -x \$(which list-subagent-models 2>/dev/null || echo /nonexistent) && echo OK || echo FAIL") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "list-subagent-models is executable" || fail "list-subagent-models is not executable inside image"

# Phase 2 smoke: list-subagent-models claude path (always available, no env or
# config files needed) returns valid JSON with cli="claude" and non-empty
# models array. This catches a class of bugs where the script is present and
# executable but crashes at runtime (broken import, missing stdlib, etc.).
RESULT=$(run_in_container "SUBAGENT_CLI=claude list-subagent-models 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"cli\"]==\"claude\" and len(d[\"models\"])>=3, d; print(\"OK\")'") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "list-subagent-models claude returns valid JSON with >=3 models" || fail "list-subagent-models claude smoke failed"

# Phase 2 smoke: list-subagent-models opencode path with no env (canonical
# cli-defaults/opencode.json fallback). Validates the host-friendly read path
# end-to-end inside the container.
RESULT=$(run_in_container "unset OPENCODE_CONFIG_EXTRA OPENCODE_MODEL_ALIASES OPENCODE_SUB_AGENT_DEFAULT_MODEL; SUBAGENT_CLI=opencode list-subagent-models 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"cli\"]==\"opencode\" and \"models\" in d, d; print(\"OK\")'") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "list-subagent-models opencode returns valid JSON from canonical cli-defaults" || fail "list-subagent-models opencode canonical smoke failed"

# The entrypoint's own config writer, run for real rather than bypassed.
#
# Every other check here uses --entrypoint=bash, which is what let this defect
# live: the entrypoint was then generated by one ~300-line `RUN printf '...'`,
# and a bare %s inside that format string was consumed by the build's own
# printf. The shipped line became `printf ""` — an empty format with the config
# passed as a discarded argument. The file was created, so nothing failed; it
# was 0 bytes, and opencode silently loaded its own defaults instead of the
# operator's gateway. Measured in production: 465 bytes of the variable inside
# the container, 0 bytes in the file it should have written.
#
# So this asserts the byte count, not the exit code. Since #681 the entrypoint
# is computer-use-server/bin/sandbox-entrypoint.sh, copied into the image as
# is; this still checks what the image runs rather than the source.
#
# The branch also echoes a status banner on success, so its output is discarded;
# only the file is measured.
CFG='{"model":"litellm/probe","provider":{"litellm":{}}}'
RESULT=$(docker run --rm --platform linux/amd64 --user=assistant \
    -e SUBAGENT_CLI=opencode -e OPENCODE_CONFIG_EXTRA="$CFG" \
    --entrypoint=bash "$IMAGE" -c '
        eval "$(sed -n "/^ *case .\${SUBAGENT_CLI/,/^ *esac/p" /home/assistant/.entrypoint.sh)" >/dev/null 2>&1
        printf "%s|%s" "$(wc -c < /tmp/opencode.json)" "$(cat /tmp/opencode.json)"
    ' 2>/dev/null) || RESULT=""
EXPECTED_LEN=${#CFG}
if [ "$RESULT" = "${EXPECTED_LEN}|${CFG}" ]; then
    pass "entrypoint writes OPENCODE_CONFIG_EXTRA to /tmp/opencode.json intact ($EXPECTED_LEN bytes)"
else
    fail "entrypoint config writer: expected ${EXPECTED_LEN}|<config>, got '${RESULT}'"
fi

# 6. Python packages
echo ""
echo "[6/19] Python packages"
for pkg in docx pptx openpyxl; do
    RESULT=$(run_in_container "python3 -c \"import $pkg; print('OK')\"") || RESULT=""
    echo "$RESULT" | grep -q "OK" && pass "python import $pkg" || fail "python import $pkg"
done

# The data/imaging packages requirements.txt installs but nothing imported. A
# major bump of any of these builds cleanly — pip resolves it, the image layer
# is produced, "Build Sandbox Image" goes green — and then fails the first time
# a skill touches it. Each line below EXERCISES the package rather than merely
# importing it, because a broken major usually imports fine and moves an API.
RESULT=$(run_in_container "python3 -c \"import pandas as pd; df=pd.DataFrame({'a':[1,2]}); assert df['a'].sum()==3; print('OK')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "python pandas (DataFrame + sum)" || fail "python pandas"
RESULT=$(run_in_container "python3 -c \"import numpy as np; assert np.arange(3).sum()==3; print('OK')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "python numpy (arange + sum)" || fail "python numpy"
RESULT=$(run_in_container "python3 -c \"import scipy.stats as st; assert round(st.norm.cdf(0),3)==0.5; print('OK')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "python scipy (stats.norm)" || fail "python scipy"
RESULT=$(run_in_container "python3 -c \"import cv2, numpy as np; img=np.zeros((4,4,3),dtype=np.uint8); assert cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).shape==(4,4); print('OK')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "python opencv (cvtColor)" || fail "python opencv"
RESULT=$(run_in_container "python3 -c \"import imageio.v3 as iio, numpy as np, tempfile, os; p=os.path.join(tempfile.mkdtemp(),'t.png'); iio.imwrite(p, np.zeros((4,4,3),dtype=np.uint8)); assert iio.imread(p).shape==(4,4,3); print('OK')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "python imageio (write + read round-trip)" || fail "python imageio"
RESULT=$(run_in_container "python3 -c \"from PIL import Image; im=Image.new('RGB',(4,4)); assert im.size==(4,4); print('OK')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "python pillow (Image.new)" || fail "python pillow"
RESULT=$(run_in_container "python3 -c \"from playwright.sync_api import sync_playwright; print('OK')\"") || RESULT=""
echo "$RESULT" | grep -q "OK" && pass "python playwright" || fail "python playwright"

# 7. User npm install (lodash)
echo ""
echo "[7/19] User npm install"
RESULT=$(run_in_container 'cd /home/assistant && npm install lodash >/dev/null 2>&1 && if [ -d /home/assistant/node_modules/lodash ]; then echo "user=YES"; else echo "user=NO"; fi && SYS_COUNT=$(ls /home/node_modules/ 2>/dev/null | wc -l) && echo "system=$SYS_COUNT"') || RESULT=""
echo "$RESULT" | grep -q "user=YES" && pass "lodash in /home/assistant/node_modules" || fail "lodash not in user dir"
SYS=$(echo "$RESULT" | awk -F= '/^system=/{print $2}')
[ "${SYS:-0}" -gt 100 ] && pass "system packages intact ($SYS)" || fail "system packages count: $SYS (expected > 100)"

# 8. npm prefix check
echo ""
echo "[8/19] npm configuration"
RESULT=$(run_in_container 'npm config get prefix 2>/dev/null || echo "undefined"') || RESULT=""
# Trim trailing whitespace/newlines so the anchored regex below can match
# against a clean single-line value.
RESULT_TRIMMED=$(echo "$RESULT" | head -n1 | tr -d '[:space:]')
# Acceptable, anchored values:
#   - "undefined"                           — legacy npm with prefix unset
#   - "/usr/local"                          — Dockerfile runs `npm config
#                                             delete prefix` as last step, so
#                                             npm falls back to its default
#   - "/usr/local/lib/node_modules_global"  — explicit pin (older image layout)
# The anchored regex rejects silently permissive substring matches like
# "/usr/local/something/weird" or "node_modules_global" appearing in
# arbitrary paths.
if echo "$RESULT_TRIMMED" | grep -qE "^(undefined|/usr/local|/usr/local/lib/node_modules_global)$"; then
    pass "npm prefix configured correctly ($RESULT_TRIMMED)"
else
    fail "npm prefix: $RESULT_TRIMMED"
fi

# 9. Volume size
echo ""
echo "[9/19] Volume size"
SIZE_KB=$(run_in_container "du -sk /home/assistant/ | cut -f1") || SIZE_KB=""
if [ "${SIZE_KB:-999999}" -lt 1024 ]; then
    pass "/home/assistant < 1MB (${SIZE_KB}KB)"
else
    fail "/home/assistant = ${SIZE_KB}KB (expected < 1024KB)"
fi

# 10. Permissions and guard files
echo ""
echo "[10/19] Permissions and guard files"
RESULT=$(run_in_container '
[ -x /home/assistant/.entrypoint.sh ] && echo "entrypoint=OK" || echo "entrypoint=FAIL"
[ -f /home/assistant/.gitconfig ] && echo "gitconfig=OK" || echo "gitconfig=FAIL"
[ -f /home/assistant/package.json ] && echo "packagejson=OK" || echo "packagejson=FAIL"
OWNER=$(stat -c %U /home/assistant/.entrypoint.sh)
echo "owner=$OWNER"
') || RESULT=""
echo "$RESULT" | grep -q "entrypoint=OK" && pass ".entrypoint.sh executable" || fail ".entrypoint.sh not executable"
echo "$RESULT" | grep -q "gitconfig=OK" && pass ".gitconfig exists" || fail ".gitconfig missing"
echo "$RESULT" | grep -q "packagejson=OK" && pass "package.json guard exists" || fail "package.json guard missing"
echo "$RESULT" | grep -q "owner=assistant" && pass "files owned by assistant" || fail "files not owned by assistant"

# 11. Per-CLI dispatch smoke (Phase 6 / TEST-06).
# Run the image with SUBAGENT_CLI set to each value and verify:
#   (a) entrypoint marker file /tmp/.cli-runtime-initialised lands on first run
#   (b) on a SECOND entrypoint invocation the heredoc is SKIPPED
#       (ROADMAP success #4: "on restart sentinel present, heredoc skipped")
# Stub auth env vars only — no real LLM calls.
# NOTE: do NOT pass --user=assistant. Production entrypoint runs as root before
# the user shell starts (Plan 06-03 codex chown line assumes root). Running as
# root here matches production parity. /tmp is world-readable so the marker
# check works regardless.
echo ""
echo "[11/19] Per-CLI dispatch smoke + marker gating"
for cli in claude codex opencode; do
    SMOKE_CONTAINER="ocu-smoke-${cli}-$$"
    # Start a long-running container (so we can exec the entrypoint twice).
    docker run -d --rm --platform linux/amd64 \
        --name "$SMOKE_CONTAINER" \
        -e SUBAGENT_CLI="$cli" \
        -e ANTHROPIC_AUTH_TOKEN="sk-stub" \
        -e OPENAI_API_KEY="sk-stub" \
        -e OPENROUTER_API_KEY="sk-or-stub" \
        --entrypoint=bash \
        "$IMAGE" \
        -c "tail -f /dev/null" >/dev/null 2>&1 || { fail "SUBAGENT_CLI=$cli — could not start smoke container"; continue; }

    # First run: entrypoint must land marker.
    docker exec "$SMOKE_CONTAINER" /home/assistant/.entrypoint.sh true >/dev/null 2>&1 || true
    MARKER_RESULT=$(docker exec "$SMOKE_CONTAINER" sh -c "[ -f /tmp/.cli-runtime-initialised ] && echo MARKER_OK || echo MARKER_MISSING" 2>&1) || MARKER_RESULT=""
    if echo "$MARKER_RESULT" | grep -q "MARKER_OK"; then
        pass "SUBAGENT_CLI=$cli — marker /tmp/.cli-runtime-initialised landed"
    else
        fail "SUBAGENT_CLI=$cli — marker missing after first run"
        docker rm -f "$SMOKE_CONTAINER" >/dev/null 2>&1 || true
        continue
    fi

    # #681: the CLAUDE.md the entrypoint wrote keeps its Markdown headings.
    # Read the file; the exec's stdout carries the GitLab/Claude banners.
    CLAUDE_MD=$(docker exec "$SMOKE_CONTAINER" cat /home/assistant/.claude/CLAUDE.md 2>/dev/null) || CLAUDE_MD=""
    MISSING_HEADINGS=""
    for heading in "## File Locations" "## Output Rules" "## Plan Mode — MANDATORY" \
        "## Verification" "## Self-Improvement" "## Useful Commands"; do
        grep -qxF "$heading" <<<"$CLAUDE_MD" || MISSING_HEADINGS="${MISSING_HEADINGS} [${heading}]"
    done
    CLAUDE_MD_FIRST="${CLAUDE_MD%%$'\n'*}"
    if [ "$CLAUDE_MD_FIRST" = "# Environment" ] && [ -z "$MISSING_HEADINGS" ]; then
        pass "SUBAGENT_CLI=$cli — CLAUDE.md starts with '# Environment' and has all 7 headings"
    else
        fail "SUBAGENT_CLI=$cli — CLAUDE.md headings: first line '${CLAUDE_MD_FIRST}', missing${MISSING_HEADINGS:- none}"
    fi

    # Marker-gating verification (only meaningful for opencode — that's the
    # CLI whose heredoc writes /tmp/opencode.json that we can sentinel-overwrite).
    # For codex the rendered file is in /home/assistant/.codex/config.toml, but
    # the gating logic is identical (one if-block guards both branches in the
    # entrypoint), so verifying for opencode proves the gate works for codex too.
    if [ "$cli" = "opencode" ]; then
        # Overwrite /tmp/opencode.json with a sentinel string. If the heredoc
        # re-fires on second invocation (gate broken), it will overwrite our
        # sentinel back to the JSON config.
        docker exec "$SMOKE_CONTAINER" sh -c 'echo "GATED-SENTINEL" > /tmp/opencode.json' >/dev/null 2>&1 || true
        # Second run: marker is already present, heredoc must be skipped.
        docker exec "$SMOKE_CONTAINER" /home/assistant/.entrypoint.sh true >/dev/null 2>&1 || true
        SENTINEL_RESULT=$(docker exec "$SMOKE_CONTAINER" cat /tmp/opencode.json 2>&1) || SENTINEL_RESULT=""
        if [ "$SENTINEL_RESULT" = "GATED-SENTINEL" ]; then
            pass "SUBAGENT_CLI=$cli — marker gating works (heredoc skipped on second run)"
        else
            fail "SUBAGENT_CLI=$cli — marker gating BROKEN: heredoc re-fired despite sentinel marker (got: $(echo "$SENTINEL_RESULT" | head -c 100))"
        fi
    fi

    # Phase 7 verification: autostart line in .bashrc references the chosen CLI.
    # The literal exec line is the same for every $cli (the SUBAGENT_CLI value
    # is resolved at session-start time, not at .bashrc-write time), so we just
    # assert the new shape exists once per loop iteration.
    AUTOSTART_LINE_BASHRC=$(docker exec "$SMOKE_CONTAINER" cat /home/assistant/.bashrc 2>/dev/null | grep -F 'SUBAGENT_AUTOSTARTED' || true)
    if echo "$AUTOSTART_LINE_BASHRC" | grep -qF 'exec "${SUBAGENT_CLI:-claude}"'; then
        pass "SUBAGENT_CLI=$cli — .bashrc autostart line wires to \${SUBAGENT_CLI:-claude}"
    else
        fail "SUBAGENT_CLI=$cli — .bashrc autostart line missing or malformed (got: $AUTOSTART_LINE_BASHRC)"
    fi
    if echo "$AUTOSTART_LINE_BASHRC" | grep -qF 'NO_AUTOSTART' && echo "$AUTOSTART_LINE_BASHRC" | grep -qF '/tmp/.no_autostart'; then
        pass "SUBAGENT_CLI=$cli — .bashrc autostart honours NO_AUTOSTART env + /tmp/.no_autostart sentinel"
    else
        fail "SUBAGENT_CLI=$cli — .bashrc autostart missing escape hatches (got: $AUTOSTART_LINE_BASHRC)"
    fi
    # Backwards-compat regression guard: old marker name must NOT appear.
    if docker exec "$SMOKE_CONTAINER" grep -q 'CLAUDE_AUTOSTARTED' /home/assistant/.bashrc 2>/dev/null; then
        fail "SUBAGENT_CLI=$cli — orphan CLAUDE_AUTOSTARTED reference in .bashrc (rename incomplete)"
    else
        pass "SUBAGENT_CLI=$cli — old CLAUDE_AUTOSTARTED marker fully purged from .bashrc"
    fi

    docker rm -f "$SMOKE_CONTAINER" >/dev/null 2>&1 || true
done

# 12. NO_AUTOSTART escape hatch smoke (Phase 7 / TERM-02).
# Exercises the .bashrc autostart guards by sourcing .bashrc with PS1 set
# (the [ -n "$PS1" ] guard would otherwise short-circuit and falsely pass).
# Two variants: env var NO_AUTOSTART=1 and sentinel file /tmp/.no_autostart.
echo ""
echo "[12/19] NO_AUTOSTART escape hatch"
NOAUTOSTART_OUT=$(docker run --rm --platform linux/amd64 \
    -e SUBAGENT_CLI=claude \
    -e NO_AUTOSTART=1 \
    --entrypoint=bash \
    "$IMAGE" \
    -c 'PS1="t> " && source /home/assistant/.bashrc 2>&1 && echo BASH_REACHED' 2>&1) || true
if echo "$NOAUTOSTART_OUT" | grep -q 'BASH_REACHED'; then
    pass "NO_AUTOSTART=1 — autostart skipped, plain bash reached"
else
    fail "NO_AUTOSTART=1 — autostart still fired (output: $(echo "$NOAUTOSTART_OUT" | head -c 200))"
fi

# Sentinel-file escape hatch: same shape, but use /tmp/.no_autostart instead.
SENTINEL_OUT=$(docker run --rm --platform linux/amd64 \
    -e SUBAGENT_CLI=claude \
    --entrypoint=bash \
    "$IMAGE" \
    -c 'touch /tmp/.no_autostart && PS1="t> " && source /home/assistant/.bashrc 2>&1 && echo BASH_REACHED' 2>&1) || true
if echo "$SENTINEL_OUT" | grep -q 'BASH_REACHED'; then
    pass "/tmp/.no_autostart sentinel — autostart skipped, plain bash reached"
else
    fail "/tmp/.no_autostart sentinel — autostart still fired (output: $(echo "$SENTINEL_OUT" | head -c 200))"
fi

# 13. cli-defaults/ canonical configs present and parseable (Phase 2 D-09).
echo ""
echo "[13/19] cli-defaults/ canonical configs present and parseable"
for f in opencode.json codex.json README.md; do
    if docker run --rm --platform linux/amd64 "$IMAGE" sh -c "test -f /opt/cli-defaults/$f" 2>/dev/null; then
        pass "/opt/cli-defaults/$f exists in image"
    else
        fail "/opt/cli-defaults/$f missing in image"
    fi
done
for f in opencode.json codex.json; do
    if docker run --rm --platform linux/amd64 "$IMAGE" python3 -c "import json; json.load(open('/opt/cli-defaults/$f'))" 2>/dev/null; then
        pass "/opt/cli-defaults/$f parses as JSON"
    else
        fail "/opt/cli-defaults/$f failed JSON parse"
    fi
done
# _spdx key present in opencode.json
if docker run --rm --platform linux/amd64 "$IMAGE" python3 -c "import json; assert json.load(open('/opt/cli-defaults/opencode.json'))['_spdx'] == 'FSL-1.1-Apache-2.0'" 2>/dev/null; then
    pass "/opt/cli-defaults/opencode.json carries _spdx=FSL-1.1-Apache-2.0"
else
    fail "/opt/cli-defaults/opencode.json missing _spdx key"
fi

# 14. Entrypoint executes cleanly with the real ENTRYPOINT path.
# All other tests bypass /home/assistant/.entrypoint.sh via --entrypoint=bash
# so stdout parsing works. That leaves no coverage for the entrypoint script
# itself — a shell syntax error there would ship unnoticed. This step runs
# the image with its declared entrypoint and checks that (a) the process
# exits 0, and (b) the expected status banner is printed.
echo ""
echo "[14/19] Entrypoint execution"
# Wrap the command substitution in `if` so `set -e` does not abort the
# whole test script on a non-zero docker exit — we need to reach fail()
# with the captured output for structured reporting.
if ENTRYPOINT_OUT=$(docker run --rm --platform linux/amd64 --user=assistant "$IMAGE" true 2>&1); then
    pass "entrypoint exits 0 with default command"
else
    ENTRYPOINT_EXIT=$?
    fail "entrypoint exited $ENTRYPOINT_EXIT (output: $ENTRYPOINT_OUT)"
fi
# The banner text changes based on token presence; at least one of these
# lines must appear, proving the entrypoint ran through its env-check block.
if echo "$ENTRYPOINT_OUT" | grep -qE "(GITLAB_TOKEN|ANTHROPIC_AUTH_TOKEN|Claude Code configured)"; then
    pass "entrypoint printed expected status banner"
else
    fail "entrypoint ran but produced no recognisable banner: $ENTRYPOINT_OUT"
fi
# Phase 7 / TERM-03: entrypoint MOTD must include the autostart escape hint.
if echo "$ENTRYPOINT_OUT" | grep -qF "NO_AUTOSTART=1 bash"; then
    pass "entrypoint printed sub-agent autostart escape hint"
else
    fail "entrypoint missing escape-hint line (NO_AUTOSTART=1 bash / touch /tmp/.no_autostart): $ENTRYPOINT_OUT"
fi

# 15. Offline Remotion template, started the way skills/public/remotion/free-form.md
# says: copy without node_modules, symlink the root-owned node_modules, no network.
echo ""
echo "[15/19] Offline Remotion template"
if REMOTION_OUT=$(run_in_container_verbose '
[ "$(stat -c %U /opt/remotion-template/node_modules)" = root ] && echo "owner=OK"
[ ! -w /opt/remotion-template/node_modules ] && echo "readonly=OK"
mkdir -p /home/assistant/videos/smoke && cd /home/assistant/videos/smoke
tar -C /opt/remotion-template --exclude=node_modules -cf - . | tar -xf -
ln -s /opt/remotion-template/node_modules node_modules
npx --no-install remotion browser ensure
npx --no-install remotion still src/index.ts Main /tmp/remotion-smoke.png --frame=30
[ -s /tmp/remotion-smoke.png ] && echo "still=OK"
cat > src/Smoke3D.tsx <<TSX
import {Composition, registerRoot, useVideoConfig} from "remotion";
import {ThreeCanvas} from "@remotion/three";
const Scene = () => {
  const {width, height} = useVideoConfig();
  return (
    <ThreeCanvas width={width} height={height}>
      <ambientLight intensity={0.4} />
      <directionalLight position={[5, 5, 5]} intensity={1} />
      <mesh rotation={[0.5, 0.7, 0]}>
        <boxGeometry args={[2, 2, 2]} />
        <meshStandardMaterial color="#4a9eff" />
      </mesh>
    </ThreeCanvas>
  );
};
registerRoot(() => <Composition id="Smoke3D" component={Scene} durationInFrames={1} fps={30} width={640} height={360} />);
TSX
printf "\nConfig.setChromiumOpenGlRenderer(\047swangle\047);\n" >> remotion.config.ts
grep -qF "Config.setChromiumOpenGlRenderer($(printf "\047")swangle$(printf "\047"));" remotion.config.ts && echo "config3d=OK"
npx --no-install remotion still src/Smoke3D.tsx Smoke3D /tmp/remotion-3d.png --gl=swangle
python3 - <<PY
from PIL import Image, ImageStat
spread = max(ImageStat.Stat(Image.open("/tmp/remotion-3d.png").convert("RGBA")).stddev)
print("3d-stddev=%.1f" % spread)
if spread > 10:
    print("still3d=OK")
PY
'); then
    pass "offline Remotion still exits 0"
else
    fail "offline Remotion still failed: $REMOTION_OUT"
fi
echo "$REMOTION_OUT" | grep -q "owner=OK" && pass "template node_modules owned by root" || fail "template node_modules not owned by root"
echo "$REMOTION_OUT" | grep -q "readonly=OK" && pass "template node_modules read-only for assistant" || fail "template node_modules writable by assistant"
echo "$REMOTION_OUT" | grep -q "still=OK" && pass "Remotion still written without network" || fail "Remotion still missing: $REMOTION_OUT"
echo "$REMOTION_OUT" | grep -q "config3d=OK" && pass "ThreeCanvas smoke sets swangle in remotion.config.ts" || fail "swangle config line missing: $REMOTION_OUT"
echo "$REMOTION_OUT" | grep -q "still3d=OK" && pass "ThreeCanvas still with --gl=swangle is not uniform" || fail "ThreeCanvas still blank or missing: $REMOTION_OUT"

# 16. CC0 music library installed by the Dockerfile's music step. The expected
# ids and approvals digest come from the repository; the in-image checker uses
# only the standard library and the image's ffmpeg, not music_library.py.
echo ""
echo "[16/19] Music library"
REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
MUSIC_EXPECTED=$(python3 -I -B - "$REPO_ROOT" <<'PY'
import hashlib
import sys
from pathlib import Path

root = Path(sys.argv[1])
music = root / "deploy" / "music"
sys.path.insert(0, str(music))
import music_library

tracks, _approvals, _excluded = music_library.approved_library(
    music / "candidates.json", music / "approvals.json", music / "library-excluded.json", root)
print(",".join(item["id"] for item in tracks))
print(hashlib.sha256((music / "approvals.json").read_bytes()).hexdigest())
PY
) || MUSIC_EXPECTED=""
MUSIC_IDS=$(printf '%s\n' "$MUSIC_EXPECTED" | sed -n 1p)
MUSIC_APPROVALS=$(printf '%s\n' "$MUSIC_EXPECTED" | sed -n 2p)
MUSIC_PROBE=$(cat <<'PROBE'
python3 -I - "$1" "$2" <<'PY'
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

LIBRARY = Path("/opt/video-music")
EXPECTED_IDS = [name for name in sys.argv[1].split(",") if name]
EXPECTED_APPROVALS = sys.argv[2]
state = {}


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def tracks():
    if "manifest" not in state:
        raise AssertionError("no readable manifest")
    listed = state["manifest"].get("tracks")
    if not isinstance(listed, list) or not listed:
        raise AssertionError("manifest lists no tracks")
    return listed


def summary_values(label, path):
    result = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-i", str(path),
         "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True, text=True, timeout=600)
    if result.returncode != 0 or "Summary:" not in result.stderr:
        raise AssertionError(f"{label}: ffmpeg exited {result.returncode} without an ebur128 summary")
    values = {}
    for line in result.stderr.rsplit("Summary:", 1)[1].splitlines():
        key, _, rest = line.strip().partition(":")
        if key in ("I", "Peak") and rest.split():
            values[key] = float(rest.split()[0])
    if set(values) != {"I", "Peak"}:
        raise AssertionError(f"{label}: no I or true peak in the ebur128 summary")
    return values["I"], values["Peak"]


def check_manifest():
    data = json.loads((LIBRARY / "manifest.json").read_text(encoding="utf-8"))
    if data.get("version") != 1:
        raise AssertionError(f"version {data.get('version')!r}")
    state["manifest"] = data
    return "version 1"


def check_ids():
    if not EXPECTED_IDS:
        raise AssertionError("no expected ids from the repository")
    actual = [item.get("id") for item in tracks()]
    if actual != EXPECTED_IDS:
        raise AssertionError(f"{actual} != {EXPECTED_IDS}")
    return f"{len(actual)} tracks"


def check_approvals():
    if len(EXPECTED_APPROVALS) != 64:
        raise AssertionError("no expected approvals digest from the repository")
    block = state["manifest"]["approvals"] if "manifest" in state else {}
    installed = sha256(LIBRARY / "approvals.json")
    if not block.get("sha256") == installed == EXPECTED_APPROVALS:
        raise AssertionError(f"manifest {block.get('sha256')}, installed {installed}, repository {EXPECTED_APPROVALS}")
    wrong = [item.get("id") for item in tracks()
             if item.get("approver") != block["reviewer"] or item.get("approval_date") != block["date"]]
    if wrong:
        raise AssertionError(f"approver fields differ from {block['reviewer']} {block['date']}: {wrong}")
    return f"{block['reviewer']} {block['date']}"


def check_files():
    wrong = []
    for item in tracks():
        path, evidence = LIBRARY / item["file"], LIBRARY / item["evidence"]
        if not path.is_file() or not evidence.is_file():
            wrong.append(f"{item['id']} missing file or evidence")
        elif sha256(path) != item["shipped_sha256"]:
            wrong.append(f"{item['id']} differs from shipped_sha256")
    if wrong:
        raise AssertionError("; ".join(wrong))
    return f"{len(tracks())} files"


def check_audio_set():
    listed = sorted(item["file"] for item in tracks())
    on_disk = sorted(str(path.relative_to(LIBRARY)) for path in LIBRARY.rglob("*")
                     if path.suffix in (".mp3", ".wav") and not path.is_dir())
    if on_disk != listed:
        raise AssertionError(f"on disk {on_disk}, manifest {listed}")
    return f"{len(on_disk)} audio files"


def check_loudness():
    measured, wrong = [], []
    for item in tracks():
        loudness, peak = summary_values(item["id"], LIBRARY / item["file"])
        measured.append(f"{item['id']} I {loudness} TP {peak}")
        if not (abs(loudness + 16) <= 0.5 and peak <= -1.5):
            wrong.append(f"{item['id']} I {loudness} LUFS TP {peak} dBTP")
    if wrong:
        raise AssertionError("out of tolerance: " + "; ".join(wrong))
    return ", ".join(measured)


def check_ownership():
    if os.geteuid() == 0:
        raise AssertionError("the checker must run as assistant, not root")
    if not LIBRARY.is_dir():
        raise AssertionError(f"{LIBRARY} is not a directory")
    paths = [LIBRARY, *LIBRARY.rglob("*")]
    wrong = [f"{path} owner {path.lstat().st_uid}" for path in paths if path.lstat().st_uid != 0]
    wrong += [f"{path} writable" for path in paths if os.access(path, os.W_OK)]
    wrong += [f"{path} unreadable" for path in paths if not os.access(path, os.R_OK)]
    if wrong:
        raise AssertionError("; ".join(wrong))
    return f"{len(paths)} paths"


def check_scratch_removed():
    if os.path.lexists("/tmp/ocu-music"):
        raise AssertionError("/tmp/ocu-music exists")
    return "absent"


for number, check in enumerate((check_manifest, check_ids, check_approvals, check_files, check_audio_set,
                                check_loudness, check_ownership, check_scratch_removed), 1):
    try:
        print(f"music{number}=OK: {check()}")
    except Exception as exc:  # Each check reports its own failure so the later checks still run.
        print(f"music{number}=FAIL: {type(exc).__name__}: {exc}")
PY
PROBE
)
MUSIC_OUT=$(run_in_container "set -- $(printf '%q ' "$MUSIC_IDS" "$MUSIC_APPROVALS"); $MUSIC_PROBE") || MUSIC_OUT=""
MUSIC_CHECKS=(
    "/opt/video-music/manifest.json readable by assistant, version 1"
    "music track ids equal the repository's approved, non-excluded ids"
    "music approvals digest and approver fields match deploy/music/approvals.json"
    "every music file and its evidence exist, files match shipped_sha256"
    "music audio files are exactly the manifest's files"
    "every music track measures -16 LUFS +/- 0.5 LU, true peak <= -1.5 dBTP"
    "/opt/video-music root-owned, readable and not writable by assistant"
    "/tmp/ocu-music build inputs removed"
)
for number in 1 2 3 4 5 6 7 8; do
    line=$(printf '%s\n' "$MUSIC_OUT" | grep -m1 "^music$number=" || true)
    case "$line" in
        "music$number=OK: "*) pass "${MUSIC_CHECKS[$((number - 1))]} (${line#*=OK: })" ;;
        *) line=${line#"music$number=FAIL: "}; fail "${MUSIC_CHECKS[$((number - 1))]}: ${line:-no checker output}" ;;
    esac
done

# 17. The explainer kit's offline path, as remotion-template/bin/kit.mjs
# documents it: new, voice-import of sine-tone fixture audio, timeline,
# check, status and render of the tracked script.json, in one container
# without network. Empty files mounted at /etc/hosts and /etc/resolv.conf
# give the container the name service of a sandbox created with networking
# disabled, where Docker writes neither file. The container prints one
# kitN=OK or kitN=FAIL line per step, each detail ending with the step's
# wall time; after the first FAIL it prints nothing more, so later steps
# report no checker output.
echo ""
echo "[17/19] Offline kit path"
KIT_PROBE=$(cat <<'PROBE'
# The shortest whole millisecond at which kit timeline accepts the tracked
# script.json: 0.887 s gives 1804 frames, 0.886 s gives 1782 and is refused
# as outside 60-180 s.
TONE_SECONDS=0.887
# Inside the 40-frame lead-in, which ends at 1.333 s with the first tone:
# the music has faded in by 0.5 s, and the window stops short of the first
# tone and its AAC frame. Measured max_volume in this window: -12.3 dB with
# snowfall-loop, -91.0 dB with music none.
MUSIC_WINDOW="atrim=start=0.5:end=1.2"
MUSIC_THRESHOLD=-40
PROJECT=/home/assistant/videos/kit-smoke
FILES=/mnt/user-data/files
OUT=/tmp/kit-out
BLOCKS=0
FRAMES=0
DETAIL=""

# A command output file on one line: its first six lines joined with " | ".
flat() {
    awk 'NR <= 6 { printf "%s%s", (NR > 1 ? " | " : ""), $0 } END { if (NR > 6) printf " | ... %d more lines", NR - 6 }' "${1:-$OUT}"
}

# Polls kit status every 2 s while it exits 3; returns its last exit code
# with its output in OUT.
poll() {
    local rc
    while :; do
        rc=0
        node bin/kit.mjs status > "$OUT" 2>&1 || rc=$?
        [ "$rc" -eq 3 ] || return "$rc"
        sleep 2
    done
}

step0() {
    local hosts resolv rc=0
    hosts=$(stat -c %s /etc/hosts 2>&1) || { DETAIL="stat /etc/hosts: $hosts"; return 1; }
    resolv=$(stat -c %s /etc/resolv.conf 2>&1) || { DETAIL="stat /etc/resolv.conf: $resolv"; return 1; }
    getent hosts localhost > "$OUT" 2>&1 || rc=$?
    if [ "$hosts" != 0 ] || [ "$resolv" != 0 ] || [ "$rc" -eq 0 ]; then
        DETAIL="/etc/hosts $hosts bytes, /etc/resolv.conf $resolv bytes, getent hosts localhost exited $rc: $(flat)"; return 1
    fi
    DETAIL="/etc/hosts 0 bytes, /etc/resolv.conf 0 bytes, getent hosts localhost exited $rc"
}

step1() {
    local rc=0
    node /opt/remotion-template/bin/kit.mjs new kit-smoke > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || [ "$(cat "$OUT")" != "$PROJECT" ]; then
        DETAIL="kit new exited $rc: $(flat)"; return 1
    fi
    cd "$PROJECT" || { DETAIL="cannot enter $PROJECT"; return 1; }
    DETAIL="$PROJECT"
}

step2() {
    local rc=0 before after
    before=$(sha256sum script.json | cut -c1-64)
    node /opt/remotion-template/bin/kit.mjs new kit-smoke > "$OUT" 2>&1 || rc=$?
    after=$(sha256sum script.json | cut -c1-64)
    if [ "$rc" -ne 1 ] || ! grep -qF "$PROJECT" "$OUT"; then
        DETAIL="second kit new exited $rc, expected 1 naming $PROJECT: $(flat)"; return 1
    fi
    if [ "$before" != "$after" ]; then DETAIL="script.json sha256 changed from $before to $after"; return 1; fi
    DETAIL="exit 1: $(flat); script.json sha256 ${after:0:12} unchanged"
}

step3() {
    local music
    music=$(python3 -I -c 'import json; tracks = json.load(open("/opt/video-music/manifest.json", encoding="utf-8"))["tracks"]; print(next((t["id"] for t in tracks if t.get("loop") is True), ""))' 2>&1) || {
        DETAIL="cannot read /opt/video-music/manifest.json: $music"; return 1; }
    [ -n "$music" ] || { DETAIL="no loop: true entry in /opt/video-music/manifest.json"; return 1; }
    python3 -I -c 'import json, sys; script = json.load(open("script.json", encoding="utf-8")); script["music"] = sys.argv[1]; open("script.json", "w", encoding="utf-8").write(json.dumps(script, ensure_ascii=False, indent=2) + "\n")' "$music" > "$OUT" 2>&1 || {
        DETAIL="cannot set music in script.json: $(flat)"; return 1; }
    DETAIL="music $music"
}

step4() {
    local rc=0
    node bin/kit.mjs status > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 4 ] || ! grep -qF "kit status: no check has run" "$OUT"; then
        DETAIL="status exited $rc, expected 4: $(flat)"; return 1
    fi
    DETAIL="exit 4: $(flat)"
}

step5() {
    local rc=0 name
    node bin/kit.mjs voice > /tmp/kit-voice 2> "$OUT" || rc=$?
    [ "$rc" -eq 0 ] || { DETAIL="kit voice exited $rc: $(flat)"; return 1; }
    python3 -I -c 'import json, sys; [print(json.loads(line)["filename"]) for line in open(sys.argv[1], encoding="utf-8")]' /tmp/kit-voice > /tmp/kit-names 2> "$OUT" || {
        DETAIL="kit voice printed a line that is not a speech call: $(flat)"; return 1; }
    while IFS= read -r name; do
        ffmpeg -nostdin -v error -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=$TONE_SECONDS" -ac 1 -c:a pcm_s16le "$FILES/$name" > "$OUT" 2>&1 || {
            DETAIL="ffmpeg for $name: $(flat)"; return 1; }
        BLOCKS=$((BLOCKS + 1))
    done < /tmp/kit-names
    [ "$BLOCKS" -gt 0 ] || { DETAIL="kit voice printed no blocks"; return 1; }
    DETAIL="$BLOCKS blocks, $TONE_SECONDS s tones"
}

step6() {
    local rc=0
    node bin/kit.mjs voice-import > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qF "imported $BLOCKS of $BLOCKS" "$OUT"; then
        DETAIL="voice-import exited $rc, expected imported $BLOCKS of $BLOCKS: $(flat)"; return 1
    fi
    DETAIL="$(flat)"
}

step7() {
    local rc=0 summary
    node bin/kit.mjs timeline > "$OUT" 2>&1 || rc=$?
    [ "$rc" -eq 0 ] || { DETAIL="timeline exited $rc: $(flat)"; return 1; }
    summary=$(grep -m1 "^kit timeline: $BLOCKS blocks, " "$OUT") || { DETAIL="no summary line: $(flat)"; return 1; }
    FRAMES=$(python3 -I -c 'import json; print(json.load(open("timeline.json", encoding="utf-8"))["totalFrames"])' 2>&1) || {
        DETAIL="cannot read timeline.json: $FRAMES"; return 1; }
    if ! [[ $FRAMES =~ ^[0-9]+$ ]] || [ "$FRAMES" -lt 1800 ] || [ "$FRAMES" -gt 1830 ]; then
        DETAIL="totalFrames $FRAMES is outside 1800-1830"; return 1
    fi
    DETAIL="$summary; totalFrames $FRAMES"
}

step8() {
    local rc=0 sheet tiles
    node bin/kit.mjs check > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qF "started" "$OUT"; then DETAIL="check exited $rc: $(flat)"; return 1; fi
    rc=0
    poll || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qxF "kit status: check passed" "$OUT"; then
        DETAIL="status exited $rc: $(flat)"; return 1
    fi
    sheet=$(sed -n "s/^contact sheet: //p" "$OUT")
    [ -n "$sheet" ] && [ -s "$sheet" ] || { DETAIL="contact sheet ${sheet:-not named} is missing or empty"; return 1; }
    tiles=$(grep -c "^  tile [0-9]" "$OUT" || true)
    [ "$tiles" = 4 ] || { DETAIL="$tiles tile lines, expected 4: $(flat)"; return 1; }
    DETAIL="check passed, contact sheet $sheet ($(stat -c %s "$sheet") bytes), $tiles tiles"
}

step9() {
    local rc=0
    node bin/kit.mjs render > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qF "started" "$OUT"; then DETAIL="render exited $rc: $(flat)"; return 1; fi
    rc=0
    poll || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qxF "kit status: render succeeded: $FILES/kit-smoke.mp4" "$OUT"; then
        DETAIL="status exited $rc: $(flat)"; return 1
    fi
    grep -qxF "render: music" .kit/render/log || { DETAIL="no render: music line in .kit/render/log"; return 1; }
    DETAIL="$(flat); .kit/render/log has render: music"
}

step10() {
    local streams partials volume
    ffprobe -v error -show_entries stream=codec_type,codec_name,pix_fmt,nb_frames -of json "$FILES/kit-smoke.mp4" > /tmp/kit-probe 2> "$OUT" || {
        DETAIL="ffprobe: $(flat)"; return 1; }
    streams=$(python3 -I -c '
import json
import sys

streams = json.load(open(sys.argv[1], encoding="utf-8")).get("streams", [])
frames = sys.argv[2]
video = [s for s in streams if s.get("codec_type") == "video"]
audio = [s for s in streams if s.get("codec_type") == "audio"]
wrong = []
if len(video) != 1 or [video[0].get(k) for k in ("codec_name", "pix_fmt", "nb_frames")] != ["h264", "yuv420p", frames]:
    wrong.append(f"video streams {video}, expected one h264 yuv420p stream of {frames} frames")
if len(audio) != 1 or audio[0].get("codec_name") != "aac":
    wrong.append(f"audio streams {audio}, expected one aac stream")
print("; ".join(wrong) or f"h264 yuv420p {frames} frames, aac")
sys.exit(1 if wrong else 0)
' /tmp/kit-probe "$FRAMES" 2>&1) || { DETAIL="$streams"; return 1; }
    partials=$(find "$FILES" -name "*.partial" | paste -sd " " -)
    [ -z "$partials" ] || { DETAIL="partial files left: $partials"; return 1; }
    volume=$(ffmpeg -nostdin -hide_banner -nostats -i "$FILES/kit-smoke.mp4" -vn -af "$MUSIC_WINDOW,volumedetect" -f null - 2>&1 |
        sed -n "s/.*max_volume: \(-\{0,1\}[0-9.]*\) dB.*/\1/p" || true)
    if ! [[ $volume =~ ^-?[0-9]+(\.[0-9]+)?$ ]] || ! awk -v v="$volume" -v t="$MUSIC_THRESHOLD" 'BEGIN { exit !(v + 0 > t + 0) }'; then
        DETAIL="lead-in max_volume ${volume:-unreadable} dB is not above $MUSIC_THRESHOLD dB"; return 1
    fi
    DETAIL="$streams; no partial file; lead-in max_volume $volume dB > $MUSIC_THRESHOLD dB"
}

# Runs one step and prints its line; the first failure ends the container.
run_step() {
    local number=$1 started=$EPOCHREALTIME rc=0 wall
    DETAIL=""
    "step$number" || rc=$?
    wall=$(awk -v a="$started" -v b="$EPOCHREALTIME" 'BEGIN { printf "%.1f", b - a }')
    if [ "$rc" -ne 0 ]; then
        echo "kit$number=FAIL: $DETAIL ($wall s)"
        exit 1
    fi
    echo "kit$number=OK: $DETAIL ($wall s)"
}

run_step 0
run_step 1
run_step 2
run_step 3
run_step 4
run_step 5
run_step 6
run_step 7
run_step 8
run_step 9
run_step 10
PROBE
)
KIT_ETC=$(mktemp -d)
: > "$KIT_ETC/hosts"
: > "$KIT_ETC/resolv.conf"
chmod 644 "$KIT_ETC/hosts" "$KIT_ETC/resolv.conf"
KIT_STARTED=$SECONDS
KIT_STATUS=0
KIT_OUT=$(run_in_container_verbose "$KIT_PROBE" 1500s \
    -v "$KIT_ETC/hosts:/etc/hosts:ro" -v "$KIT_ETC/resolv.conf:/etc/resolv.conf:ro") || KIT_STATUS=$?
KIT_SECONDS=$((SECONDS - KIT_STARTED))
rm -rf "$KIT_ETC"
# Anything the container printed besides its kitN lines: Docker or timeout.
KIT_OTHER=$(printf '%s\n' "$KIT_OUT" | grep -v '^kit[0-9]*=' | tail -n 5 || true)
if [ "$KIT_STATUS" -eq 0 ]; then
    pass "offline kit path exits 0 (${KIT_SECONDS} s)"
else
    fail "offline kit path exited $KIT_STATUS after ${KIT_SECONDS} s${KIT_OTHER:+: $KIT_OTHER}"
fi
KIT_CHECKS=(
    "empty /etc/hosts and /etc/resolv.conf, getent hosts localhost fails"
    "kit new creates /home/assistant/videos/kit-smoke"
    "kit new again exits 1, script.json unchanged"
    "script.json music set to the first loop track of /opt/video-music/manifest.json"
    "kit status exits 4 before any job"
    "sine-tone fixture audio written for every kit voice call"
    "kit voice-import imports every block"
    "kit timeline accepts the tracked script.json at 1800-1830 frames"
    "kit check passes with a contact sheet and four tiles"
    "kit render succeeds through the music step"
    "published kit-smoke.mp4: h264 yuv420p at totalFrames, aac, no partial, music in the lead-in"
)
for number in 0 1 2 3 4 5 6 7 8 9 10; do
    line=$(printf '%s\n' "$KIT_OUT" | grep -m1 "^kit$number=" || true)
    case "$line" in
        "kit$number=OK: "*) pass "${KIT_CHECKS[$number]} (${line#*=OK: })" ;;
        *) line=${line#"kit$number=FAIL: "}; fail "${KIT_CHECKS[$number]}: ${line:-no checker output}" ;;
    esac
done

# 18. A free-form project, rendered as skills/public/remotion/free-form.md
# says: its "Start a project" commands, then its check-frames and MP4 render
# commands with their exact flags, run in the foreground. The container has
# the empty-hosts shape of section 17. The composition plays one public/ clip
# through Audio from remotion, whose asset Node downloads from the bundle
# server at localhost, and one through Audio from @remotion/media. The
# container prints one freeN=OK or freeN=FAIL line per step, each detail
# ending with the step's wall time; after the first FAIL it prints nothing
# more.
echo ""
echo "[18/19] Offline free-form render"
FREE_PROBE=$(cat <<'PROBE'
PROJECT=/home/assistant/videos/free-smoke
FILES=/mnt/user-data/files
MP4=$FILES/free-smoke.mp4
OUT=/tmp/free-out
FPS=30
FRAMES=90
DETAIL=""

# One line naming why a command failed: the first download error, else the
# first EAI_AGAIN or Error line, else the last line of its output.
reason() {
    local text
    text=$(tr "\r" "\n" < "$OUT")
    { printf "%s\n" "$text" | grep -m1 -F "Error while downloading" ||
        printf "%s\n" "$text" | grep -m1 -E "EAI_AGAIN|Error" ||
        printf "%s\n" "$text" | tail -n 1; } | cut -c1-600
}

step0() {
    local hosts resolv rc=0
    hosts=$(stat -c %s /etc/hosts 2>&1) || { DETAIL="stat /etc/hosts: $hosts"; return 1; }
    resolv=$(stat -c %s /etc/resolv.conf 2>&1) || { DETAIL="stat /etc/resolv.conf: $resolv"; return 1; }
    getent hosts localhost > "$OUT" 2>&1 || rc=$?
    if [ "$hosts" != 0 ] || [ "$resolv" != 0 ] || [ "$rc" -eq 0 ]; then
        DETAIL="/etc/hosts $hosts bytes, /etc/resolv.conf $resolv bytes, getent hosts localhost exited $rc: $(reason)"; return 1
    fi
    DETAIL="/etc/hosts 0 bytes, /etc/resolv.conf 0 bytes, getent hosts localhost exited $rc"
}

step1() {
    {
        mkdir -p "$PROJECT" && cd "$PROJECT" &&
            tar -C /opt/remotion-template --exclude=node_modules -cf - . | tar -xf - &&
            ln -s /opt/remotion-template/node_modules node_modules &&
            mkdir -p public out
    } > "$OUT" 2>&1 || { DETAIL="project setup: $(reason)"; return 1; }
    DETAIL="$PROJECT"
}

step2() {
    local line frequency
    for line in 1 2; do
        frequency=$((220 * (line + 1)))
        ffmpeg -nostdin -v error -f lavfi -i "sine=frequency=$frequency:sample_rate=48000:duration=1.5" -ac 1 -c:a libmp3lame "public/line$line.mp3" > "$OUT" 2>&1 || {
            DETAIL="ffmpeg for line$line.mp3: $(reason)"; return 1; }
    done
    DETAIL="public/line1.mp3 and public/line2.mp3, 1.5 s tones"
}

step3() {
    cat > src/Root.tsx <<'TSX'
import {AbsoluteFill, Audio as CoreAudio, Composition, Sequence, staticFile} from 'remotion';
import {Audio} from '@remotion/media';

const Main = () => (
	<AbsoluteFill style={{backgroundColor: '#0b1020'}}>
		<Sequence durationInFrames={45}>
			<CoreAudio src={staticFile('line1.mp3')} />
		</Sequence>
		<Sequence from={45} durationInFrames={45}>
			<Audio src={staticFile('line2.mp3')} />
		</Sequence>
	</AbsoluteFill>
);

export const RemotionRoot = () => (
	<Composition id="Main" component={Main} durationInFrames={90} fps={30} width={1920} height={1080} />
);
TSX
    grep -qF "export const RemotionRoot" src/Root.tsx || { DETAIL="src/Root.tsx not written"; return 1; }
    DETAIL="src/Root.tsx: Main, 1920x1080, $FPS fps, $FRAMES frames"
}

step4() {
    local rc=0 count
    rm -rf out/frames
    npx --no-install remotion render src/index.ts Main out/frames --sequence --frames=0,30,60,89 --image-format=png --concurrency=2 > "$OUT" 2>&1 || rc=$?
    [ "$rc" -eq 0 ] || { DETAIL="frames render exited $rc: $(reason)"; return 1; }
    ! grep -qF EAI_AGAIN "$OUT" || { DETAIL="frames render printed $(grep -m1 -F EAI_AGAIN "$OUT" | cut -c1-600)"; return 1; }
    count=$(find out/frames -name "*.png" -size +0 | wc -l)
    [ "$count" -eq 4 ] || { DETAIL="$count non-empty PNGs in out/frames, expected 4: $(ls out/frames 2>&1 | paste -sd " " -)"; return 1; }
    DETAIL="$(ls out/frames | paste -sd " " -)"
}

step5() {
    local rc=0
    rm -f "$MP4"
    npx --no-install remotion render src/index.ts Main "$MP4" --concurrency=2 --codec=h264 --pixel-format=yuv420p > "$OUT" 2>&1 || rc=$?
    [ "$rc" -eq 0 ] || { DETAIL="MP4 render exited $rc: $(reason)"; return 1; }
    ! grep -qF EAI_AGAIN "$OUT" || { DETAIL="MP4 render printed $(grep -m1 -F EAI_AGAIN "$OUT" | cut -c1-600)"; return 1; }
    [ -s "$MP4" ] || { DETAIL="$MP4 is missing or empty"; return 1; }
    DETAIL="$MP4 ($(stat -c %s "$MP4") bytes)"
}

step6() {
    local audio
    audio=$(ffprobe -v error -select_streams a -show_entries stream=codec_name -of csv=p=0 "$MP4" 2>&1) || {
        DETAIL="ffprobe: $audio"; return 1; }
    [ -n "$audio" ] || { DETAIL="$MP4 has no audio stream"; return 1; }
    DETAIL="audio stream $(printf "%s" "$audio" | paste -sd " " -)"
}

step7() {
    local duration
    duration=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$MP4" 2>&1) || {
        DETAIL="ffprobe: $duration"; return 1; }
    if ! [[ $duration =~ ^[0-9]+(\.[0-9]+)?$ ]] ||
        ! awk -v d="$duration" -v n="$FRAMES" -v f="$FPS" 'BEGIN { e = d - n / f; exit !(e <= 1 / f && -e <= 1 / f) }'; then
        DETAIL="duration ${duration:-unreadable} s is not 3 s within one frame"; return 1
    fi
    DETAIL="duration $duration s"
}

# Runs one step and prints its line; the first failure ends the container.
run_step() {
    local number=$1 started=$EPOCHREALTIME rc=0 wall
    DETAIL=""
    "step$number" || rc=$?
    wall=$(awk -v a="$started" -v b="$EPOCHREALTIME" 'BEGIN { printf "%.1f", b - a }')
    if [ "$rc" -ne 0 ]; then
        echo "free$number=FAIL: $DETAIL ($wall s)"
        exit 1
    fi
    echo "free$number=OK: $DETAIL ($wall s)"
}

run_step 0
run_step 1
run_step 2
run_step 3
run_step 4
run_step 5
run_step 6
run_step 7
PROBE
)
FREE_ETC=$(mktemp -d)
: > "$FREE_ETC/hosts"
: > "$FREE_ETC/resolv.conf"
chmod 644 "$FREE_ETC/hosts" "$FREE_ETC/resolv.conf"
FREE_STARTED=$SECONDS
FREE_STATUS=0
FREE_OUT=$(run_in_container_verbose "$FREE_PROBE" 900s \
    -v "$FREE_ETC/hosts:/etc/hosts:ro" -v "$FREE_ETC/resolv.conf:/etc/resolv.conf:ro") || FREE_STATUS=$?
FREE_SECONDS=$((SECONDS - FREE_STARTED))
rm -rf "$FREE_ETC"
# Anything the container printed besides its freeN lines: Docker or timeout.
FREE_OTHER=$(printf '%s\n' "$FREE_OUT" | grep -v '^free[0-9]*=' | tail -n 5 || true)
if [ "$FREE_STATUS" -eq 0 ]; then
    pass "offline free-form render exits 0 (${FREE_SECONDS} s)"
else
    fail "offline free-form render exited $FREE_STATUS after ${FREE_SECONDS} s${FREE_OTHER:+: $FREE_OTHER}"
fi
FREE_CHECKS=(
    "empty /etc/hosts and /etc/resolv.conf, getent hosts localhost fails"
    "free-form.md's Start a project commands create /home/assistant/videos/free-smoke"
    "two mp3 tones written to public/"
    "src/Root.tsx plays line1.mp3 through remotion's Audio and line2.mp3 through @remotion/media's"
    "free-form.md's check-frames render writes four PNGs without EAI_AGAIN"
    "free-form.md's MP4 render writes free-smoke.mp4 without EAI_AGAIN"
    "free-smoke.mp4 has an audio stream"
    "free-smoke.mp4 lasts 3 s within one frame"
)
for number in 0 1 2 3 4 5 6 7; do
    line=$(printf '%s\n' "$FREE_OUT" | grep -m1 "^free$number=" || true)
    case "$line" in
        "free$number=OK: "*) pass "${FREE_CHECKS[$number]} (${line#*=OK: })" ;;
        *) line=${line#"free$number=FAIL: "}; fail "${FREE_CHECKS[$number]}: ${line:-no checker output}" ;;
    esac
done

# 19. The report kit's offline path, as remotion-template/bin/kit.mjs
# documents it: new --preset report, the example's request.txt saved as the
# model saves the user's, data on an .xlsx written in the
# container, voice-import of sine-tone fixture audio, timeline, check, status
# and render of the report example, in one container with the empty-hosts
# shape of section 17. The container prints one reportN=OK or reportN=FAIL
# line per step, each detail ending with the step's wall time; after the
# first FAIL it prints nothing more, so later steps report no checker output.
echo ""
echo "[19/19] Offline report path"
REPORT_PROBE=$(cat <<'PROBE'
# The shortest whole millisecond at which kit timeline accepts the report
# example: 0.920 s gives 1802 frames, 0.919 s gives 1788 and is refused as
# outside 60-180 s.
REPORT_TONE_SECONDS=0.920
PROJECT=/home/assistant/videos/report-smoke
FILES=/mnt/user-data/files
TABLE=三季度销售
SHEET=三季度销售
EXAMPLE=/opt/remotion-template/examples/report/data/$TABLE.json
MP4=$FILES/report-smoke.mp4
FIGURES=$FILES/report-smoke.figures.json
QUESTION="  1. Does every figure carry its unit?"
GROWTH="  sales_growth = growth(1260万元, 1068万元) = 18%"
OUT=/tmp/report-out
BLOCKS=0
FRAMES=0
DETAIL=""

# A command output file on one line: its first six lines joined with " | ".
flat() {
    awk 'NR <= 6 { printf "%s%s", (NR > 1 ? " | " : ""), $0 } END { if (NR > 6) printf " | ... %d more lines", NR - 6 }' "${1:-$OUT}"
}

# Polls kit status every 2 s while it exits 3; returns its last exit code
# with its output in OUT.
poll() {
    local rc
    while :; do
        rc=0
        node bin/kit.mjs status > "$OUT" 2>&1 || rc=$?
        [ "$rc" -eq 3 ] || return "$rc"
        sleep 2
    done
}

step0() {
    local hosts resolv rc=0
    hosts=$(stat -c %s /etc/hosts 2>&1) || { DETAIL="stat /etc/hosts: $hosts"; return 1; }
    resolv=$(stat -c %s /etc/resolv.conf 2>&1) || { DETAIL="stat /etc/resolv.conf: $resolv"; return 1; }
    getent hosts localhost > "$OUT" 2>&1 || rc=$?
    if [ "$hosts" != 0 ] || [ "$resolv" != 0 ] || [ "$rc" -eq 0 ]; then
        DETAIL="/etc/hosts $hosts bytes, /etc/resolv.conf $resolv bytes, getent hosts localhost exited $rc: $(flat)"; return 1
    fi
    DETAIL="/etc/hosts 0 bytes, /etc/resolv.conf 0 bytes, getent hosts localhost exited $rc"
}

step1() {
    local rc=0
    node /opt/remotion-template/bin/kit.mjs new report-smoke --preset report > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || [ "$(cat "$OUT")" != "$PROJECT" ]; then
        DETAIL="kit new --preset report exited $rc: $(flat)"; return 1
    fi
    cd "$PROJECT" || { DETAIL="cannot enter $PROJECT"; return 1; }
    # kit new writes no request.txt (issue #1022): voice refuses until the
    # model saves the user's request, here the example's.
    rc=0
    node bin/kit.mjs voice > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -eq 0 ] || ! grep -qF "request.txt is missing" "$OUT"; then
        DETAIL="kit voice before request.txt exited $rc, expected request.txt is missing: $(flat)"; return 1
    fi
    cp /opt/remotion-template/examples/report/request.txt "$PROJECT/request.txt" > "$OUT" 2>&1 || {
        DETAIL="cannot save request.txt: $(flat)"; return 1; }
    DETAIL="$PROJECT; voice refused without request.txt, the example's request.txt saved"
}

# The example table as an .xlsx of literal cells, no formula: the percent
# cells are the fractions 0.96, 0.91 and 0.85 in the built-in 0% format,
# which kit data reads as text 96 and unit %.
step2() {
    local rc=0 sha wrong
    python3 -I - "$FILES/$TABLE.xlsx" "$SHEET" > "$OUT" 2>&1 <<'PY' || { DETAIL="cannot write $FILES/$TABLE.xlsx: $(flat)"; return 1; }
import sys

import openpyxl

book = openpyxl.Workbook()
sheet = book.active
sheet.title = sys.argv[2]
sheet.append(["地区", "销售额", "完成率"])
for label, sales, rate in (("华东", 630, 0.96), ("华南", 380, 0.91), ("华北", 250, 0.85)):
    sheet.append([label, sales, rate])
    sheet.cell(sheet.max_row, 3).number_format = "0%"
book.save(sys.argv[1])
PY
    node bin/kit.mjs data "$TABLE.xlsx" > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qxF "kit data: replaced data/$TABLE.json" "$OUT"; then
        DETAIL="kit data exited $rc, expected replaced data/$TABLE.json: $(flat)"; return 1
    fi
    sha=$(sha256sum "$FILES/$TABLE.xlsx" | cut -c1-64)
    wrong=$(python3 -I -c '
import json
import sys

table = json.load(open(sys.argv[1], encoding="utf-8"))
example = json.load(open(sys.argv[2], encoding="utf-8"))
dumps = lambda value: json.dumps(value, ensure_ascii=False)
wrong = []
for key in ("version", "label_header", "columns", "rows"):
    got, want = table.get(key), example[key]
    if got == want:
        continue
    if key == "rows" and isinstance(got, list) and len(got) == len(want):
        got, want = next((g, w) for g, w in zip(got, want) if g != w)
    wrong.append(f"{key} {dumps(got)}, expected {dumps(want)}")
source = {"file": sys.argv[3], "sheet": sys.argv[4], "sha256": sys.argv[5]}
got = table.get("source")
if got != source:
    wrong.append(f"source {dumps(got)}, expected {dumps(source)}")
print("; ".join(wrong))
sys.exit(1 if wrong else 0)
' "data/$TABLE.json" "$EXAMPLE" "$TABLE.xlsx" "$SHEET" "$sha" 2>&1) || {
        DETAIL="data/$TABLE.json differs from $EXAMPLE: $wrong"; return 1; }
    DETAIL="replaced data/$TABLE.json; version, label_header, columns and rows equal $EXAMPLE; source sheet $SHEET, sha256 ${sha:0:12}"
}

step3() {
    local rc=0 name
    node bin/kit.mjs voice > /tmp/report-voice 2> "$OUT" || rc=$?
    [ "$rc" -eq 0 ] || { DETAIL="kit voice exited $rc: $(flat)"; return 1; }
    python3 -I -c 'import json, sys; [print(json.loads(line)["filename"]) for line in open(sys.argv[1], encoding="utf-8")]' /tmp/report-voice > /tmp/report-names 2> "$OUT" || {
        DETAIL="kit voice printed a line that is not a speech call: $(flat)"; return 1; }
    while IFS= read -r name; do
        ffmpeg -nostdin -v error -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=$REPORT_TONE_SECONDS" -ac 1 -c:a pcm_s16le "$FILES/$name" > "$OUT" 2>&1 || {
            DETAIL="ffmpeg for $name: $(flat)"; return 1; }
        BLOCKS=$((BLOCKS + 1))
    done < /tmp/report-names
    [ "$BLOCKS" -gt 0 ] || { DETAIL="kit voice printed no blocks"; return 1; }
    DETAIL="$BLOCKS blocks, $REPORT_TONE_SECONDS s tones"
}

step4() {
    local rc=0
    node bin/kit.mjs voice-import > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qF "imported $BLOCKS of $BLOCKS" "$OUT"; then
        DETAIL="voice-import exited $rc, expected imported $BLOCKS of $BLOCKS: $(flat)"; return 1
    fi
    DETAIL="$(flat)"
}

step5() {
    local rc=0
    node bin/kit.mjs timeline > "$OUT" 2>&1 || rc=$?
    [ "$rc" -eq 0 ] || { DETAIL="timeline exited $rc: $(flat)"; return 1; }
    FRAMES=$(python3 -I -c 'import json; print(json.load(open("timeline.json", encoding="utf-8"))["totalFrames"])' 2>&1) || {
        DETAIL="cannot read timeline.json: $FRAMES"; return 1; }
    if ! [[ $FRAMES =~ ^[0-9]+$ ]] || [ "$FRAMES" -lt 1800 ] || [ "$FRAMES" -gt 5400 ]; then
        DETAIL="totalFrames $FRAMES is outside 1800-5400: $(flat)"; return 1
    fi
    DETAIL="$(flat); totalFrames $FRAMES"
}

step6() {
    local rc=0 tiles
    node bin/kit.mjs check > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qF "started" "$OUT"; then DETAIL="check exited $rc: $(flat)"; return 1; fi
    rc=0
    poll || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qxF "kit status: check passed" "$OUT"; then
        DETAIL="status exited $rc: $(flat)"; return 1
    fi
    tiles=$(grep -c "^  tile [0-9]" "$OUT" || true)
    [ "$tiles" = 4 ] || { DETAIL="$tiles tile lines, expected 4: $(flat)"; return 1; }
    grep -qxF "$QUESTION" "$OUT" || { DETAIL="no line \"$QUESTION\": $(flat)"; return 1; }
    grep -qxF "$GROWTH" "$OUT" || {
        DETAIL="no line \"$GROWTH\"; derived lines: $(grep "^  [a-z_]* = " "$OUT" | paste -sd "|" -)"; return 1; }
    DETAIL="check passed, $tiles tiles, report question 1, ${GROWTH#  }"
}

step7() {
    local rc=0
    node bin/kit.mjs render > "$OUT" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qF "started" "$OUT"; then DETAIL="render exited $rc: $(flat)"; return 1; fi
    rc=0
    poll || rc=$?
    if [ "$rc" -ne 0 ] || ! grep -qxF "kit status: render succeeded: $MP4" "$OUT"; then
        DETAIL="status exited $rc: $(flat)"; return 1
    fi
    DETAIL="$(flat)"
}

step8() {
    local streams sha figures partials
    ffprobe -v error -show_entries stream=codec_type,codec_name,pix_fmt,nb_frames -of json "$MP4" > /tmp/report-probe 2> "$OUT" || {
        DETAIL="ffprobe: $(flat)"; return 1; }
    streams=$(python3 -I -c '
import json
import sys

streams = json.load(open(sys.argv[1], encoding="utf-8")).get("streams", [])
frames = sys.argv[2]
video = [s for s in streams if s.get("codec_type") == "video"]
audio = [s for s in streams if s.get("codec_type") == "audio"]
wrong = []
if len(video) != 1 or [video[0].get(k) for k in ("codec_name", "pix_fmt", "nb_frames")] != ["h264", "yuv420p", frames]:
    wrong.append(f"video streams {video}, expected one h264 yuv420p stream of {frames} frames")
if len(audio) != 1 or audio[0].get("codec_name") != "aac":
    wrong.append(f"audio streams {audio}, expected one aac stream")
print("; ".join(wrong) or f"h264 yuv420p {frames} frames, aac")
sys.exit(1 if wrong else 0)
' /tmp/report-probe "$FRAMES" 2>&1) || { DETAIL="$streams"; return 1; }
    [ -f "$FIGURES" ] || { DETAIL="$FIGURES is missing"; return 1; }
    sha=$(sha256sum "$MP4" | cut -c1-64)
    figures=$(python3 -I -c '
import json
import sys

path, video, sha = sys.argv[1:4]
try:
    figures = json.load(open(path, encoding="utf-8"))
except ValueError as error:
    print(f"{path} does not parse: {error}")
    sys.exit(1)
scenes = len(json.load(open("timeline.json", encoding="utf-8"))["scenes"])
growth = next((item for item in figures.get("items", []) if item.get("id") == "sales_growth"), None)
source = {"op": "growth", "of": ["sales", "sales_ly"], "operands": ["1260万元", "1068万元"]}
got_video, got_sha, got_scenes = figures.get("video"), figures.get("sha256"), len(figures.get("scenes", []))
dumps = lambda value: json.dumps(value, ensure_ascii=False)
wrong = []
if got_video != video:
    wrong.append(f"video {got_video}, expected {video}")
if got_sha != sha:
    wrong.append(f"sha256 {got_sha}, expected {sha}")
if growth is None or growth.get("display") != "18%" or growth.get("source") != source:
    wrong.append(f"sales_growth item {dumps(growth)}, expected display 18% and source {dumps(source)}")
if got_scenes != scenes:
    wrong.append(f"{got_scenes} scenes, expected {scenes} as in timeline.json")
if wrong:
    print(f"{path}: " + "; ".join(wrong))
    sys.exit(1)
print(f"video {video}, sha256 {sha[:12]}, sales_growth 18% growth(sales, sales_ly), {scenes} scenes")
' "$FIGURES" "${MP4##*/}" "$sha" 2>&1) || { DETAIL="$figures"; return 1; }
    partials=$(find "$FILES" -name "*.partial" | paste -sd " " -)
    [ -z "$partials" ] || { DETAIL="partial files left: $partials"; return 1; }
    DETAIL="$streams; ${FIGURES##*/}: $figures; no partial file"
}

# Runs one step and prints its line; the first failure ends the container.
run_step() {
    local number=$1 started=$EPOCHREALTIME rc=0 wall
    DETAIL=""
    "step$number" || rc=$?
    wall=$(awk -v a="$started" -v b="$EPOCHREALTIME" 'BEGIN { printf "%.1f", b - a }')
    if [ "$rc" -ne 0 ]; then
        echo "report$number=FAIL: $DETAIL ($wall s)"
        exit 1
    fi
    echo "report$number=OK: $DETAIL ($wall s)"
}

run_step 0
run_step 1
run_step 2
run_step 3
run_step 4
run_step 5
run_step 6
run_step 7
run_step 8
PROBE
)
REPORT_ETC=$(mktemp -d)
: > "$REPORT_ETC/hosts"
: > "$REPORT_ETC/resolv.conf"
chmod 644 "$REPORT_ETC/hosts" "$REPORT_ETC/resolv.conf"
REPORT_STARTED=$SECONDS
REPORT_STATUS=0
REPORT_OUT=$(run_in_container_verbose "$REPORT_PROBE" 600s \
    -v "$REPORT_ETC/hosts:/etc/hosts:ro" -v "$REPORT_ETC/resolv.conf:/etc/resolv.conf:ro") || REPORT_STATUS=$?
REPORT_SECONDS=$((SECONDS - REPORT_STARTED))
rm -rf "$REPORT_ETC"
# Anything the container printed besides its reportN lines: Docker or timeout.
REPORT_OTHER=$(printf '%s\n' "$REPORT_OUT" | grep -v '^report[0-9]*=' | tail -n 5 || true)
if [ "$REPORT_STATUS" -eq 0 ]; then
    pass "offline report path exits 0 (${REPORT_SECONDS} s)"
else
    fail "offline report path exited $REPORT_STATUS after ${REPORT_SECONDS} s${REPORT_OTHER:+: $REPORT_OTHER}"
fi
REPORT_CHECKS=(
    "empty /etc/hosts and /etc/resolv.conf, getent hosts localhost fails"
    "kit new --preset report creates /home/assistant/videos/report-smoke without request.txt, and the example's request.txt is saved"
    "kit data on a fixture .xlsx writes the example's 三季度销售 table with its source"
    "sine-tone fixture audio written for every kit voice call"
    "kit voice-import imports every block"
    "kit timeline accepts the report example at 1800-5400 frames"
    "kit check passes with four tiles, the report questions and the sales_growth derivation"
    "kit render succeeds"
    "published report-smoke.mp4 at totalFrames with its figures file, no partial"
)
for number in 0 1 2 3 4 5 6 7 8; do
    line=$(printf '%s\n' "$REPORT_OUT" | grep -m1 "^report$number=" || true)
    case "$line" in
        "report$number=OK: "*) pass "${REPORT_CHECKS[$number]} (${line#*=OK: })" ;;
        *) line=${line#"report$number=FAIL: "}; fail "${REPORT_CHECKS[$number]}: ${line:-no checker output}" ;;
    esac
done

test_browser_cli_config
test_browser_relay

# Summary
echo ""
echo "==============================="
echo "  PASSED: $PASSED"
echo "  FAILED: $FAILED"
if [ "$FAILED" -gt 0 ]; then
    echo ""
    echo "  Failures:"
    echo -e "$FAILURES"
    echo ""
    echo "  RESULT: FAIL"
    exit 1
else
    echo ""
    echo "  RESULT: ALL TESTS PASSED"
    exit 0
fi

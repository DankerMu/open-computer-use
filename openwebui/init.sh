#!/bin/bash
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
# Open WebUI initialization script
#
# Waits for Open WebUI to be ready, signs in, and writes the shipped tool and
# filter code on EVERY run (#945), so an upgrade delivers new code without a
# manual re-run. A marker file gates only the first-init settings: Valves, the
# tool's public grant, the filters' active and global toggles, and the model
# defaults. While the marker exists a run is a refresh: an existing tool or
# filter gets a content-only update, so admin UI edits to those settings are
# never clobbered on restart. A tool or filter the refresh has to create gets
# its first-init settings. A failed sign-in or code write fails the run, so an
# admin password changed in the UI fails every run.
#
# Valves are env-seeded on the first init only. ORCHESTRATOR_URL is persisted
# into the Tool and Filter Valves; MCP_API_KEY is persisted only into the Tool
# Valve. OCU_INTERNAL_TOKEN stays in the Open WebUI server environment and the
# Tool reads it directly on every call; it is not a Valve and this script never
# writes it to the persistent Valve payload. PUBLIC_BASE_URL lives on the
# computer-use-server container. To force an ORCHESTRATOR_URL Valve re-seed
# (e.g. after changing it in .env), delete the marker file and
# restart this container:
#
#   docker compose -f docker-compose.webui.yml exec open-webui \
#       rm /app/backend/data/.computer-use-initialized
#   docker compose -f docker-compose.webui.yml restart open-webui

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEBUI_URL="${WEBUI_URL:-http://localhost:8080}"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@open-computer-use.dev}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-admin}"
ADMIN_NAME="${ADMIN_NAME:-Admin}"
# ORCHESTRATOR_URL: internal URL of computer-use-server, reachable from inside
# the open-webui container. Seeded into both Tool and Filter Valves. The public
# URL (browser-facing) is NOT set here — it lives only on the server as the
# PUBLIC_BASE_URL env var and is delivered to the filter via response header.
# OCU_INTERNAL_TOKEN remains an environment-only tool credential, read on every call.
ORCHESTRATOR_URL="${ORCHESTRATOR_URL:-http://computer-use-server:8081}"
MCP_API_KEY="${MCP_API_KEY:-}"
MARKER_FILE="${MARKER_FILE:-/app/backend/data/.computer-use-initialized}"
export TOOL_SOURCE="${SCRIPT_DIR}/tools/computer_use_tools.py"
export FILTER_SOURCE="${SCRIPT_DIR}/functions/computer_link_filter.py"
# The video switch. Its id is VIDEO_FILTER_ID in computer_link_filter.py.
VIDEO_FILTER_ID="video_production_filter"
VIDEO_FILTER_SOURCE="${SCRIPT_DIR}/functions/video_production_filter.py"
# The company system prompt filter (#712). It reads /etc/ocu/prompts/system-prompt.md
# and fails every chat when that file is missing, so it is installed only when
# OCU_ORG_PROMPT_FILTER=install, which the production-like overlay sets next to
# its mount. Unset, a first init makes no call for it, and a refresh updates
# the code of an installed copy only: it never creates it or switches it on.
ORG_FILTER_ID="org_prompt_filter"
ORG_FILTER_SOURCE="${SCRIPT_DIR}/functions/org_prompt_filter.py"

# Sanity checks — run EVERY start, so stale-default warnings resurface on each
# restart until the user fixes them.
if [[ -n "${OCU_ORG_PROMPT_FILTER+set}" && "$OCU_ORG_PROMPT_FILTER" != "install" ]]; then
    echo "[init] ERROR: OCU_ORG_PROMPT_FILTER must be unset or install." >&2
    exit 1
fi
if [[ "$ADMIN_PASSWORD" == "admin" || "$ADMIN_PASSWORD" == "change-me" ]]; then
    echo "[init] WARNING: ADMIN_PASSWORD is still the default — change it for anything beyond local dev."
fi
if [[ -z "$MCP_API_KEY" ]]; then
    echo "[init] WARNING: MCP_API_KEY is empty — /mcp still requires OCU_INTERNAL_TOKEN, but has no second Bearer credential. Set it for defense in depth."
fi

# The marker means the first init completed. A run that finds it is a refresh:
# it signs in, writes the shipped code and changes no first-init setting.
REFRESH=0
if [ -f "$MARKER_FILE" ]; then
    REFRESH=1
    echo "[init] Marker found: refreshing tool and filter code, keeping first-init settings."
fi

echo "[init] Waiting for Open WebUI to be ready..."
ready=0
READY_ATTEMPTS="${OCU_INIT_READY_ATTEMPTS:-60}"
READY_SLEEP="${OCU_INIT_READY_SLEEP:-2}"
for i in $(seq 1 "$READY_ATTEMPTS"); do
    if curl -sf "$WEBUI_URL/api/version" >/dev/null 2>&1; then
        echo "[init] Open WebUI is ready."
        ready=1
        break
    fi
    sleep "$READY_SLEEP"
done
if [ "$ready" != "1" ]; then
    echo "[init] ERROR: Open WebUI did not become ready." >&2
    exit 1
fi

# Keep the admin password, MCP key and admin token out of every curl argv,
# which any host account can read from /proc (#855): secret bodies go to curl on
# stdin, and the Authorization header is read from a private file named by
# AUTH (-H @file, curl 7.55 or later). The EXIT trap removes the directory on
# success and failure; the signal traps exit through it.
AUTH_DIR=""
trap '[ -n "${AUTH_DIR:-}" ] && rm -rf "$AUTH_DIR"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
AUTH_DIR=$(mktemp -d "${TMPDIR:-/tmp}/ocu-init-auth.XXXXXX")

# Check if any users exist
USERS=$(ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" python3 -c '
import json, os, sys
sys.stdout.write(json.dumps({"email": os.environ["ADMIN_EMAIL"], "password": os.environ["ADMIN_PASSWORD"]}))
' | curl -sf "$WEBUI_URL/api/v1/auths/signin" \
    -H "Content-Type: application/json" \
    --data-binary @- 2>/dev/null || echo "")

if echo "$USERS" | python3 -c "import sys,json; json.load(sys.stdin)['token']" 2>/dev/null; then
    TOKEN=$(echo "$USERS" | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")
    echo "[init] Logged in as existing admin."
elif [ "$REFRESH" = "1" ]; then
    # The admin exists once the first init completed; signup is disabled on
    # every deployed stack, so a refresh never tries it.
    echo "[init] ERROR: Could not sign in as admin $ADMIN_EMAIL with the runtime ADMIN_PASSWORD; tool and filter code not refreshed." >&2
    exit 1
else
    # Try to create first user (becomes admin automatically)
    SIGNUP=$(ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" ADMIN_NAME="$ADMIN_NAME" python3 -c '
import json, os, sys
sys.stdout.write(json.dumps({
    "email": os.environ["ADMIN_EMAIL"],
    "password": os.environ["ADMIN_PASSWORD"],
    "name": os.environ["ADMIN_NAME"],
}))
' | curl -sf "$WEBUI_URL/api/v1/auths/signup" \
        -H "Content-Type: application/json" \
        --data-binary @- 2>/dev/null || echo "")

    if echo "$SIGNUP" | python3 -c "import sys,json; json.load(sys.stdin)['token']" 2>/dev/null; then
        TOKEN=$(echo "$SIGNUP" | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")
        echo "[init] Created admin user."
    else
        echo "[init] ERROR: Could not create or login as admin." >&2
        exit 1
    fi
fi

(umask 077; printf 'Authorization: Bearer %s\n' "$TOKEN" > "$AUTH_DIR/auth")
AUTH="@$AUTH_DIR/auth"

# install_tool ACTION: create (ACTION=created) or update (ACTION=updated) the
# ai_computer_use tool from the shipped source. The update form carries no
# access grants, so WebUI keeps the stored ones. A failed write stops init.
install_tool() {
    local action=$1 url="$WEBUI_URL/api/v1/tools/create"
    if [ "$action" = "updated" ]; then
        url="$WEBUI_URL/api/v1/tools/id/ai_computer_use/update"
    fi
    if ! python3 -c "
import json, os, sys
with open(os.environ['TOOL_SOURCE'], encoding='utf-8') as source:
    code = source.read()
sys.stdout.write(json.dumps({
    'id': 'ai_computer_use',
    'name': 'Computer Use Tools',
    'content': code,
    'meta': {'description': 'Execute commands, create files, and delegate tasks in isolated Docker containers.'}
}))
" | curl -sf -X POST "$url" -H "$AUTH" -H "Content-Type: application/json" \
        --data-binary @- >/dev/null; then
        echo "[init] ERROR: Could not install tool ai_computer_use." >&2
        exit 1
    fi
    echo "[init] Tool $action: ai_computer_use"
}

# seed_tool_valves: write the tool Valves from the environment. MCP_API_KEY
# reaches curl on stdin.
seed_tool_valves() {
    echo "[init] Configuring tool valves..."
    if ! ORCHESTRATOR_URL="$ORCHESTRATOR_URL" MCP_API_KEY="$MCP_API_KEY" python3 -c '
import json, os, sys
sys.stdout.write(json.dumps({
    "ORCHESTRATOR_URL": os.environ["ORCHESTRATOR_URL"],
    "MCP_API_KEY": os.environ["MCP_API_KEY"],
    "DEBUG_LOGGING": False,
}))
' | curl -sf -X POST "$WEBUI_URL/api/v1/tools/id/ai_computer_use/valves/update" \
        -H "$AUTH" -H "Content-Type: application/json" \
        --data-binary @- >/dev/null; then
        echo "[init] ERROR: Could not seed tool valves of ai_computer_use." >&2
        return 1
    fi
    echo "[init] Tool valves set: ORCHESTRATOR_URL=$ORCHESTRATOR_URL"
}

# grant_tool_public: make the tool public-read so non-admin users can see & call
# it. Open WebUI's UI "Public" toggle writes BOTH group:* and user:* wildcards —
# we mirror that exactly. Without these grants, only the admin who created the
# tool sees it.
grant_tool_public() {
    if curl -sf -X POST "$WEBUI_URL/api/v1/tools/id/ai_computer_use/access/update" \
        -H "$AUTH" -H "Content-Type: application/json" \
        -d '{"access_grants":[
               {"principal_type":"group","principal_id":"*","permission":"read"},
               {"principal_type":"user","principal_id":"*","permission":"read"}
             ]}' >/dev/null 2>&1; then
        echo "[init] Tool marked public (all users + all groups, read)."
    else
        echo "[init] ERROR: Could not set tool public access — tool will remain admin-only. Init will retry on next restart." >&2
        return 1
    fi
}

# seed_filter_valves: configure the Computer Use filter Valves. ORCHESTRATOR_URL
# is the internal URL used for server→server fetch of /system-prompt. The public
# URL (for browser-facing iframe/archive links) lives only on the server as
# PUBLIC_BASE_URL env and is returned to the filter via the X-Public-Base-URL
# response header — no Valve for it here.
seed_filter_valves() {
    echo "[init] Configuring filter valves..."
    if curl -sf -X POST "$WEBUI_URL/api/v1/functions/id/computer_use_filter/valves/update" \
        -H "$AUTH" -H "Content-Type: application/json" \
        -d "{\"ORCHESTRATOR_URL\": \"$ORCHESTRATOR_URL\", \"ARCHIVE_BUTTON\": \"on\", \"INJECT_SYSTEM_PROMPT\": true}" >/dev/null 2>&1; then
        echo "[init] Filter valves set: ORCHESTRATOR_URL=$ORCHESTRATOR_URL"
    else
        echo "[init] ERROR: Could not seed filter valves — ORCHESTRATOR_URL will fall back to the code default until the next successful init. Init will retry on next restart." >&2
        return 1
    fi
}

# install_function ID NAME SOURCE DESCRIPTION [ACTION]: create the Open WebUI
# function, or update it when it exists, from a shipped source file. Without
# ACTION it looks the function up; a refresh passes created or updated from the
# function list. The update form carries no Valves and no toggles, so WebUI
# keeps the stored ones. A failed write stops init.
install_function() {
    local id=$1 name=$2 source=$3 description=$4 action=${5:-} existing url
    if [ -z "$action" ]; then
        existing=$(curl -sf "$WEBUI_URL/api/v1/functions/id/$id" -H "$AUTH" 2>/dev/null || echo "")
        if [ -n "$existing" ] && echo "$existing" | python3 -c "import sys,json; json.load(sys.stdin)['id']" 2>/dev/null; then
            action=updated
        else
            action=created
        fi
    fi
    if [ "$action" = "updated" ]; then
        url="$WEBUI_URL/api/v1/functions/id/$id/update"
    else
        url="$WEBUI_URL/api/v1/functions/create"
    fi
    if ! FUNCTION_ID="$id" FUNCTION_NAME="$name" FUNCTION_SOURCE="$source" \
        FUNCTION_DESCRIPTION="$description" python3 -c "
import json, os, sys
with open(os.environ['FUNCTION_SOURCE'], encoding='utf-8') as source:
    code = source.read()
sys.stdout.write(json.dumps({
    'id': os.environ['FUNCTION_ID'],
    'name': os.environ['FUNCTION_NAME'],
    'content': code,
    'meta': {'description': os.environ['FUNCTION_DESCRIPTION']},
}))
" | curl -sf -X POST "$url" -H "$AUTH" -H "Content-Type: application/json" \
        --data-binary @- >/dev/null; then
        echo "[init] ERROR: Could not install function $id. Init will retry on next restart." >&2
        exit 1
    fi
    echo "[init] Function $action: $id"
}

# enable_global_function ID: make the function active (is_active) and global
# (is_global). Open WebUI has TWO flip endpoints, /toggle and /toggle/global;
# active-but-not-global is silently inert — the filter loads but is never
# applied to chats. Read the state first and flip only what is off, so re-runs
# are idempotent. A failure sets INIT_FAILED, so the marker is not written.
enable_global_function() {
    local id=$1 state flags
    if ! state=$(curl -sf "$WEBUI_URL/api/v1/functions/id/$id" -H "$AUTH" 2>/dev/null) ||
        ! flags=$(printf '%s' "$state" | python3 -c "
import json, sys
function = json.load(sys.stdin)
print(function.get('is_active') is True, function.get('is_global') is True)
" 2>/dev/null); then
        echo "[init] ERROR: Could not read the state of function $id. Init will retry on next restart." >&2
        INIT_FAILED=1
        return 0
    fi
    if [ "${flags% *}" != "True" ]; then
        if curl -sf -X POST "$WEBUI_URL/api/v1/functions/id/$id/toggle" -H "$AUTH" >/dev/null 2>&1; then
            echo "[init] Function activated: $id"
        else
            echo "[init] ERROR: Could not activate function $id — it stays disabled. Init will retry on next restart." >&2
            INIT_FAILED=1
        fi
    else
        echo "[init] Function already active: $id"
    fi
    if [ "${flags#* }" != "True" ]; then
        if curl -sf -X POST "$WEBUI_URL/api/v1/functions/id/$id/toggle/global" -H "$AUTH" >/dev/null 2>&1; then
            echo "[init] Function marked global (applies to all chats): $id"
        else
            echo "[init] ERROR: Could not mark function $id global — it won't apply to chats. Init will retry on next restart." >&2
            INIT_FAILED=1
        fi
    else
        echo "[init] Function already global: $id"
    fi
}

# list_ids KIND: print the ids of every stored tool (KIND=tools) or function
# (KIND=functions), one per line, from the admin list. A failed or unparsable
# read stops init: a missing id would otherwise create a duplicate.
list_ids() {
    local kind=$1 ids
    if ! ids=$(curl -sf "$WEBUI_URL/api/v1/$kind/" -H "$AUTH" 2>/dev/null | python3 -c "
import json, sys
items = json.load(sys.stdin)
if not isinstance(items, list) or not all(isinstance(item, dict) and isinstance(item.get('id'), str) for item in items):
    raise SystemExit('not a list of objects with an id')
for item in items:
    print(item['id'])
" 2>/dev/null); then
        echo "[init] ERROR: Could not read the $kind list from Open WebUI; tool and filter code not refreshed." >&2
        exit 1
    fi
    printf '%s\n' "$ids"
}

# remove_created KIND ID: delete an object this refresh created but could not
# set up, so the next run creates it again and retries. WebUI answers 200 with
# false when it deleted nothing, so only a JSON true counts. Always exits 1.
remove_created() {
    local kind=$1 id=$2 deleted
    if deleted=$(curl -sf -X DELETE "$WEBUI_URL/api/v1/$kind/id/$id/delete" -H "$AUTH" 2>/dev/null) &&
        printf '%s' "$deleted" | python3 -c "import json, sys; sys.exit(0 if json.load(sys.stdin) is True else 1)" 2>/dev/null; then
        echo "[init] ERROR: Setup of new $id failed; deleted it, so the next run creates it again." >&2
    else
        echo "[init] ERROR: Setup of new $id failed and it could not be deleted. Delete $id by hand in the Open WebUI admin UI, then run the initializer again." >&2
    fi
    exit 1
}

# refresh_function ID NAME SOURCE DESCRIPTION: content-only update of a listed
# function; create a missing one with its first-init settings (Valves for the
# Computer Use filter, then active and global).
refresh_function() {
    local id=$1
    if grep -Fqx -- "$id" <<<"$FUNCTION_IDS"; then
        install_function "$@" updated
        return 0
    fi
    install_function "$@" created
    INIT_FAILED=0
    if [ "$id" = "computer_use_filter" ]; then
        seed_filter_valves || INIT_FAILED=1
    fi
    if [ "$INIT_FAILED" = "0" ]; then
        enable_global_function "$id"
    fi
    if [ "$INIT_FAILED" != "0" ]; then
        remove_created functions "$id"
    fi
}

# Refresh: the marker exists, so only the code is written. Valves, the tool's
# grants, the filters' toggles and the model defaults stay as the admin left
# them, and the marker stays.
if [ "$REFRESH" = "1" ]; then
    TOOL_IDS=$(list_ids tools) || exit 1
    FUNCTION_IDS=$(list_ids functions) || exit 1
    echo "[init] Refreshing Computer Use tool..."
    if grep -Fqx -- ai_computer_use <<<"$TOOL_IDS"; then
        install_tool updated
    else
        install_tool created
        if ! seed_tool_valves || ! grant_tool_public; then
            remove_created tools ai_computer_use
        fi
    fi
    echo "[init] Refreshing Computer Use filter..."
    refresh_function computer_use_filter "Computer Use Filter" "$FILTER_SOURCE" \
        "Injects system prompt with file URLs and adds archive download button."
    echo "[init] Refreshing video switch filter..."
    refresh_function "$VIDEO_FILTER_ID" "视频制作" "$VIDEO_FILTER_SOURCE" \
        "Offers the remotion video skill for the next message."
    if [[ "${OCU_ORG_PROMPT_FILTER-}" == "install" ]]; then
        echo "[init] Refreshing company system prompt filter..."
        refresh_function "$ORG_FILTER_ID" "Company System Prompt" "$ORG_FILTER_SOURCE" \
            "Puts the deployment's company system prompt in front of every chat's system message."
    elif grep -Fqx -- "$ORG_FILTER_ID" <<<"$FUNCTION_IDS"; then
        echo "[init] OCU_ORG_PROMPT_FILTER is not set; refreshing the code of the installed $ORG_FILTER_ID only."
        install_function "$ORG_FILTER_ID" "Company System Prompt" "$ORG_FILTER_SOURCE" \
            "Puts the deployment's company system prompt in front of every chat's system message." updated
    else
        echo "[init] OCU_ORG_PROMPT_FILTER is not set; not installing $ORG_FILTER_ID."
    fi
    echo "[init] Refreshed tool and filter code; first-init settings kept."
    exit 0
fi

# Install tool: computer_use_tools.py
echo "[init] Installing Computer Use tool..."
# Check if tool already exists
EXISTING=$(curl -sf "$WEBUI_URL/api/v1/tools/id/ai_computer_use" -H "$AUTH" 2>/dev/null || echo "")
if [ -n "$EXISTING" ] && echo "$EXISTING" | python3 -c "import sys,json; json.load(sys.stdin)['id']" 2>/dev/null; then
    install_tool updated
else
    install_tool created
fi

seed_tool_valves || exit 1

# A failed public grant must block the marker file — otherwise the next
# restart is a refresh, which keeps grants, and the tool stays admin-only.
INIT_FAILED=0
grant_tool_public || INIT_FAILED=1

# Install function: computer_link_filter.py
echo "[init] Installing Computer Use filter..."
install_function computer_use_filter "Computer Use Filter" "$FILTER_SOURCE" \
    "Injects system prompt with file URLs and adds archive download button."

seed_filter_valves || INIT_FAILED=1

enable_global_function computer_use_filter

# Install the video switch: an active, global toggle filter appears in every
# model's integrations menu, off by default. The Computer Use filter reads the
# switch from the request and asks for the remotion skill.
echo "[init] Installing video switch filter..."
install_function "$VIDEO_FILTER_ID" "视频制作" "$VIDEO_FILTER_SOURCE" \
    "Offers the remotion video skill for the next message."
enable_global_function "$VIDEO_FILTER_ID"

# Install the company system prompt filter, active and global, when the
# deployment mounts its prompt file: it puts that file in front of every chat's
# system message.
if [[ "${OCU_ORG_PROMPT_FILTER-}" == "install" ]]; then
    echo "[init] Installing company system prompt filter..."
    install_function "$ORG_FILTER_ID" "Company System Prompt" "$ORG_FILTER_SOURCE" \
        "Puts the deployment's company system prompt in front of every chat's system message."
    enable_global_function "$ORG_FILTER_ID"
else
    echo "[init] OCU_ORG_PROMPT_FILTER is not set; not installing $ORG_FILTER_ID."
fi

# Set global DEFAULT_MODEL_PARAMS so every model uses Native Function Calling + streaming
# without per-model Advanced Params clicks. The old /api/v1/configs/models/default/update
# endpoint does not exist in Open WebUI v0.8.12 (returns 405) — use POST /api/v1/configs/models
# which takes the full ModelsConfigForm and merges DEFAULT_MODEL_PARAMS. We preserve
# existing fields so we don't clobber DEFAULT_MODELS / DEFAULT_MODEL_METADATA.
# A failed read, parse, or post must not write the marker or replace an unread
# configuration with an empty object.
echo "[init] Ensuring DEFAULT_MODEL_PARAMS has native function calling + streaming..."
# Fetch current config; pipe its body into Python via stdin so arbitrary content
# (quotes, newlines, triple-quote sequences) cannot break the interpolation.
# Use direct assignment, not setdefault — any prior value for these two fields
# must be overwritten so our "params enforced" log is truthful.
if MODELS_CFG=$(curl -sf "$WEBUI_URL/api/v1/configs/models" -H "$AUTH"); then
    if MERGED_CFG=$(printf '%s' "$MODELS_CFG" | python3 -c "
import json, sys
raw = sys.stdin.read()
if not raw.strip():
    raise SystemExit('empty models configuration')
cfg = json.loads(raw)
if not isinstance(cfg, dict):
    raise SystemExit('models configuration is not an object')
params = cfg.get('DEFAULT_MODEL_PARAMS')
if not isinstance(params, dict):
    params = {}
else:
    params = dict(params)
params['function_calling'] = 'native'
params['stream_response'] = True
cfg['DEFAULT_MODEL_PARAMS'] = params
cfg.setdefault('DEFAULT_MODELS', cfg.get('DEFAULT_MODELS') or '')
cfg.setdefault('DEFAULT_PINNED_MODELS', cfg.get('DEFAULT_PINNED_MODELS') or '')
cfg.setdefault('MODEL_ORDER_LIST', cfg.get('MODEL_ORDER_LIST') or [])
cfg.setdefault('DEFAULT_MODEL_METADATA', cfg.get('DEFAULT_MODEL_METADATA') or {})
print(json.dumps(cfg))
"); then
        if curl -sf -X POST "$WEBUI_URL/api/v1/configs/models" \
            -H "$AUTH" -H "Content-Type: application/json" \
            -d "$MERGED_CFG" >/dev/null; then
            echo "[init] DEFAULT_MODEL_PARAMS set (function_calling=native, stream_response=true)."
        else
            echo "[init] ERROR: Could not POST DEFAULT_MODEL_PARAMS. Init will retry on next restart." >&2
            INIT_FAILED=1
        fi
    else
        echo "[init] ERROR: Could not parse models configuration. Init will retry on next restart." >&2
        INIT_FAILED=1
    fi
else
    echo "[init] ERROR: Could not read models configuration. Init will retry on next restart." >&2
    INIT_FAILED=1
fi

# Mark as initialized — only if every required step succeeded. If INIT_FAILED=1,
# leave the marker off so the next container start retries the failed steps
# (public-access grant, filter valves, filter states, models configuration).
# Without this guard a transient failure would be baked in forever.
if [ "$INIT_FAILED" = "0" ]; then
    touch "$MARKER_FILE"
    echo "[init] Done! Open WebUI is ready with Computer Use."
else
    echo "[init] ERROR: required setup failed — marker not written." >&2
    exit 1
fi

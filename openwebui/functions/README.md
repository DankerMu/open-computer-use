# Computer Link Filter

**File**: `computer_link_filter.py` — required companion to `computer_use_tools.py`.

## What It Does

| Phase | Action |
|-------|--------|
| **Inlet** (before LLM) | Fetches the authenticated server-rendered prompt and injects its file URL mapping and `<available_skills>` XML |
| **Outlet** (after LLM) | Adds a labeled link to the first concrete current-chat file and an optional archive link |

Without this filter, the model won't know about skills or how to generate file download links.

## Video switch

**File**: `video_production_filter.py` — required: `remove-wrapper-model.py` refuses until the stored copy equals this file. A toggle filter, installed as `video_production_filter` (named 视频制作) and active and global, that shows a switch in the chat integrations menu. Its inlet changes nothing; when the switch is on, `computer_link_filter.py` asks for the prompt with the `remotion` skill. See [`docs/openwebui-filter.md`](../../docs/openwebui-filter.md#video-switch).

## Company system prompt

**File**: `org_prompt_filter.py` — optional. `init.sh` installs it as `org_prompt_filter` (named Company System Prompt), active and global, only when `OCU_ORG_PROMPT_FILTER=install`. Unset never creates or switches it on; a run after the first init updates the code of an installed copy only. Any other value stops init. The production-like overlay sets it next to its mount, and `remove-wrapper-model.py` checks the stored copy. Its inlet reads `/etc/ocu/prompts/system-prompt.md` on every chat request and puts the text in front of the system message. An empty file adds nothing; a missing, symbolic-link, oversized (> 64 KiB) or non-UTF-8 file fails the chat with an error naming the file, also logged at WARNING. Install it only where that file is mounted. See [NETWORK-HARDENING](../../deploy/production-like-test/NETWORK-HARDENING.md#company-system-prompt-712).

## Valves

| Valve | Default | Description |
|-------|---------|-------------|
| `ORCHESTRATOR_URL` | `http://computer-use-server:8081` | Internal URL of Computer Use server for authenticated `/system-prompt` retrieval. Not browser-facing — the public URL is owned by the server. |
| `PREVIEW_MODE` | `"button"` | `button` adds a labeled link to the first concrete current-chat file; `off` does not. |
| `ARCHIVE_BUTTON` | `"on"` | Add a current-chat archive link when a concrete file is present: `on` \| `off` |
| `INJECT_SYSTEM_PROMPT` | `true` | Inject the server-rendered prompt when the Computer Use tool is active |

See [`docs/openwebui-filter.md`](../../docs/openwebui-filter.md#valves-reference) for the full Valves reference.

## Installation

1. **Workspace > Functions** → Create → paste `computer_link_filter.py`
2. Enable globally (toggle in Functions list).
3. Configure the filter `ORCHESTRATOR_URL` to the internal server address and provide `OCU_INTERNAL_TOKEN` through the Open WebUI process environment.
4. Create a second function from `video_production_filter.py` with the id `video_production_filter`, and turn on both **Active** and **Global** for it. The switch has no effect with a Computer Use filter older than 5.1.0, which does not read it.

## How File Links Work

```
inlet() → Fetches the server-baked /system-prompt text with process-environment
          Bearer authentication. The response supplies the exact PUBLIC_BASE_URL.
       → AI generates: [file.docx]({PUBLIC_BASE_URL}/files/{chat_id}/file.docx)
outlet() → Appends a labeled link to the first concrete current-chat file and,
           when enabled, the archive-download link.
```

The server's `PUBLIC_BASE_URL` is the browser-facing source of truth. Set a deployed proxied `/ocu` base without a trailing slash; the server rejects a configured trailing slash at startup. The filter requires the response's `X-Public-Base-URL` header, never substitutes its internal Valve, and keeps its token outside Valves and browser-visible payloads.

## Related

- [tools/README.md](../tools/README.md) — MCP client tool
- [SKILLS.md](../../docs/SKILLS.md) — all available skills
- [Main README](../../README.md#open-webui-integration) — full setup guide

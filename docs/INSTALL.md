# Installation Guide

This guide is for **self-hosting**. For the managed version (GitHub/Google sign-in, no Docker), see [CLOUD.md](CLOUD.md) or try [lab.widemoat.ai](https://lab.widemoat.ai) directly.

## Prerequisites

- **Docker Engine** 24+ with Docker Compose v2
- **8 GB RAM** minimum (16 GB recommended)
- **20 GB disk** (sandbox image is ~5 GB)

The fork's verified offline-release overlay has a narrower transport contract than
the upstream quick start below: local Docker only, linux/amd64 images, format2
inventory and a matching bundled source reader. Engine configuration digests and
manifest/index engine IDs are distinct; only archive-verified identities are
accepted. See the [qualified local Engine/Desktop store and export matrix](../deploy/production-like-test/NETWORK-HARDENING.md#qualified-local-image-identity-paths)
before selecting an engine. Remote daemons and Podman release transport are not
supported; identity-probe evidence is not production-image or LAN acceptance.


## Quick Start

```bash
git clone https://github.com/Wide-Moat/open-computer-use.git
cd open-computer-use
cp .env.example .env
# Edit .env — see the REQUIRED section at the top of .env.example.

# 1. Pre-flight: catch common misconfigurations before docker starts
./scripts/check-config.sh

# 2. Build and start Computer Use Server (~15 min first time)
docker compose up --build

# 3. Start Open WebUI (in another terminal)
docker compose -f docker-compose.webui.yml up --build
```

`scripts/check-config.sh` reports `[OK]` / `[WARN]` / `[ERR]` for each setting and exits 1 if anything is likely to break end-to-end (e.g. `PUBLIC_BASE_URL` left at the internal-DNS default, half-configured Vision group). WARNs are fine for local dev.

**Re-seeding Valves after editing `.env`.** `openwebui/init.sh` writes the shipped tool and filter code on every run, so an upgrade delivers new code. A marker file (`MARKER_FILE`, default `/app/backend/data/.computer-use-initialized`) gates only the first-init settings: the persistent `ORCHESTRATOR_URL` Valve and the other Valves, the tool's public grant, the filters' active and global toggles, and the model defaults. Later runs update only the code of an existing tool or filter, so admin UI edits to those settings are kept. Switch a filter off rather than deleting it: a later run creates a deleted tool or filter again, with its first-init settings. Every run signs in, so an admin password changed in the UI makes every run fail until it matches `ADMIN_PASSWORD` again. `OCU_INTERNAL_TOKEN` stays in the Open WebUI server environment and the tool and filter read it directly on every call; it is not a Valve and is never written to the persistent Valve payload.

The example `docker-compose.webui.yml` runs the stock upstream image and does **not** run `init.sh`, so restarting `open-webui` re-seeds nothing. Change the Valves in **Admin → Functions** and **Workspace → Tools**, or run `init.sh` yourself with `WEBUI_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ORCHESTRATOR_URL`, `MCP_API_KEY` and a writable `MARKER_FILE` set. It needs `python3` and curl 7.55 or later: it reads the admin token's header from a private file with `curl -H @file`, so no secret appears on a process's command line (#855). An older curl fails at the first authenticated request. Leave `OCU_ORG_PROMPT_FILTER` unset: `install` adds the company system prompt filter, which fails every chat unless Open WebUI has `/etc/ocu/prompts/system-prompt.md`, and any other value stops `init.sh`. The production-like deployment runs `init.sh` in its one-shot `open-webui-init` service; to re-run it there, follow [Re-running the initializer](../deploy/production-like-test/NETWORK-HARDENING.md#re-running-the-initializer-and-removing-the-wrapper-model-590).

`PUBLIC_BASE_URL` lives only on the `computer-use-server` container — it is **not** propagated into Open WebUI Valves. It must not end with `/`. If you change it in `.env`, restart the server container instead: `docker compose up -d --force-recreate computer-use-server`.

Open http://localhost:3000 — login with `admin@open-computer-use.dev` / `admin`.

## Configuration

Edit `.env` before starting. Key variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `OPENAI_API_KEY` | Yes | LLM API key (any OpenAI-compatible provider) |
| `OPENAI_API_BASE_URL` | No | Custom API URL (OpenRouter, local vLLM, etc.) |
| `OCU_INTERNAL_TOKEN` | Yes | Required service credential on both the Computer Use Server and Open WebUI. The tool and filter read it from the Open WebUI process environment on every call; the filter sends REST Bearer and MCP uses `X-OCU-Internal-Token`. It is not a Valve or model tool argument. |
| `MCP_API_KEY` | No | Optional second MCP Bearer credential, required only when configured on the Computer Use Server |
| `ANTHROPIC_AUTH_TOKEN` | No | For Claude Code sub-agent |
| `VISION_API_KEY` | No | For describe-image skill. Unset or empty: the skill is not listed in the system prompt, `/skill-list` or the `sub_agent` prompt |
| `CHAT_RESPONSE_MAX_TOOL_CALL_ITERATIONS`, `TOOL_RESULT_MAX_CHARS`, `TOOL_RESULT_PREVIEW_CHARS`, `ORCHESTRATOR_URL` | No | Settings on the **`open-webui` container** (not CU-server). Required for multi-step tasks, large tool results, and preview rendering. Full guide: [README.md → Required setup when embedding Open WebUI](../README.md#required-setup-when-embedding-open-webui-into-your-own-stack). |

See `.env.example` for the full list with defaults.

Routing Claude Code through a custom gateway (LiteLLM / Azure / Bedrock)? See [claude-code-gateway.md](claude-code-gateway.md) for the full recipe.

Want sub-agents to run on OpenAI Codex or OpenCode (with OpenRouter / qwen / DeepSeek / 75+ providers) instead of Claude? Flip `SUBAGENT_CLI=claude|codex|opencode` in `.env` — see [multi-cli.md](multi-cli.md) for the full guide and a worked OpenCode + qwen3-coder + OpenRouter recipe.

## Model Settings

After login, go to your model settings and set:

| Setting | Value | Why |
|---------|-------|-----|
| **Function Calling** | `Native` | Required for tools to work |
| **Stream Chat Response** | `On` | Real-time output |

`init.sh` sets both as defaults for every model (`DEFAULT_MODEL_PARAMS`). A model's own Advanced Params override them, so check those if a model behaves differently. No model needs a tool setting: the global filter attaches the Computer Use tool to every saved chat.

## Verification

```bash
# Server health
curl http://localhost:8081/health
# → {"status":"healthy"}

# Open WebUI
curl -s http://localhost:3000 | head -1
# → <!DOCTYPE html>

# Run project tests
./tests/test-no-corporate.sh
./tests/test-project-structure.sh
```

## Troubleshooting

### "Model not found" or tool calls fail
- Check **Function Calling** is `Native` for the model (see [Model Settings](#model-settings))
- Non-admin users see only models they may read. Nothing grants a model automatically: an administrator makes each LLM public in the admin panel's model settings, see [`docs/agent-platform-permissions.md`](https://github.com/DankerMu/open-webui/blob/main/docs/agent-platform-permissions.md) of the Open WebUI repository
- Verify `OPENAI_API_KEY` is correct: `curl -H "Authorization: Bearer $OPENAI_API_KEY" $OPENAI_API_BASE_URL/models`

### Container creation timeout
- First run downloads the sandbox image (~5 GB). Wait for `docker compose up --build` to finish.
- Check Docker has enough resources: `docker system info | grep Memory`

### Files not appearing in preview
- Verify `BASE_DATA_DIR` is the same path inside the server and at the Docker daemon
- Check: `curl http://localhost:8081/api/outputs/{chat_id}`

### Connection refused from Open WebUI
- Verify the Computer Use Server stack is up: `docker compose ps`
- Verify Open WebUI's `ORCHESTRATOR_URL` points at the service DNS URL `http://computer-use-server:8081`. The two compose stacks share the default Docker network because they share the project name (the parent directory `open-computer-use`), so `computer-use-server` resolves directly — no `host.docker.internal` / `extra_hosts` needed.
- If you override the Compose project name (`-p myproj`) or set a custom `container_name:` on the server, point `ORCHESTRATOR_URL` at the new internal hostname. Then re-seed Valves (see Re-seeding section above).
- Quick check from inside the `open-webui` container: `docker compose -f docker-compose.webui.yml exec open-webui curl -sf http://computer-use-server:8081/health`.

## Architecture

See [DOCKER.md](DOCKER.md) for detailed Docker architecture and [MCP.md](MCP.md) for the MCP protocol reference.

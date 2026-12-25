# Dynamic Per-User Skill Injection

System that fetches user-enabled skills and injects them into sandbox containers at runtime.

![Dynamic Skills Architecture](dynamic-skills.svg)

## How it works

1. **On chat start**, the server calls `skill_manager.get_user_skills(email)`
2. **Skill list** is fetched with 3-level fallback: memory cache (60s TTL) → WebUI registry → per-user disk cache → hardcoded defaults
3. **System prompt** gets `<available_skills>` XML block with skill names, descriptions, and paths
4. **User-uploaded skills** are downloaded as ZIP, cached locally, and bind-mounted into the container

Without Settings Wrapper, all 13 public skills are always enabled for everyone.

## Skill Categories

| Category | Storage | Mount Point | Source |
|----------|---------|-------------|--------|
| `public` | Baked in Docker image | `/mnt/skills/public/{name}/` | `skills/public/` |
| `example` | Baked in Docker image | `/mnt/skills/examples/{name}/` | `skills/examples/` |
| `user` | Host cache `generations/{generation}/{name}/` | `/mnt/skills/user/{name}/` | ZIP from the registry |

## Core Functions (skill_manager.py)

| Function | Purpose |
|----------|---------|
| `get_user_skills(email)` | Fetch enabled skills (async, 3-level fallback) |
| `get_user_skills_sync(email)` | Sync version (reads cache only, for Docker thread) |
| `ensure_skill_cached(skill)` | Download + extract user-uploaded ZIP |
| `build_available_skills_xml(skills)` | `<available_skills>` XML for system prompt; omits `describe-image` when `VISION_API_KEY` is unset or empty |
| `build_sub_agent_skills_text(skills)` | Skill list for sub-agent prompt and `/skill-list`; omits `describe-image` when `VISION_API_KEY` is unset or empty |
| `get_skill_mounts(skills)` | Docker volume mounts dict for user skills |

## API Endpoints

| Endpoint | Purpose |
|----------|---------|
| `GET /system-prompt?user_email=X&chat_id=Y` | Dynamic system prompt with user's skills |
| `GET /skill-mounts?user_email=X` | Docker volume mounts for user skills |
| `GET /skill-list?user_email=X` | Skills list for sub-agent prompt |

## Dynamic prompt manifest

The plain-text system prompt places `<!-- ocu-skill-list: escaped -->` on the
line immediately after the dynamic `<available_skills>` opening tag. The
server applies the existing 300-character limit to uploaded descriptions,
replaces each character forbidden by XML 1.0 with U+FFFD, then escapes each
name, description and location as XML text. Tags and entities in a description
remain literal data. The stored package and plain-text sub-agent list are
unchanged. The static template used without a user email has no marker.

## Agent package bindings

After injecting the prompt for a saved chat, the Computer Use filter checks
`__model__.info.meta.ocuSkills` only for agents with a nonblank string
`__model__.info.base_model_id`. A binding qualifies when the single marked
manifest in that prompt pairs its exact English name with
`/mnt/skills/user/{name}/SKILL.md`. A missing, unmarked, ambiguous or
malformed manifest supplies no bindings.

The last user message's explicit selections come first. Each remaining
eligible binding adds one reading instruction in binding order. Ordinary
models retain explicit selections even when they carry default metadata.
The instructions stay in the outgoing request. They do not modify the
cached prompt, personal choices or sandbox mounts.

## ZIP Cache

The registry advertises each upload with a generation (32 lowercase hexadecimal
characters) and ZIP SHA-256 (64 lowercase hexadecimal characters). OCU sends both
as `generation` and `zip_sha256` query parameters. It checks the bytes against
the digest before opening the archive. A rejected download is never retried by name.

The cache and Docker host roots share the relative path
`generations/{generation}/{name}`. The same key in `.manifest.json` records the
verified digest. Replacements refresh that directory in place for existing mounts.
Deleting and recreating a package gives it a different directory even if the ZIP
is identical. An offline reader can reuse only a verified cache for its own
listed generation. A successful empty configuration removes old entries.
Workers mark a refresh as pending on disk before contacting the registry.
While a newer request is in flight, prompt and list readers wait up to the
registry timeout. An unresolved refresh returns HTTP 503 with `Retry-After`
instead of caching a temporary empty answer. Sandbox creation and the final
mount check request a retry immediately if a refresh is still in flight.
This prevents creating a persistent container with missing uploads.

If a worker cannot save the new decision or exits during the request, older
grants stay unavailable until a later successful refresh. A network outage
clears only that request's pending marker so a verified prior decision can
still serve offline requests.

Upgrade the registry and orchestrator together. Stop old clients, clear unversioned
caches and recreate old sandboxes before resuming writes. Old name-only cache
records and user entries without a generation are ignored.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `MCP_TOKENS_URL` | _(empty)_ | Settings Wrapper URL |
| `MCP_TOKENS_API_KEY` | _(empty)_ | Internal API key |
| `SKILLS_CACHE_DIR` | `/data/skills-cache` | Container-internal cache path |
| `SKILLS_CACHE_HOST_PATH` | `/tmp/skills-cache` | Host path for Docker mounts |

## Verification

```bash
# Check system prompt (should list skills)
curl "http://localhost:8081/system-prompt?user_email=admin@open-computer-use.dev&chat_id=test" | head -50

# Check skill mounts
curl "http://localhost:8081/skill-mounts?user_email=admin@open-computer-use.dev"

# Check skill list
curl "http://localhost:8081/skill-list?user_email=admin@open-computer-use.dev"
```

## Related Docs

- [SKILLS.md](SKILLS.md) — reference for all built-in skills
- [SKILLS-USER-GUIDE.md](SKILLS-USER-GUIDE.md) — user guide for skills
- [settings-wrapper/README.md](../settings-wrapper/README.md) — mock skill registry API

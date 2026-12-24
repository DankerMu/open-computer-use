# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
"""
Skill Manager for docker-ai.

Fetches user-enabled skills from mcp-settings-wrapper, caches ZIP files,
generates <available_skills> XML for system prompt, and builds Docker mounts.
"""
import asyncio
import fcntl
import hashlib
import io
import json
import logging
import os
import posixpath
import re
import shutil
import stat
import tempfile
import time
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import aiohttp

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

MCP_TOKENS_URL = os.getenv("MCP_TOKENS_URL", "")
MCP_TOKENS_API_KEY = os.getenv("MCP_TOKENS_API_KEY", "")
SKILLS_CACHE_DIR = Path(os.getenv("SKILLS_CACHE_DIR", "/data/skills-cache"))
# Host path for Docker volume mounts (computer-use-orchestrator sees /data/skills-cache,
# but Docker daemon needs the real host path for mounting into user containers)
SKILLS_CACHE_HOST_PATH = Path(os.getenv("SKILLS_CACHE_HOST_PATH", "/tmp/skills-cache"))
MANIFEST_PATH = SKILLS_CACHE_DIR / ".manifest.json"
USER_CONFIGS_DIR = SKILLS_CACHE_DIR / "_user_configs"

# Cache TTLs
MEMORY_CACHE_TTL = 60       # seconds — in-memory cache for user skill lists
API_TIMEOUT = 5             # seconds — HTTP timeout for API calls
ZIP_DOWNLOAD_TIMEOUT = 30   # seconds — HTTP timeout for ZIP download
MAX_ZIP_SIZE = 50 * 1024 * 1024  # 50 MB — max ZIP download size
# Extraction limits; match the WebUI skill upload validator (ocu-uploaded-skills).
MAX_ZIP_ENTRIES = 2000
MAX_UNZIPPED_SIZE = 200 * 1024 * 1024  # 200 MB — stops decompression bombs
# Only methods whose zipfile read is output-bounded (open-webui#762): bzip2 and lzma
# inflate a whole block per read, so MAX_UNZIPPED_SIZE would count after the memory is gone.
ZIP_METHODS = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
SKILL_NAME_RE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]*")

# ---------------------------------------------------------------------------
# Data model
# ---------------------------------------------------------------------------

@dataclass
class SkillInfo:
    name: str
    description: str
    category: str           # "public", "example", "user"
    skill_path: Optional[str] = None   # e.g. "public/pdf" for native
    zip_sha256: Optional[str] = None   # for user-uploaded skills
    host_path: Optional[str] = None    # resolved cache path in the orchestrator
    generation: Optional[str] = None
    offline_sha256: Optional[str] = None  # verified fallback only after a transport failure

    @property
    def location(self) -> str:
        """Path inside the container."""
        if self.category == "user":
            return f"/mnt/skills/user/{self.name}/SKILL.md"
        elif self.skill_path:
            return f"/mnt/skills/{self.skill_path}/SKILL.md"
        else:
            return f"/mnt/skills/public/{self.name}/SKILL.md"


# ---------------------------------------------------------------------------
# English descriptions for native skills (for system prompt)
# Taken from the current hardcoded system_prompt.py block.
# ---------------------------------------------------------------------------

NATIVE_PROMPT_DESCRIPTIONS: dict[str, str] = {
    "docx": (
        "Comprehensive document creation, editing, and analysis with support for "
        "tracked changes, comments, formatting preservation, and text extraction. "
        "When You needs to work with professional documents (.docx files) for: "
        "(1) Creating new documents, (2) Modifying or editing content, "
        "(3) Working with tracked changes, (4) Adding comments, or any other document tasks"
    ),
    "pdf": (
        "Comprehensive PDF manipulation toolkit for extracting text and tables, "
        "creating new PDFs, merging/splitting documents, and handling forms. "
        "When You needs to fill in a PDF form or programmatically process, generate, "
        "or analyze PDF documents at scale."
    ),
    "pptx": (
        "Presentation creation, editing, and analysis. When You needs to work with "
        "presentations (.pptx files) for: (1) Creating new presentations, "
        "(2) Modifying or editing content, (3) Working with layouts, "
        "(4) Adding comments or speaker notes, or any other presentation tasks"
    ),
    "xlsx": (
        "Comprehensive spreadsheet creation, editing, and analysis with support for "
        "formulas, formatting, data analysis, and visualization. When You needs to "
        "work with spreadsheets (.xlsx, .xlsm, .csv, .tsv, etc) for: "
        "(1) Creating new spreadsheets with formulas and formatting, "
        "(2) Reading or analyzing data, (3) Modify existing spreadsheets while "
        "preserving formulas, (4) Data analysis and visualization in spreadsheets, "
        "or (5) Recalculating formulas"
    ),
    "skill-creator": (
        "Guide for creating effective skills. This skill should be used when users "
        "want to create a new skill (or update an existing skill) that extends You's "
        "capabilities with specialized knowledge, workflows, or tool integrations."
    ),
    "gitlab-explorer": (
        "Explore GitLab repositories using glab CLI and git commands. Use when user "
        "asks to: clone repositories, search projects or code in GitLab, view merge "
        "requests, explore project structure, check CI/CD pipelines, work with "
        "issues, or analyze git history. IMPORTANT: Always run authentication check "
        "script first before any GitLab operation."
    ),
    "sub-agent": (
        "COSTLY: Spawns a separate Claude CLI session (high API usage). "
        "Use ONLY for complex CODE tasks requiring 10+ iterative tool calls: "
        "multi-file refactoring with test loops, code review with fixes across "
        "many files, iterative test-fix cycles. "
        "Do NOT use for: presentations, research, documentation, simple edits, Git ops."
    ),
    "describe-image": (
        "Describe images (charts, diagrams, tables, screenshots) using Vision AI. "
        "Use as fallback when you cannot read an image file directly."
    ),
    "playwright-cli": (
        "Automates browser interactions for web testing, form filling, screenshots, "
        "and data extraction. Use when the user needs to navigate websites, interact "
        "with web pages, fill forms, take screenshots, test web applications, "
        "or extract information from web pages."
    ),
    # Listed only for requests with the video feature (see video_skills()).
    "remotion": (
        "Make videos with Remotion (React) in the sandbox, including voiceover "
        "and 3D scenes, rendered offline to MP4 in /mnt/user-data/files/. "
        "Read this SKILL.md first, before writing any composition or running "
        "any Remotion command. Use when the user asks for a video, animation "
        "or motion graphics."
    ),
    # Example skills
    "algorithmic-art": (
        "Create algorithmic art with p5.js using generative randomness and "
        "interactive parameter tuning. Generative art, flow fields, particle systems."
    ),
    "artifacts-builder": (
        "Toolkit for building complex multi-component HTML artifacts using modern "
        "frontend technologies (React, Tailwind CSS, shadcn/ui)."
    ),
    "brand-guidelines": (
        "Apply official brand colors and typography to artifacts. Use when brand "
        "colors, style guidelines, visual design, or corporate standards are needed."
    ),
    "canvas-design": (
        "Create beautiful visual works in .png and .pdf formats using design "
        "philosophy. For posters, illustrations, design, and other static visuals."
    ),
    "internal-comms": (
        "Resources for writing internal communications: status reports, leadership "
        "updates, newsletters, FAQs, incident reports, project updates."
    ),
    "mcp-builder": (
        "Guide for building MCP servers (Model Context Protocol) that let LLMs "
        "interact with external services. Python (FastMCP) or Node/TypeScript (MCP SDK)."
    ),
    "single-cell-rna-qc": (
        "Quality control for single-cell RNA-seq data (.h5ad or .h5 files) "
        "following scverse best practices with MAD filtering and result visualization."
    ),
    "slack-gif-creator": (
        "Tools for creating animated GIFs optimized for Slack. "
        "Size constraints, validation, and animation concepts."
    ),
    "theme-factory": (
        "Toolkit for styling artifacts. 10 ready-made themes with colors and "
        "fonts for slides, documents, reports, HTML landing pages. "
        "Can generate new themes on the fly."
    ),
    "frontend-design": (
        "Create distinctive, production-grade frontend interfaces with high design quality. "
        "Use when building web components, pages, dashboards, React components, HTML/CSS layouts, "
        "or styling/beautifying any web UI. Avoids generic AI aesthetics."
    ),
    "doc-coauthoring": (
        "Structured 3-stage workflow for co-authoring documents: context gathering, "
        "section-by-section refinement with brainstorming, and reader testing via sub-agent. "
        "Use for specs, PRDs, RFCs, proposals, technical documentation."
    ),
    "webapp-testing": (
        "Toolkit for testing local web applications using Playwright. "
        "Verify frontend functionality, debug UI, capture screenshots, view browser logs. "
        "Includes helper scripts for server lifecycle management."
    ),
    "test-driven-development": (
        "TDD workflow: write test first, watch it fail, write minimal code to pass. "
        "Use for any feature or bugfix. Enforces discipline — no production code "
        "without a failing test first."
    ),
    "writing-skills": (
        "TDD-based methodology for writing Claude Code skills. "
        "Test with sub-agents, find gaps, refine. Meta-skill for skill creation."
    ),
    "copy-editing": (
        "Seven-sweep copy editing framework: clarity, flow, power, proof, voice, "
        "conversion, consistency. Systematic improvement of marketing and business copy."
    ),
    "social-content": (
        "Social media content creation for LinkedIn, Twitter/X, Instagram. "
        "Content calendars, repurposing, engagement optimization."
    ),
    "product-marketing-context": (
        "Create product marketing context document: positioning, ICP, messaging, "
        "brand voice. Foundation for other marketing skills."
    ),
}

# Default public skills (fallback when API is unavailable)
DEFAULT_PUBLIC_SKILLS = [
    "docx", "pdf", "pptx", "xlsx",
    "skill-creator", "gitlab-explorer",
    "sub-agent", "describe-image", "playwright-cli",
    "frontend-design", "doc-coauthoring", "webapp-testing",
    "test-driven-development",
]

# ---------------------------------------------------------------------------
# In-memory cache
# ---------------------------------------------------------------------------

_memory_cache: dict[str, tuple[float, list[SkillInfo]]] = {}
_email_locks: dict[str, asyncio.Lock] = {}


def _get_lock(email: str) -> asyncio.Lock:
    """Get or create an asyncio.Lock for the given email."""
    if email not in _email_locks:
        _email_locks[email] = asyncio.Lock()
    return _email_locks[email]


# ---------------------------------------------------------------------------
# Disk cache helpers
# ---------------------------------------------------------------------------

def _valid_skill(skill: SkillInfo) -> bool:
    name = skill.name
    if not (isinstance(name, str) and SKILL_NAME_RE.fullmatch(name) and ".." not in name):
        return False
    if skill.category != "user":
        return skill.category in ("public", "example")
    return (isinstance(skill.generation, str) and re.fullmatch(r"[a-f0-9]{32}", skill.generation) is not None
            and isinstance(skill.zip_sha256, str) and re.fullmatch(r"[a-f0-9]{64}", skill.zip_sha256) is not None)


def _cache_key(skill: SkillInfo) -> str:
    return f"generations/{skill.generation}/{skill.name}"


def _write_json(path: Path, data: dict) -> None:
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as temp:
        try:
            json.dump(data, temp)
            temp.close()
            os.replace(temp.name, path)
        finally:
            Path(temp.name).unlink(missing_ok=True)


@contextmanager
def _cache_index():
    # Both orchestrator workers share this directory. Lock its stable inode, never the
    # atomically replaced index. Do not hold the lock during a download or extraction.
    fd = os.open(SKILLS_CACHE_DIR, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            index = json.loads(MANIFEST_PATH.read_text()) if MANIFEST_PATH.exists() else {}
        except ValueError as exc:
            logger.warning(f"[SKILLS] Cannot read manifest: {exc}")
            index = {}
        yield index if isinstance(index, dict) else {}
    finally:
        os.close(fd)


def _safe_directory(path: Path) -> bool:
    # A pre-upgrade package named "generations" might still be mounted by an old reader.
    return not (path.parent.parent / "SKILL.md").exists() and not any(
        part.is_symlink() for part in (path.parent.parent, path.parent, path, path / "SKILL.md")
    )


def _verified_digest(index: dict, key: str) -> Optional[str]:
    path = SKILLS_CACHE_DIR / key
    record = index.get(key)
    digest = record.get("sha256") if isinstance(record, dict) else None
    if (isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest)
            and _safe_directory(path) and (path / "SKILL.md").is_file()):
        return digest
    return None


def _publish_cache(stage: Path, key: str, digest: str, previous: Optional[str]) -> None:
    path = SKILLS_CACHE_DIR / key
    if not (stage / "SKILL.md").is_file() or not _safe_directory(path):
        raise ValueError("Missing SKILL.md or unsafe generation directory")
    with _cache_index() as index:
        current = _verified_digest(index, key)
        if current == digest:
            return
        if current != previous:
            raise ValueError("A newer refresh already updated this generation")
        path.mkdir(parents=True, exist_ok=True)
        # Keep the bind-mounted directory inode. Remove the old record before moving
        # files so even an interrupted replacement cannot certify a partial directory.
        previous_record = index.pop(key, None)
        with tempfile.TemporaryDirectory(dir=SKILLS_CACHE_DIR) as saved:
            if previous_record:
                _write_json(MANIFEST_PATH, index)
            moved = []
            try:
                for source in (path, stage):
                    target = Path(saved) if source == path else path
                    for item in list(source.iterdir()):
                        moved.append((item.rename(target / item.name), item))
                index[key] = {"sha256": digest, "cached_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
                _write_json(MANIFEST_PATH, index)
            except Exception:
                for source, target in reversed(moved):
                    source.rename(target)
                if previous_record:
                    index[key] = previous_record
                    _write_json(MANIFEST_PATH, index)
                raise


def _save_user_config_cache(email: str, data: dict) -> None:
    """Save user config response to disk for fallback."""
    try:
        USER_CONFIGS_DIR.mkdir(parents=True, exist_ok=True)
        email_hash = hashlib.md5(email.encode()).hexdigest()
        path = USER_CONFIGS_DIR / f"{email_hash}.json"
        try:
            _write_json(path, data)
        except OSError:
            # A successful empty list must invalidate a previous offline grant.
            path.unlink(missing_ok=True)
            raise
    except Exception as e:
        logger.warning(f"[SKILLS] Failed to save user config cache: {e}")


def _load_user_config_cache(email: str) -> Optional[dict]:
    """Load user config from disk cache."""
    try:
        email_hash = hashlib.md5(email.encode()).hexdigest()
        path = USER_CONFIGS_DIR / f"{email_hash}.json"
        if path.exists():
            data = json.loads(path.read_text())
            if isinstance(data, dict) and data.get("email") == email:
                return data
    except Exception as e:
        logger.warning(f"[SKILLS] Failed to load user config cache: {e}")
    return None


# ---------------------------------------------------------------------------
# API client
# ---------------------------------------------------------------------------

async def _fetch_user_config(email: str) -> Optional[dict]:
    """Only registry unavailability permits fallback to the last user configuration."""
    if not MCP_TOKENS_API_KEY:
        logger.warning("[SKILLS] MCP_TOKENS_API_KEY not configured")
        return None

    url = f"{MCP_TOKENS_URL}/api/internal/user-config/{email}"
    headers = {"X-Internal-Api-Key": MCP_TOKENS_API_KEY}

    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(
                url, headers=headers, allow_redirects=False,
                timeout=aiohttp.ClientTimeout(total=API_TIMEOUT)
            ) as resp:
                if resp.status >= 500:
                    logger.warning(f"[SKILLS] API returned {resp.status} for {email}")
                    return None
                data = await resp.json() if resp.status == 200 else None
    except (asyncio.TimeoutError, aiohttp.ClientConnectionError):
        logger.warning(f"[SKILLS] Offline fetching config for {email}")
        return None
    except (aiohttp.ClientError, ValueError) as exc:
        logger.warning(f"[SKILLS] Invalid configuration response: {exc}")
        data = None
    if not isinstance(data, dict) or data.get("email") != email or not isinstance(data.get("enabled_skills"), list):
        data = {"email": email, "enabled_skills": []}
    _save_user_config_cache(email, data)
    return data


async def _download_skill_zip(skill: SkillInfo) -> Optional[bytes]:
    """None means offline. A refused or unusable response cannot trigger stale fallback."""
    if skill.category != "user" or not _valid_skill(skill):
        return b""
    name = skill.name
    if not MCP_TOKENS_API_KEY:
        return None

    url = f"{MCP_TOKENS_URL}/api/internal/skills/{name}/download"
    headers = {"X-Internal-Api-Key": MCP_TOKENS_API_KEY}

    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(
                url, headers=headers, allow_redirects=False,
                params={"generation": skill.generation, "zip_sha256": skill.zip_sha256},
                timeout=aiohttp.ClientTimeout(total=ZIP_DOWNLOAD_TIMEOUT)
            ) as resp:
                if resp.status != 200:
                    logger.warning(f"[SKILLS] Download {name}: HTTP {resp.status}")
                    return b""

                content_type = resp.headers.get("Content-Type", "")
                if "application/json" in content_type:
                    # Native skill — already on filesystem
                    return b""

                # Read ZIP with size limit
                data = bytearray()
                async for chunk in resp.content.iter_chunked(8192):
                    data.extend(chunk)
                    if len(data) > MAX_ZIP_SIZE:
                        logger.warning(f"[SKILLS] ZIP too large for {name}, aborting")
                        return b""

                return bytes(data)
    except (asyncio.TimeoutError, aiohttp.ClientConnectionError):
        logger.warning(f"[SKILLS] Offline downloading ZIP for {name}")
    except Exception as e:
        logger.warning(f"[SKILLS] Error downloading ZIP {name}: {e}")
        return b""
    return None


# ---------------------------------------------------------------------------
# ZIP cache management
# ---------------------------------------------------------------------------

def _check_zip_entries(infos: list[zipfile.ZipInfo]) -> None:
    """Raise ValueError unless every raw entry is safe to extract (before any write)."""
    if len(infos) > MAX_ZIP_ENTRIES:
        raise ValueError(f"{len(infos)} entries, limit {MAX_ZIP_ENTRIES}")
    if sum(info.file_size for info in infos) > MAX_UNZIPPED_SIZE:
        raise ValueError(f"declared size over {MAX_UNZIPPED_SIZE} bytes")
    for info in infos:
        name = info.filename
        if posixpath.isabs(name) or ".." in name.split("/") or "\\" in name:
            raise ValueError(f"unsafe entry path {name!r}")
        if info.compress_type not in ZIP_METHODS:
            method = zipfile.compressor_names.get(info.compress_type, info.compress_type)
            raise ValueError(f"entry {name!r} uses compression method {method}; only stored and deflate")
        # No type bits (writestr, Windows tools) counts as a regular file.
        file_type = stat.S_IFMT(info.external_attr >> 16)
        if file_type not in (0, stat.S_IFREG, stat.S_IFDIR):
            raise ValueError(f"entry {name!r} is not a regular file or directory")


async def ensure_skill_cached(skill: SkillInfo) -> Optional[str]:
    """Verify the ZIP before extraction and preserve the generation directory for bind mounts."""
    skill.host_path = skill.offline_sha256 = None
    tmp_dir = None
    if skill.category != "user" or not _valid_skill(skill):
        return None
    key = _cache_key(skill)
    cache_dir = SKILLS_CACHE_DIR / key
    try:
        SKILLS_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        with _cache_index() as index:
            previous = _verified_digest(index, key)
        if previous == skill.zip_sha256:
            skill.host_path = str(cache_dir)
            return skill.host_path
        zip_data = await _download_skill_zip(skill)
        if zip_data is None and previous:
            with _cache_index() as index:
                skill.offline_sha256 = _verified_digest(index, key)
            if skill.offline_sha256:
                skill.host_path = str(cache_dir)
                return skill.host_path
        if not zip_data or hashlib.sha256(zip_data).hexdigest() != skill.zip_sha256:
            return None

        tmp_dir = tempfile.mkdtemp(dir=SKILLS_CACHE_DIR, prefix=f".{skill.name}-")

        with zipfile.ZipFile(io.BytesIO(zip_data)) as zf:
            _check_zip_entries(zf.infolist())
            root = os.path.realpath(tmp_dir)
            unzipped = 0

            # Detect if ZIP has a top-level directory wrapper
            names = zf.namelist()
            prefix = ""
            if names and all(n.startswith(names[0].split("/")[0] + "/") for n in names if n):
                prefix = names[0].split("/")[0] + "/"

            for member in zf.infolist():
                if member.is_dir():
                    continue
                # Strip prefix if present
                rel_path = member.filename
                if prefix and rel_path.startswith(prefix):
                    rel_path = rel_path[len(prefix):]
                if not rel_path:
                    continue

                target = os.path.join(root, rel_path)
                if not os.path.realpath(target).startswith(root + os.sep):
                    raise ValueError(f"entry {member.filename!r} escapes the cache")
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with zf.open(member) as src, open(target, "wb") as f:
                    while chunk := src.read(1024 * 1024):
                        unzipped += len(chunk)
                        if unzipped > MAX_UNZIPPED_SIZE:
                            raise ValueError(f"unzipped size over {MAX_UNZIPPED_SIZE} bytes")
                        f.write(chunk)

        # Make files world-readable (container user is non-root)
        os.chmod(tmp_dir, 0o755)
        for root, dirs, files in os.walk(tmp_dir):
            for d in dirs:
                os.chmod(os.path.join(root, d), 0o755)
            for f in files:
                os.chmod(os.path.join(root, f), 0o644)

        _publish_cache(Path(tmp_dir), key, skill.zip_sha256, previous)
        skill.host_path = str(cache_dir)
        logger.info(f"[SKILLS] Cached {skill.name} at {cache_dir}")
        return str(cache_dir)

    except Exception as e:
        logger.error(f"[SKILLS] Error extracting ZIP for {skill.name}: {e}")
        return None
    finally:
        if tmp_dir is not None:
            shutil.rmtree(tmp_dir, ignore_errors=True)


# ---------------------------------------------------------------------------
# Main entry points
# ---------------------------------------------------------------------------

def _build_default_skills() -> list[SkillInfo]:
    """Build default public skills list (fallback)."""
    return [
        SkillInfo(
            name=name,
            description=NATIVE_PROMPT_DESCRIPTIONS.get(name, ""),
            category="public",
            skill_path=f"public/{name}",
        )
        for name in DEFAULT_PUBLIC_SKILLS
    ]


def _parse_api_skills(enabled_skills: list[dict]) -> list[SkillInfo]:
    """Parse API response into SkillInfo list, ensuring default public skills are always present."""
    result = []
    seen_names = set()
    for s in enabled_skills if isinstance(enabled_skills, list) else []:
        if not isinstance(s, dict) or not isinstance(s.get("description", ""), str):
            continue
        skill = SkillInfo(
            name=s.get("name"), description=s.get("description", ""),
            category=s.get("category", "user"), skill_path=s.get("skill_path"),
            zip_sha256=s.get("zip_sha256"), generation=s.get("generation"),
        )
        if _valid_skill(skill) and skill.name not in seen_names:
            result.append(skill)
            seen_names.add(skill.name)

    result.extend(skill for skill in _build_default_skills() if skill.name not in seen_names)
    return result


async def get_user_skills(email: Optional[str]) -> list[SkillInfo]:
    """Prefer a current registry result, including an empty list, over offline data."""
    if not email:
        return _build_default_skills()

    async with _get_lock(email):
        cached = _memory_cache.get(email)
        if cached and time.time() - cached[0] < MEMORY_CACHE_TTL:
            return [s for s in cached[1] if _valid_skill(s)]

        data = await _fetch_user_config(email)
        if data is None:
            data = _load_user_config_cache(email)
        skills = _parse_api_skills(data.get("enabled_skills")) if data else _build_default_skills()
        _memory_cache[email] = (time.time(), skills)
        return skills


def video_skills(skills: list[SkillInfo]) -> list[SkillInfo]:
    """
    Skills for a request with the video feature: `skills` plus `remotion`.

    Always a new list. `skills` may be the in-memory cache entry that every
    other request for the user reads, so it is never appended to.
    """
    if any(skill.name == "remotion" for skill in skills):
        return list(skills)
    return [
        *skills,
        SkillInfo(
            name="remotion",
            description=NATIVE_PROMPT_DESCRIPTIONS["remotion"],
            category="public",
            skill_path="public/remotion",
        ),
    ]


def get_user_skills_sync(email: Optional[str]) -> list[SkillInfo]:
    """
    Synchronous version — reads only from cache, no API calls.

    Used by _create_container() which runs in asyncio.to_thread.
    """
    if not email:
        return _build_default_skills()

    # In-memory cache
    cached = _memory_cache.get(email)
    if cached:
        return [s for s in cached[1] if _valid_skill(s)]

    # Disk cache
    disk_data = _load_user_config_cache(email)
    if disk_data and "enabled_skills" in disk_data:
        return _parse_api_skills(disk_data["enabled_skills"])

    return _build_default_skills()


# ---------------------------------------------------------------------------
# XML generation for system prompt
# ---------------------------------------------------------------------------

MAX_DESCRIPTION_LEN = 300


def _get_skill_description(skill: SkillInfo) -> str:
    """Get English description for system prompt (native skills use hardcoded)."""
    desc = NATIVE_PROMPT_DESCRIPTIONS.get(skill.name)
    if desc:
        return desc
    # User-uploaded: use description from API, truncate if needed
    desc = skill.description
    if len(desc) > MAX_DESCRIPTION_LEN:
        desc = desc[:MAX_DESCRIPTION_LEN - 3] + "..."
    return desc


def vision_configured() -> bool:
    """
    Whether the orchestrator has a Vision API key, so `describe-image` can work.

    Read at call time: docker_manager imports this module at import time.
    """
    import docker_manager

    return bool(docker_manager.VISION_API_KEY)


def listed_skills(skills: list[SkillInfo]) -> list[SkillInfo]:
    """
    Skills to list to the model: `describe-image` only when Vision is configured.

    Always a new list; `skills` may be the in-memory cache entry, see video_skills.
    """
    vision = vision_configured()
    return [s for s in skills if _valid_skill(s) and (vision or s.name != "describe-image")]


def build_available_skills_xml(skills: list[SkillInfo]) -> str:
    """
    Generate <available_skills> XML block for system prompt.

    Format matches the existing hardcoded block in system_prompt.py.
    """
    lines = ["<available_skills>"]
    for skill in listed_skills(skills):
        desc = _get_skill_description(skill)
        lines.append("<skill>")
        lines.append(f"<name>\n{skill.name}\n</name>")
        lines.append(f"<description>\n{desc}\n</description>")
        lines.append(f"<location>\n{skill.location}\n</location>")
        lines.append("</skill>")
        lines.append("")
    lines.append("</available_skills>")
    return "\n".join(lines)


def build_sub_agent_skills_text(skills: list[SkillInfo]) -> str:
    """
    Build skills list text for sub-agent system prompt.

    Format: "- skill-name: location - Short description"
    """
    lines = []
    for skill in listed_skills(skills):
        desc = _get_skill_description(skill)
        # Truncate for sub-agent (shorter)
        if len(desc) > 120:
            desc = desc[:117] + "..."
        lines.append(f"- {skill.name}: {skill.location} - {desc}")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Docker mounts for user skills
# ---------------------------------------------------------------------------

def get_skill_mounts(skills: list[SkillInfo]) -> dict:
    """
    Build Docker volume mounts for user-uploaded skills.

    Uses SKILLS_CACHE_HOST_PATH (not SKILLS_CACHE_DIR) because Docker daemon
    runs on the host and needs host paths, while computer-use-orchestrator sees /data/skills-cache.

    Returns dict compatible with docker-py volumes parameter:
    {host_path: {"bind": container_path, "mode": "ro"}}
    """
    mounts = {}
    if not SKILLS_CACHE_DIR.is_dir():
        return mounts
    with _cache_index() as index:
        for skill in skills:
            if skill.category != "user" or not _valid_skill(skill):
                continue
            key = _cache_key(skill)
            digest = _verified_digest(index, key)
            if digest and digest in (skill.zip_sha256, skill.offline_sha256):
                mounts[str(SKILLS_CACHE_HOST_PATH / key)] = {"bind": f"/mnt/skills/user/{skill.name}", "mode": "ro"}
    return mounts

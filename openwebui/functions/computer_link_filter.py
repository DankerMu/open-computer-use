# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
"""
title: Computer Use Filter
author: Open Computer Use Contributors
version: 5.3.0
required_open_webui_version: 0.5.17
description: Attaches the Computer Use tool to every saved chat and authenticated HTTP-fetches the Computer Use system prompt from the internal orchestrator, with an LRU cache for transient failures. outlet() decorates assistant messages with a concrete-file preview link and optional archive link.

This filter works in conjunction with Computer Use Tools (computer_use_tools.py).

FUNCTIONALITY:
- inlet() and outlet() are coroutines, which Open WebUI awaits. The /system-prompt
  HTTP exchange runs in a worker thread (asyncio.to_thread), so it never blocks
  Open WebUI's event loop, and a request OCU makes back into Open WebUI during the
  fetch is served. The prompt cache is read and written only on the event loop; a
  fetch that completes after the cache was cleared is returned but not cached, and
  it neither clears the cache nor falls back to an older entry.
- inlet(): For every saved chat (a UUID chat_id; channel, temporary and local chats
  are excluded), adds the "ai_computer_use" tool to the request after any tools the
  user selected, whatever the model. Then, unless INJECT_SYSTEM_PROMPT is off, fetches the
  fully-baked system prompt from the orchestrator's /system-prompt endpoint using the
  process OCU_INTERNAL_TOKEN as Bearer authentication. It derives user_email only from
  injected __user__, requires the X-Public-Base-URL response header, and caches that
  header with the prompt per chat/user/feature set and current credential/orchestrator
  authority. A request is video-enabled when its __metadata__["filter_ids"] selects
  the video_production_filter switch and that id is among __model__["filters"], which
  Open WebUI fills only from active toggle filters; such a request asks for the
  remotion skill with the X-OCU-Features: video header.
  Transient transport failures may use a stale same-authority cache entry; missing
  credentials, authorization failures, redirects, and missing public metadata skip
  injection.
  Once the prompt is injected, each `/` uploaded-skill marker <$ocu--{name}|{label}>
  in a user message (string content or text parts) becomes {label}. For every
  distinct {name} in the last user message, one sentence telling the model to read
  that skill's SKILL.md in <available_skills> is appended to the system message.
  An agent can also bind uploaded skills by name in info.meta.ocuSkills.
  Only exact user packages in the injected dynamic manifest qualify. Manual
  selections take precedence, and instructions never enter the prompt cache.
  A marker outside the grammar stays verbatim; when injection is skipped, every
  marker stays raw for Open WebUI's native mention stripping.
- outlet(): Decorates assistant messages only when they contain a concrete file URL for
  the current chat under the public base cached for any entry of that chat.
  PREVIEW_MODE="button" appends one markdown link to the first matching file URL;
  ARCHIVE_BUTTON="on" appends the current-chat archive link. Both decorations are
  idempotent.

Security:
- OCU_INTERNAL_TOKEN is read from the Open WebUI process environment at request time.
  It is not a Valve, browser payload field, result, or log value.
- Redirects are rejected by the filter before a Bearer credential can leave the
  configured orchestrator origin.

    VALVES:
        ORCHESTRATOR_URL (str, default "http://computer-use-server:8081"):
            Internal URL of the Computer Use orchestrator — must be reachable
            from inside the Open WebUI container (server→server fetch for
            /system-prompt). Never appears in browser-facing URLs. The default
            works out of the box with the reference docker-compose stack (both
            services on the same Docker network, service DNS resolves the name).
            For production deploys, point this at the internal hostname / k8s
            service DNS of the orchestrator.
            The browser-facing URL for preview/archive links is owned by the
            server (PUBLIC_BASE_URL env) and returned via the X-Public-Base-URL
            response header on /system-prompt.
        INJECT_SYSTEM_PROMPT (bool, default True):
            If False, inlet() skips system-prompt injection entirely (useful when
            another filter owns the prompt). The tool is still attached.
        PREVIEW_MODE (Literal["button","off"], default "button"):
            Whether to append a markdown [{PREVIEW_BUTTON_TEXT}]({public}/files/{chat_id}/{file})
            link for the first current-chat concrete file URL. "off" emits no preview
            link.
        ARCHIVE_BUTTON (Literal["on","off"], default "on"):
            Append a markdown [{ARCHIVE_BUTTON_TEXT}]({public}/files/{chat_id}/archive)
            link when a current-chat concrete file URL is present.
        PREVIEW_BUTTON_TEXT (str, default "🖥️ Open preview"):
            Label for the preview-button markdown link.
        ARCHIVE_BUTTON_TEXT (str, default "📦 Download all files as archive"):
            Label for the archive-download markdown link.
"""

import asyncio
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import OrderedDict
from typing import Literal, Optional

from pydantic import BaseModel, Field


# All known Open WebUI template variables
# https://docs.openwebui.com/features/workspace/prompts/
OPENWEBUI_TEMPLATE_VARS = [
    "CURRENT_DATE", "CURRENT_DATETIME", "CURRENT_TIME",
    "CURRENT_TIMEZONE", "CURRENT_WEEKDAY",
    "USER_NAME", "USER_LANGUAGE", "USER_LOCATION",
    "CLIPBOARD",
]

# Pattern: {{ VAR }} or {{VAR}} (with/without spaces, Jinja2-style)
TEMPLATE_PATTERN = r"^.*\{\{\s*(?:" + "|".join(OPENWEBUI_TEMPLATE_VARS) + r")\s*\}\}.*$"

# Cache TTL and size (module-level so tests can patch them)
_PROMPT_TTL_SECONDS = 300
_PROMPT_CACHE_MAX_SIZE = 100

# Id of the video switch (video_production_filter.py) as the init scripts install
# it. Open WebUI loads each function on its own, so this file cannot import it.
VIDEO_FILTER_ID = "video_production_filter"

# Saved Open WebUI chats have UUID ids. Channel replies ("channel:<id>") and
# temporary or local chats ("temporary:<id>", "local:<id>") have no workspace.
_SAVED_CHAT_ID_RE = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE
)

# The `/` menu's uploaded-skill marker <$ocu--{name}|{label}>. The name class is
# the WebUI upload-name rule, so only a grammar-checked name can reach the system
# message. The label excludes `<` as well as `>`: every match attempt stops at the
# next `<`, which keeps the scan linear on unterminated markers. A label holding
# `<` is left to native mention stripping, whose label class is `[^>]*`.
_SKILL_NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
_SKILL_MARKER_RE = re.compile(rf"<\$ocu--({_SKILL_NAME.pattern})\|([^<>]*)>")
_MANIFEST_MARKER = "<!-- ocu-skill-list: escaped -->"
_BINDING_SENTENCE = "The agent binds skill `{name}`. Read its `SKILL.md` in `<available_skills>` before starting."
_SKILL_SENTENCE = "用户通过 / 指定使用 skill `{name}`，先阅读 `<available_skills>` 中它的 `SKILL.md` 再动手"


def _saved_chat_id(chat_id: object) -> bool:
    """True only for a saved chat's id, the only kind with a Computer Use workspace."""
    return isinstance(chat_id, str) and _SAVED_CHAT_ID_RE.fullmatch(chat_id) is not None


def _prompt_features(metadata: Optional[dict], model: Optional[dict]) -> str:
    """Return the X-OCU-Features value for this request ("" for none).

    The switch counts only when the user selected it and the model lists it among
    its toggle filters, so an admin who deactivates the filter turns video off even
    for a client that keeps sending the id.
    """
    selected = metadata.get("filter_ids") if isinstance(metadata, dict) else None
    if not isinstance(selected, (list, tuple)) or VIDEO_FILTER_ID not in selected:
        return ""
    filters = model.get("filters") if isinstance(model, dict) else None
    if not isinstance(filters, (list, tuple)):
        return ""
    active = any(
        isinstance(item, dict) and item.get("id") == VIDEO_FILTER_ID for item in filters
    )
    return "video" if active else ""


def _rewrite_skill_markers(messages: list) -> list[str]:
    """Replace each skill marker in user messages with its label, in place.

    Returns the distinct skill names of the last user message, in order.
    """
    names: list[str] = []

    def to_label(match: re.Match) -> str:
        names.append(match.group(1))
        return match.group(2)

    for message in messages:
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, str):
            slots = [(message, "content")]
        elif isinstance(content, list):
            slots = [
                (part, "text")
                for part in content
                if isinstance(part, dict)
                and part.get("type") == "text"
                and isinstance(part.get("text"), str)
            ]
        else:
            slots = []
        names.clear()
        for holder, key in slots:
            holder[key] = _SKILL_MARKER_RE.sub(to_label, holder[key])
    return list(dict.fromkeys(names))


def _manifest_field(field: ET.Element) -> str:
    """Only remove the paired line breaks that the producer wraps around the field."""
    value = field.text or ""
    return value[1:-1] if value.startswith("\n") and value.endswith("\n") else value


def _manifest_uploads(prompt: str) -> set[str]:
    """Read only the single marked block. The surrounding prompt also mentions its opening tag."""
    opening, closing = "<available_skills>", "</available_skills>"
    lines = prompt.replace("\r\n", "\n").split("\n")
    edges = [i for i, line in enumerate(lines) if line.strip() in (opening, closing)]
    if len(edges) != 2 or prompt.count(_MANIFEST_MARKER) != 1:
        return set()
    start, end = edges
    if lines[start] != opening or lines[end] != closing or lines[start + 1] != _MANIFEST_MARKER:
        return set()

    # The producer escapes all text. No other comments, declarations or processing instructions belong here.
    content = "\n".join(lines[start + 2:end])
    if "<!" in content or "<?" in content:
        return set()
    try:
        root = ET.fromstring(opening + content + closing)
    except (ET.ParseError, UnicodeError):
        return set()

    if (root.text or "").strip():
        return set()
    seen, uploads = set(), set()
    for entry in root:
        if entry.tag != "skill" or entry.attrib or (entry.text or "").strip() or (entry.tail or "").strip():
            return set()
        if [field.tag for field in entry] != ["name", "description", "location"]:
            return set()
        if any(len(field) or field.attrib or (field.tail or "").strip() for field in entry):
            return set()
        name, location = _manifest_field(entry[0]), _manifest_field(entry[2])
        if not name or name in seen or not location:
            return set()
        seen.add(name)
        if location == f"/mnt/skills/user/{name}/SKILL.md":
            uploads.add(name)
    return uploads


def _bound_skill_names(model: Optional[dict], prompt: str) -> list[str]:
    info = model.get("info") if isinstance(model, dict) else None
    if not isinstance(info, dict):
        return []
    base = info.get("base_model_id")
    if not isinstance(base, str) or not base.strip():
        return []
    meta = info.get("meta")
    bindings = meta.get("ocuSkills") if isinstance(meta, dict) else None
    if not isinstance(bindings, list) or not bindings:
        return []
    uploads = _manifest_uploads(prompt)
    return [name for name in bindings if isinstance(name, str) and _SKILL_NAME.fullmatch(name) and name in uploads]


def _find_block_start(content: str, pos: int) -> int:
    """
    Find the start of the text block containing position `pos`.

    A block is delimited by an empty line (double newline) or the start of content.
    Used to inject the Computer Use system prompt BEFORE any Open WebUI template block.
    """
    boundary = content.rfind("\n\n", 0, pos)
    return boundary + 2 if boundary != -1 else 0


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Reject redirects before authenticated headers can leave the configured origin."""

    def redirect_request(self, request, response, code, message, headers, _new_url):
        raise urllib.error.HTTPError(
            request.full_url, code, "redirect blocked", headers, response
        )


_URL_RE = re.compile(
    r"""
    \]\(
        (?:
            <(?P<markdown_angle_url>[^\s<>]+)>
            |(?P<markdown_url>[^\s()<>]+)
        )
    \)
    |<(?P<angle_url>[^\s<>]+)>
    |(?P<absolute_url>https?://[^\s<>\]\)"']+)
    |(?P<root_relative_url>(?<![A-Za-z0-9._~%/@:+?&=;/\]\)"'-])/[^\s<>\]\)"']+)
    """,
    re.IGNORECASE | re.VERBOSE,
)
_BARE_URL_TRAILING_SENTENCE_PUNCTUATION_RE = re.compile(r"[.,;:!?]+$")


def _url_candidate(match: re.Match[str]) -> str:
    """Keep explicit destinations literal; trim sentence punctuation from prose."""
    explicit_candidate = (
        match.group("markdown_angle_url")
        or match.group("markdown_url")
        or match.group("angle_url")
    )
    if explicit_candidate is not None:
        return explicit_candidate
    return _BARE_URL_TRAILING_SENTENCE_PUNCTUATION_RE.sub(
        "",
        match.group("absolute_url") or match.group("root_relative_url") or "",
    )


def _is_http_safe_credential(value: str) -> bool:
    return bool(value) and all(0x21 <= ord(character) <= 0x7E for character in value)


def _first_current_chat_file_url(
    content: str, public_url: str, chat_id: str
) -> Optional[str]:
    """Return the first current-chat file URL, trimming bare sentence punctuation."""
    try:
        public_parts = urllib.parse.urlsplit(public_url)
    except ValueError:
        return None

    is_root_relative_base = (
        public_url.startswith("/")
        and not public_url.startswith("//")
        and not public_parts.scheme
        and not public_parts.netloc
    )
    is_absolute_base = (
        public_parts.scheme in ("http", "https") and bool(public_parts.netloc)
    )
    if not (is_root_relative_base or is_absolute_base):
        return None

    base_path = public_parts.path
    file_prefix = f"{base_path}/files/{chat_id}/"
    archive_path = f"{base_path}/files/{chat_id}/archive"
    for match in _URL_RE.finditer(content):
        candidate = _url_candidate(match)
        try:
            parts = urllib.parse.urlsplit(candidate)
        except ValueError:
            continue

        if is_root_relative_base:
            matches_base = (
                candidate.startswith("/")
                and not candidate.startswith("//")
                and not parts.scheme
                and not parts.netloc
            )
        else:
            matches_base = (
                parts.scheme == public_parts.scheme
                and parts.netloc == public_parts.netloc
            )

        if (
            matches_base
            and parts.path.startswith(file_prefix)
            and parts.path != archive_path
            and parts.path[len(file_prefix):]
        ):
            return candidate
    return None


class Filter:
    class Valves(BaseModel):
        ORCHESTRATOR_URL: str = Field(
            default="http://computer-use-server:8081",
            description="Internal URL of the Computer Use orchestrator. Must be reachable from inside the Open WebUI container for server→server /system-prompt fetch. NOT browser-facing — the public URL is owned by the server (PUBLIC_BASE_URL env) and returned via the X-Public-Base-URL response header. Trailing slash is tolerated.",
        )
        INJECT_SYSTEM_PROMPT: bool = Field(
            default=True,
            description="Inject the Computer Use system prompt into saved chats. Turn off only if another filter owns the prompt; the tool stays attached.",
        )
        PREVIEW_MODE: Literal["button", "off"] = Field(
            default="button",
            description="Where the preview link appears on assistant messages. button=markdown link to the first concrete current-chat file. off=no preview link.",
        )
        ARCHIVE_BUTTON: Literal["on", "off"] = Field(
            default="on",
            description="Append a 'Download all files as archive' link when a concrete current-chat file is present.",
        )
        PREVIEW_BUTTON_TEXT: str = Field(
            default="🖥️ Open preview",
            description="Text for the concrete-file preview markdown link.",
        )
        ARCHIVE_BUTTON_TEXT: str = Field(
            default="📦 Download all files as archive",
            description="Text for the archive-download markdown link.",
        )

    def __init__(self):
        self.valves = self.Valves()
        self._no_redirect_opener = urllib.request.build_opener(_NoRedirectHandler())
        # Per-(chat, user, features) LRU cache: (chat_id, user_email, features) ->
        # (fetched_at, (public_url, prompt)), where features is the X-OCU-Features
        # value ("" for none). Its authority records the normalized internal origin
        # and current process credential that produced every entry.
        self._prompt_cache: OrderedDict[
            tuple[str, str, str], tuple[float, tuple[str, str]]
        ] = OrderedDict()
        self._cache_authority: Optional[tuple[str, str]] = None
        # Grows by one at every clear of _prompt_cache. A fetch caches, clears
        # or falls back only while the generation it started under is current.
        self._cache_generation = 0

    def _clear_prompt_cache(self) -> None:
        self._prompt_cache.clear()
        self._cache_generation += 1

    def _configured_authority(self) -> Optional[tuple[str, str]]:
        token = os.environ.get("OCU_INTERNAL_TOKEN", "")
        if not _is_http_safe_credential(token):
            self._clear_prompt_cache()
            self._cache_authority = None
            print("[ComputerUseFilter] OCU_INTERNAL_TOKEN is unavailable; skipping system prompt")
            return None

        # ORCHESTRATOR_URL remains trailing-slash tolerant because it is an
        # internal endpoint setting, unlike the server-owned public base.
        orchestrator = self.valves.ORCHESTRATOR_URL.rstrip("/")
        parsed = urllib.parse.urlparse(orchestrator)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            self._clear_prompt_cache()
            self._cache_authority = None
            print(
                f"[ComputerUseFilter] Unsupported orchestrator URL scheme: "
                f"{parsed.scheme!r} (expected http/https)"
            )
            return None

        authority = (orchestrator, token)
        if self._cache_authority is not None and self._cache_authority != authority:
            self._clear_prompt_cache()
        self._cache_authority = authority
        return authority

    def _request_prompt(self, req: urllib.request.Request) -> tuple[str, str | None]:
        """Do the blocking HTTP exchange; return the prompt and X-Public-Base-URL.

        It runs in a worker thread and touches no cache state.
        """
        with self._no_redirect_opener.open(req, timeout=10) as resp:  # noqa: S310
            return resp.read().decode("utf-8"), resp.headers.get("X-Public-Base-URL")

    async def _fetch_system_prompt(
        self, chat_id: str, user_email: str = "", features: str = ""
    ) -> Optional[tuple[str, str]]:
        """Fetch an authorized prompt, retaining stale data only for transport failures.

        Only the HTTP exchange leaves the event loop. Every cache read and write
        stays on it, and after the exchange a result touches the cache only if
        no clear happened while it was in flight.
        """
        authority = self._configured_authority()
        if authority is None:
            return None
        generation = self._cache_generation
        orchestrator, token = authority
        now = time.time()
        cache_key = (chat_id, user_email, features)
        cached = self._prompt_cache.get(cache_key)

        if cached and (now - cached[0]) < _PROMPT_TTL_SECONDS:
            self._prompt_cache.move_to_end(cache_key)
            return cached[1]

        params = {}
        if chat_id:
            params["chat_id"] = chat_id
        if user_email:
            params["user_email"] = user_email
        url = orchestrator + "/system-prompt"
        if params:
            url += "?" + urllib.parse.urlencode(params)

        try:
            req = urllib.request.Request(url, method="GET")
            req.add_header("Accept", "text/plain")
            req.add_header("Authorization", f"Bearer {token}")
            if features:
                req.add_header("X-OCU-Features", features)
            prompt, public_url = await asyncio.to_thread(self._request_prompt, req)
            if not public_url:
                if self._cache_generation == generation:
                    self._clear_prompt_cache()
                print(
                    "[ComputerUseFilter] System prompt response omitted "
                    "X-Public-Base-URL"
                )
                return None

            entry = (public_url, prompt)
            if self._cache_generation == generation:
                self._prompt_cache[cache_key] = (now, entry)
                self._prompt_cache.move_to_end(cache_key)
                while len(self._prompt_cache) > _PROMPT_CACHE_MAX_SIZE:
                    self._prompt_cache.popitem(last=False)
            return entry

        except urllib.error.HTTPError as error:
            if error.code in (401, 403) or 300 <= error.code < 400:
                if self._cache_generation == generation:
                    self._clear_prompt_cache()
                print(
                    f"[ComputerUseFilter] System prompt request rejected "
                    f"(HTTP {error.code})"
                )
                return None
            print(
                f"[ComputerUseFilter] Failed to fetch system prompt: "
                f"HTTP {error.code}"
            )
        except (urllib.error.URLError, TimeoutError, UnicodeDecodeError) as error:
            print(
                f"[ComputerUseFilter] Failed to fetch system prompt: "
                f"{type(error).__name__}"
            )

        return cached[1] if cached and self._cache_generation == generation else None

    async def inlet(
        self,
        body: dict,
        __user__: Optional[dict] = None,
        __metadata__: Optional[dict] = None,
        __model__: Optional[dict] = None,
    ) -> dict:
        """Attach the Computer Use tool and inject its system prompt BEFORE LLM processing."""
        chat_id = __metadata__.get("chat_id") if __metadata__ else None
        if not _saved_chat_id(chat_id):
            return body

        # The tool belongs to the harness, not to a model: append it after the
        # user's own tools, keeping their order and listing it exactly once.
        body["tool_ids"] = list(
            dict.fromkeys([*(body.get("tool_ids") or []), "ai_computer_use"])
        )

        if not self.valves.INJECT_SYSTEM_PROMPT:
            return body

        user_email = __user__.get("email", "") if __user__ else ""

        features = _prompt_features(__metadata__, __model__)
        fetched = await self._fetch_system_prompt(chat_id, user_email, features)
        if not fetched:
            # Unavailable, unauthorized, or incomplete prompt metadata leaves the body unchanged.
            return body
        _public_url, system_prompt = fetched

        messages = body.get("messages", [])
        if not messages:
            return body

        # Locate existing system message
        system_msg_idx = None
        for idx, msg in enumerate(messages):
            if msg.get("role") == "system":
                system_msg_idx = idx
                break

        if system_msg_idx is not None:
            existing_content = messages[system_msg_idx].get("content", "")
            # Some Open WebUI flows deliver structured content (e.g. a list of
            # multimodal parts) instead of a plain string. re.search would
            # crash in that case — skip template detection and fall through to
            # the append branch, which handles arbitrary existing_content via
            # string concatenation (str() coercion there is safe for the
            # downstream LLM which only reads strings anyway).
            if isinstance(existing_content, str):
                match = re.search(TEMPLATE_PATTERN, existing_content, re.MULTILINE)
            else:
                match = None
            if match:
                # Inject BEFORE the block containing the template variable
                block_start = _find_block_start(existing_content, match.start())
                messages[system_msg_idx]["content"] = (
                    existing_content[:block_start].rstrip()
                    + "\n\n"
                    + system_prompt
                    + "\n\n"
                    + existing_content[block_start:]
                )
            else:
                # No template vars (or non-string content) -> append as plain string.
                # When existing_content is a list of multimodal parts, coerce to
                # str() first so the LLM still sees the Computer Use prompt; the
                # original structured content is preserved via the repr.
                if isinstance(existing_content, str):
                    messages[system_msg_idx]["content"] = existing_content + "\n\n" + system_prompt
                else:
                    messages[system_msg_idx]["content"] = str(existing_content) + "\n\n" + system_prompt
        else:
            messages.insert(0, {"role": "system", "content": system_prompt})
            system_msg_idx = 0

        # Every branch above left a string system message holding the prompt. The
        # sentences go on that message only, never into the cached prompt.
        instructions = {name: _SKILL_SENTENCE.format(name=name) for name in _rewrite_skill_markers(messages)}
        for name in _bound_skill_names(__model__, system_prompt):
            instructions.setdefault(name, _BINDING_SENTENCE.format(name=name))
        if instructions:
            messages[system_msg_idx]["content"] += "\n\n" + "\n".join(instructions.values())

        body["messages"] = messages
        return body

    async def outlet(
        self,
        body: dict,
        __user__: Optional[dict] = None,
        __metadata__: Optional[dict] = None,
    ) -> dict:
        """Append concrete-file preview and archive links to assistant messages."""
        wants_button = self.valves.PREVIEW_MODE == "button"
        wants_archive = self.valves.ARCHIVE_BUTTON == "on"
        if not (wants_button or wants_archive):
            return body

        chat_id = __metadata__.get("chat_id") if __metadata__ else None
        if not chat_id or self._configured_authority() is None:
            return body

        # Only the public base is needed, and it depends on neither the user nor
        # the feature set: use the most recent entry for this chat.
        public_url = next(
            (
                entry[1][0]
                for key, entry in reversed(self._prompt_cache.items())
                if key[0] == chat_id
            ),
            None,
        )
        if public_url is None:
            user_email = __user__.get("email", "") if __user__ else ""
            fetched = await self._fetch_system_prompt(chat_id, user_email)
            if not fetched:
                return body
            public_url = fetched[0]

        archive_url = f"{public_url}/files/{chat_id}/archive"
        for message in body.get("messages", []):
            if message.get("role") != "assistant":
                continue
            content = message.get("content")
            if not content or not isinstance(content, str):
                continue

            file_url = _first_current_chat_file_url(content, public_url, chat_id)
            if not file_url:
                continue

            links: list[str] = []
            preview_link = f"[{self.valves.PREVIEW_BUTTON_TEXT}]({file_url})"
            if wants_button and preview_link not in content:
                links.append(preview_link)
            if wants_archive and archive_url not in content:
                links.append(f"[{self.valves.ARCHIVE_BUTTON_TEXT}]({archive_url})")
            if links:
                message["content"] = content + "\n\n" + "\n".join(links)

        return body

# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
"""Registry skill ZIPs and names stay inside the skills cache (open-webui#740).

Only stored and deflate entries are extracted (open-webui#762).

Seams: `ensure_skill_cached`, `_check_zip_entries`, `get_user_skills` /
`get_user_skills_sync` and `get_skill_mounts`. Only the registry transport and offline configuration input are
replaced; the before-any-read tests also wrap `zipfile.ZipFile.open` in a
pass-through recorder. Every cache, manifest and host path points into the
test's temp root.
"""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import io
import json
import os
import stat
import sys
import time
import zipfile
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest

SERVER_DIR = Path(__file__).resolve().parents[1] / "computer-use-server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

MB = 1024 * 1024
OLD_SKILL = b"# old invoice skill\n"
GEN = "a" * 32
OTHER = "b" * 32
KEY = f"generations/{GEN}/invoice"
OLD_SHA = "0" * 64
OLD_MANIFEST = {KEY: {"sha256": OLD_SHA, "cached_at": "2026-01-01T00:00:00Z"}}


def isolated_skill_cache(tmp_path, monkeypatch):
    """Isolate the shared cache and process memory for registry contract tests."""
    import skill_manager

    cache = tmp_path / "cache"
    monkeypatch.setattr(skill_manager, "SKILLS_CACHE_DIR", cache)
    monkeypatch.setattr(skill_manager, "MANIFEST_PATH", cache / ".manifest.json")
    monkeypatch.setattr(skill_manager, "USER_CONFIGS_DIR", cache / "_user_configs")
    monkeypatch.setattr(skill_manager, "SKILLS_CACHE_HOST_PATH", tmp_path / "host")
    monkeypatch.setattr(skill_manager, "_memory_cache", {})
    monkeypatch.setattr(skill_manager, "_email_locks", {})
    return skill_manager


@pytest.fixture
def sm(tmp_path, monkeypatch):
    """skill_manager with every path under tmp_path and no registry access."""
    skill_manager = isolated_skill_cache(tmp_path, monkeypatch)

    def unexpected_request(*args, **kwargs):
        pytest.fail("unexpected registry request")

    monkeypatch.setattr(skill_manager.aiohttp.ClientSession, "get", unexpected_request)
    monkeypatch.setattr(skill_manager, "MCP_TOKENS_API_KEY", "test")
    monkeypatch.setattr(skill_manager, "MCP_TOKENS_URL", "http://registry")
    return skill_manager


def upload(data, generation=GEN, name="invoice"):
    return dict(name=name, description="Invoices", category="user", generation=generation,
                zip_sha256=hashlib.sha256(data).hexdigest())


def serve_zip(sm, monkeypatch, data, status=200, hold=None, enter=None):
    calls = []

    class Response:
        headers = {"Content-Type": "application/zip"}

        async def __aenter__(self):
            if enter:
                await enter()
            if data is None:
                raise asyncio.TimeoutError()
            self.content = self
            self.status = status
            return self

        async def __aexit__(self, *exc):
            pass

        async def iter_chunked(self, size):
            if hold:
                await hold()
            yield data

    def get(session, url, **kwargs):
        calls.append((url, kwargs.get("params")))
        return Response()

    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", get)
    return calls


def prior_cache(sm):
    cache_dir = sm.SKILLS_CACHE_DIR / KEY
    (cache_dir / "scripts").mkdir(parents=True)
    (cache_dir / "SKILL.md").write_bytes(OLD_SKILL)
    (cache_dir / "scripts" / "old.py").write_bytes(b"print('old')\n")
    sm.MANIFEST_PATH.write_text(json.dumps(OLD_MANIFEST))
    return cache_dir


def snapshot(root):
    """Every path under root mapped to its bytes (None for directories)."""
    tree = {}
    for dirpath, dirnames, filenames in os.walk(root):
        for name in dirnames:
            tree[os.path.relpath(os.path.join(dirpath, name), root)] = None
        for name in filenames:
            path = os.path.join(dirpath, name)
            with open(path, "rb") as f:
                tree[os.path.relpath(path, root)] = f.read()
    return tree


def zip_of(entries):
    """Build ZIP bytes from (name or ZipInfo, bytes) pairs."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries:
            zf.writestr(name, data)
    return buf.getvalue()


def typed(name, mode, method=zipfile.ZIP_DEFLATED):
    info = zipfile.ZipInfo(name)
    info.external_attr = mode << 16
    info.compress_type = method
    return info


def cache(sm, data):
    skill = sm._parse_api_skills([upload(data)])[0]
    return asyncio.run(sm.ensure_skill_cached(skill))


# ---------------------------------------------------------------------------
# Rejection cases: None, nothing written anywhere, prior cache and manifest kept
# ---------------------------------------------------------------------------

def symlink_zip(_root):
    link = typed("link", stat.S_IFLNK | 0o777)
    return zip_of([("SKILL.md", b"# new\n"), (link, b"../../SYMLINK_TARGET")])


def many_entries_zip(_root):
    return zip_of([("SKILL.md", b"# new\n")] + [(f"f{i}.txt", b"x") for i in range(2000)])


def bomb_zip(_root):
    buf = io.BytesIO()
    zeros = bytes(MB)
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("SKILL.md", b"# new\n")
        for i in range(3):
            info = zipfile.ZipInfo(f"zeros{i}.bin")
            info.compress_type = zipfile.ZIP_DEFLATED
            with zf.open(info, "w") as dst:
                for _ in range(70):
                    dst.write(zeros)
    return buf.getvalue()


def method_zip(skill_md_method, payload_method=None):
    """SKILL.md packed with skill_md_method, plus payload.bin unless payload_method is None."""
    entries = [(typed("SKILL.md", stat.S_IFREG | 0o644, skill_md_method), b"# new\n")]
    if payload_method is not None:
        entries.append((typed("payload.bin", stat.S_IFREG | 0o644, payload_method), bytes(4096)))
    data = zip_of(entries)
    methods = [info.compress_type for info in zipfile.ZipFile(io.BytesIO(data)).infolist()]
    assert methods == [skill_md_method] + ([payload_method] if payload_method is not None else [])
    return data


REJECTED = {
    "a-relative-traversal": lambda root: zip_of(
        [("SKILL.md", b"# new\n"), ("../../REL_ESCAPE", b"escaped")]
    ),
    "b-absolute-entry": lambda root: zip_of(
        [("SKILL.md", b"# new\n"), (f"{root}/ABS_ESCAPE", b"escaped")]
    ),
    "c-all-dotdot-prefix": lambda root: zip_of(
        [("../SKILL.md", b"# new\n"), ("../x", b"escaped")]
    ),
    "d-all-absolute-prefix": lambda root: zip_of(
        [(f"{root}/SKILL.md", b"# new\n"), (f"{root}/x", b"escaped")]
    ),
    "h-backslash": lambda root: zip_of(
        [("SKILL.md", b"# new\n"), ("..\\..\\BS_ESCAPE", b"escaped")]
    ),
    "e-symlink-entry": symlink_zip,
    "f-2001-entries": many_entries_zip,
    "g-declared-size-over-200mb": bomb_zip,
    "i-stripped-prefix-absolute": lambda root: zip_of(
        [("x/SKILL.md", b"# new\n"), (f"x//{root}/DS_ESCAPE", b"escaped")]
    ),
    "bzip2-entry": lambda root: method_zip(zipfile.ZIP_DEFLATED, zipfile.ZIP_BZIP2),
    "lzma-entry": lambda root: method_zip(zipfile.ZIP_DEFLATED, zipfile.ZIP_LZMA),
    "bzip2-skill-md": lambda root: method_zip(zipfile.ZIP_BZIP2),
}


@pytest.mark.parametrize("case", list(REJECTED))
def test_unsafe_zip_is_rejected_and_old_cache_kept(sm, tmp_path, monkeypatch, case):
    assert str(tmp_path).startswith("/")
    data = REJECTED[case](tmp_path)
    assert len(data) < sm.MAX_ZIP_SIZE
    prior_cache(sm)
    before = snapshot(tmp_path)
    serve_zip(sm, monkeypatch, data)

    assert cache(sm, data) is None
    assert snapshot(tmp_path) == before


def test_declared_size_case_inflates_past_200mb():
    info = zipfile.ZipFile(io.BytesIO(bomb_zip(None))).infolist()
    assert sum(i.file_size for i in info) > 200 * MB


def assert_rejected_before_any_read(sm, monkeypatch, data):
    opened = []
    original_open = zipfile.ZipFile.open

    def recording_open(self, name, *args, **kwargs):
        opened.append(getattr(name, "filename", name))
        return original_open(self, name, *args, **kwargs)

    monkeypatch.setattr(zipfile.ZipFile, "open", recording_open)
    serve_zip(sm, monkeypatch, data)

    assert cache(sm, data) is None
    assert opened == []


def test_declared_size_rejects_before_any_entry_is_read(sm, monkeypatch):
    assert_rejected_before_any_read(sm, monkeypatch, bomb_zip(None))


@pytest.mark.parametrize("case", ["bzip2-entry", "lzma-entry"])
def test_compression_method_rejects_before_any_entry_is_read(sm, monkeypatch, case):
    assert_rejected_before_any_read(sm, monkeypatch, REJECTED[case](None))


# ---------------------------------------------------------------------------
# Compression methods: only stored and deflate reads are output-bounded
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(("method", "label"), [
    pytest.param(zipfile.ZIP_BZIP2, "bzip2", id="bzip2"),
    pytest.param(zipfile.ZIP_LZMA, "lzma", id="lzma"),
    pytest.param(99, "99", id="unnamed-99"),
])
def test_unbounded_compression_method_is_rejected(sm, method, label):
    assert method not in zipfile.compressor_names or zipfile.compressor_names[method] == label
    entries = [typed("SKILL.md", 0, zipfile.ZIP_DEFLATED), typed("payload.bin", 0, method)]
    with pytest.raises(ValueError, match=rf"'payload\.bin' uses compression method {label};"):
        sm._check_zip_entries(entries)


@pytest.mark.parametrize("method", [
    pytest.param(zipfile.ZIP_STORED, id="stored"),
    pytest.param(zipfile.ZIP_DEFLATED, id="deflated"),
])
def test_bounded_compression_method_is_accepted(sm, method):
    assert sm._check_zip_entries([typed("SKILL.md", 0, method), typed("x.txt", 0, method)]) is None


# ---------------------------------------------------------------------------
# Archive limits are inclusive: at most 2000 entries, at most 200 MB declared
# ---------------------------------------------------------------------------

def infos(count, sizes=()):
    entries = [zipfile.ZipInfo(f"f{i}.txt") for i in range(count)]
    for info, size in zip(entries, sizes):
        info.file_size = size
    return entries


@pytest.mark.parametrize("entries", [
    pytest.param(lambda: infos(2000), id="2000-entries"),
    pytest.param(lambda: infos(2, [100 * MB, 100 * MB]), id="200mb-declared"),
])
def test_archive_at_limit_is_accepted(sm, entries):
    assert sm._check_zip_entries(entries()) is None


@pytest.mark.parametrize("entries", [
    pytest.param(lambda: infos(2001), id="2001-entries"),
    pytest.param(lambda: infos(2, [100 * MB, 100 * MB + 1]), id="200mb-plus-1-declared"),
])
def test_archive_over_limit_is_rejected(sm, entries):
    with pytest.raises(ValueError):
        sm._check_zip_entries(entries())


# ---------------------------------------------------------------------------
# Registry name cases
# ---------------------------------------------------------------------------

def bad_names(root):
    return ["../outside-rel", "a/b", f"{root}/abs", "..", "ok\n", "a..b"]


def plant_bad_caches(sm, root):
    """Give every bad name a cached SKILL.md so an unfiltered name would mount."""
    for name in bad_names(root):
        target = sm.SKILLS_CACHE_DIR / name
        target.mkdir(parents=True, exist_ok=True)
        (target / "SKILL.md").write_bytes(b"# planted\n")
    prior_cache(sm)


def registry_entries(root):
    entries = [upload(b"data", name=name) for name in bad_names(root)]
    entries.append({**upload(b"data"), "zip_sha256": OLD_SHA})
    return entries


def assert_only_valid_names(sm, skills, root):
    names = [s.name for s in skills]
    for bad in bad_names(root):
        assert bad not in names
    invoice = [s for s in skills if s.name == "invoice"]
    assert len(invoice) == 1
    assert (invoice[0].description, invoice[0].category, invoice[0].zip_sha256) == (
        "Invoices", "user", OLD_SHA,
    )
    assert names[1:] == sm.DEFAULT_PUBLIC_SKILLS

    assert sm.get_skill_mounts(skills) == {
        str(sm.SKILLS_CACHE_HOST_PATH / KEY): {
            "bind": "/mnt/skills/user/invoice", "mode": "ro",
        },
    }


def test_get_user_skills_drops_unsafe_registry_names(sm, tmp_path, monkeypatch):
    plant_bad_caches(sm, tmp_path)

    async def fetch(email):
        assert email == "user@example.com"
        return {"enabled_skills": registry_entries(tmp_path)}

    monkeypatch.setattr(sm, "_fetch_user_config", fetch)
    skills = asyncio.run(sm.get_user_skills("user@example.com"))
    assert_only_valid_names(sm, skills, tmp_path)


def test_get_user_skills_sync_drops_unsafe_names_from_disk_cache(sm, tmp_path, monkeypatch):
    plant_bad_caches(sm, tmp_path)
    monkeypatch.setattr(
        sm, "_load_user_config_cache",
        lambda _email: {"enabled_skills": registry_entries(tmp_path)},
    )
    skills = sm.get_user_skills_sync("user@example.com")
    assert_only_valid_names(sm, skills, tmp_path)


@pytest.mark.parametrize("name", ["invoice", "pdf-tools", "a.b_c-1", "X9"])
def test_valid_registry_name_is_kept(sm, name):
    skills = sm._parse_api_skills([upload(b"data", name=name)])
    assert skills[0].name == name


# ---------------------------------------------------------------------------
# Regression cases: valid ZIPs still land with SKILL.md at the cache root
# ---------------------------------------------------------------------------

def flat_zip():
    return zip_of([
        (typed("SKILL.md", stat.S_IFREG | 0o600), b"# new\n"),
        (typed("scripts/run.py", stat.S_IFREG | 0o700), b"print('run')\n"),
    ])


def wrapped_zip():
    return zip_of([
        (typed("invoice-skill/", stat.S_IFDIR | 0o755), b""),
        (typed("invoice-skill/SKILL.md", stat.S_IFREG | 0o644), b"# new\n"),
        (typed("invoice-skill/scripts/", stat.S_IFDIR | 0o755), b""),
        (typed("invoice-skill/scripts/run.py", stat.S_IFREG | 0o644), b"print('run')\n"),
    ])


def writestr_zip():
    data = zip_of([("SKILL.md", b"# new\n"), ("scripts/run.py", b"print('run')\n")])
    for info in zipfile.ZipFile(io.BytesIO(data)).infolist():
        assert stat.S_IFMT(info.external_attr >> 16) == 0
    return data


def stored_zip():
    data = zip_of([
        (typed("SKILL.md", stat.S_IFREG | 0o600, zipfile.ZIP_STORED), b"# new\n"),
        (typed("scripts/run.py", stat.S_IFREG | 0o700, zipfile.ZIP_STORED), b"print('run')\n"),
    ])
    for info in zipfile.ZipFile(io.BytesIO(data)).infolist():
        assert info.compress_type == zipfile.ZIP_STORED
    return data


VALID = {
    "flat": flat_zip, "wrapped-with-dir-entries": wrapped_zip, "writestr-no-type-bits": writestr_zip,
    "flat-stored": stored_zip,
}


def assert_cached(sm, result, data):
    cache_dir = sm.SKILLS_CACHE_DIR / KEY
    assert result == str(cache_dir)
    assert snapshot(cache_dir) == {
        "SKILL.md": b"# new\n", "scripts": None, "scripts/run.py": b"print('run')\n",
    }
    for rel in ("SKILL.md", "scripts/run.py"):
        assert stat.S_IMODE(os.stat(cache_dir / rel).st_mode) == 0o644
    assert stat.S_IMODE(os.stat(cache_dir / "scripts").st_mode) == 0o755
    assert json.loads(sm.MANIFEST_PATH.read_text())[KEY]["sha256"] == hashlib.sha256(data).hexdigest()
    assert [p for p in os.listdir(sm.SKILLS_CACHE_DIR) if p.startswith(".invoice-")] == []


@pytest.mark.parametrize("case", list(VALID))
def test_valid_zip_replaces_cache_in_place(sm, monkeypatch, case):
    cache_dir = prior_cache(sm)
    inode = os.stat(cache_dir).st_ino
    data = VALID[case]()
    serve_zip(sm, monkeypatch, data)

    assert_cached(sm, cache(sm, data), data)
    assert os.stat(cache_dir).st_ino == inode


@pytest.mark.parametrize("case", list(VALID))
def test_valid_zip_creates_fresh_cache(sm, monkeypatch, case):
    data = VALID[case]()
    serve_zip(sm, monkeypatch, data)
    assert_cached(sm, cache(sm, data), data)


def test_cache_hit_returns_without_download(sm):
    cache_dir = prior_cache(sm)
    skill = sm._parse_api_skills([{**upload(b"data"), "zip_sha256": OLD_SHA}])[0]
    assert asyncio.run(sm.ensure_skill_cached(skill)) == str(cache_dir)


def test_failed_download_falls_back_to_stale_cache(sm, monkeypatch):
    cache_dir = prior_cache(sm)
    serve_zip(sm, monkeypatch, None)
    skill = sm._parse_api_skills([upload(b"new")])[0]
    assert asyncio.run(sm.ensure_skill_cached(skill)) == str(cache_dir)
    assert list(sm.get_skill_mounts([skill])) == [str(sm.SKILLS_CACHE_HOST_PATH / KEY)]
    assert (cache_dir / "SKILL.md").read_bytes() == OLD_SKILL


@pytest.mark.parametrize("field,value", [
    ("generation", None), ("generation", "A" * 32), ("generation", "../" + GEN),
    ("generation", GEN + "\n"), ("generation", GEN[:-1]), ("generation", 4),
    ("zip_sha256", None), ("zip_sha256", "F" * 64), ("zip_sha256", OLD_SHA + "\n"),
    ("zip_sha256", OLD_SHA[:-1]), ("zip_sha256", ["x"]),
])
def test_malformed_upload_is_dropped_at_every_boundary(sm, field, value):
    prior_cache(sm)
    raw = {**upload(b"zip"), field: value}
    actual = sm._parse_api_skills([raw])
    assert [s.name for s in actual] == sm.DEFAULT_PUBLIC_SKILLS
    stale = sm.SkillInfo(**raw)
    sm._memory_cache["reader"] = (time.time(), [stale])
    assert asyncio.run(sm.get_user_skills("reader")) == sm.get_user_skills_sync("reader") == []
    assert "invoice" not in sm.build_available_skills_xml([stale])
    assert "invoice" not in sm.build_sub_agent_skills_text([stale])
    assert asyncio.run(sm.ensure_skill_cached(stale)) is None
    assert sm.get_skill_mounts([stale]) == {}


@pytest.mark.parametrize("status", [200, 404, 409])
def test_rejected_or_wrong_zip_never_replaces_verified_content(sm, tmp_path, monkeypatch, status):
    prior_cache(sm)
    before = snapshot(tmp_path)
    raw = upload(b"expected")
    skill = sm._parse_api_skills([raw])[0]
    calls = serve_zip(sm, monkeypatch, flat_zip(), status)
    assert asyncio.run(sm.ensure_skill_cached(skill)) is None
    assert calls == [("http://registry/api/internal/skills/invoice/download",
                      {"generation": GEN, "zip_sha256": raw["zip_sha256"]})]
    assert snapshot(tmp_path) == before
    assert sm.get_skill_mounts([skill]) == {}


def test_offline_mount_requires_a_verified_record_for_the_same_pair(sm, monkeypatch):
    cache_dir = prior_cache(sm)
    legacy = sm.SKILLS_CACHE_DIR / "invoice"
    legacy.mkdir()
    (legacy / "SKILL.md").write_bytes(OLD_SKILL)
    orphan = sm.SKILLS_CACHE_DIR / "generations" / OTHER / "invoice"
    orphan.mkdir(parents=True)
    (orphan / "SKILL.md").write_bytes(OLD_SKILL)
    raw = {**upload(b"data", OTHER), "zip_sha256": OLD_SHA}
    sm._save_user_config_cache("reader", {"email": "reader", "enabled_skills": [
        {"name": "legacy", "zip_sha256": OLD_SHA}, raw,
    ]})
    disk = sm.get_user_skills_sync("reader")
    assert [s.name for s in disk if s.category == "user"] == ["invoice"]
    assert sm.get_skill_mounts(disk) == {}
    serve_zip(sm, monkeypatch, None)
    assert asyncio.run(sm.ensure_skill_cached(disk[0])) is None
    assert (cache_dir / "SKILL.md").read_bytes() == OLD_SKILL
    sm.MANIFEST_PATH.write_text(json.dumps({"invoice": OLD_MANIFEST[KEY]}))
    assert sm.get_skill_mounts(disk) == {}


@pytest.mark.parametrize("status", [200, 401, 404, 409])
def test_fresh_empty_or_denied_configuration_supersedes_offline_record(sm, monkeypatch, status):
    prior_cache(sm)
    raw = {**upload(b"data"), "zip_sha256": OLD_SHA}
    sm._save_user_config_cache("reader", {"email": "reader", "enabled_skills": [raw]})
    assert sm.get_skill_mounts(sm.get_user_skills_sync("reader"))
    response = MagicMock(status=status)
    response.json = AsyncMock(return_value={"email": "reader", "enabled_skills": []})
    get = MagicMock()
    get.return_value.__aenter__.return_value = response
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", get)
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader"))) == {}
    sm._memory_cache.clear()
    assert sm.get_skill_mounts(sm.get_user_skills_sync("reader")) == {}


def test_late_download_and_identical_recreation_are_separate_mounts(sm, monkeypatch):
    data = flat_zip()
    previous, current = [sm._parse_api_skills([upload(data, gen)])[0] for gen in (GEN, OTHER)]
    started, release = asyncio.Event(), asyncio.Event()

    async def wait_for_later_request():
        if not started.is_set():
            started.set()
            await release.wait()

    serve_zip(sm, monkeypatch, data, hold=wait_for_later_request)

    async def race():
        delayed = asyncio.create_task(sm.ensure_skill_cached(previous))
        await asyncio.wait_for(started.wait(), timeout=2)
        try:
            assert await sm.ensure_skill_cached(current)
        finally:
            release.set()
        assert await delayed

    asyncio.run(race())
    for generation, skill in ((GEN, previous), (OTHER, current)):
        source = sm.SKILLS_CACHE_HOST_PATH / "generations" / generation / "invoice"
        assert sm.get_skill_mounts([skill]) == {str(source): {"bind": "/mnt/skills/user/invoice", "mode": "ro"}}
    data = zip_of([("SKILL.md", b"private")])
    serve_zip(sm, monkeypatch, data)
    updated = sm._parse_api_skills([upload(data, OTHER)])[0]
    assert asyncio.run(sm.ensure_skill_cached(updated))
    assert (sm.SKILLS_CACHE_DIR / KEY / "SKILL.md").read_bytes() == b"# new\n"
    assert (sm.SKILLS_CACHE_DIR / "generations" / OTHER / "invoice" / "SKILL.md").read_bytes() == b"private"


@pytest.mark.parametrize("failed_write", [1, 2])
def test_index_write_failure_keeps_prior_mount_and_manifest(sm, tmp_path, monkeypatch, failed_write):
    prior_cache(sm)
    before = snapshot(tmp_path)
    data = flat_zip()
    serve_zip(sm, monkeypatch, data)
    replace = os.replace

    writes = []

    def unavailable(src, dst, *args, **kwargs):
        if Path(dst) == sm.MANIFEST_PATH:
            writes.append(dst)
            if len(writes) == failed_write:
                raise OSError("index unavailable")
        return replace(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "replace", unavailable)
    assert cache(sm, data) is None
    assert len(writes) >= failed_write
    assert snapshot(tmp_path) == before


def test_dangling_or_aliased_cache_does_not_mount_another_generation(sm, monkeypatch):
    cache_dir = prior_cache(sm)
    alias = sm.SKILLS_CACHE_DIR / "generations" / OTHER
    alias.symlink_to(cache_dir.parent, target_is_directory=True)
    raw = {**upload(b"x", OTHER), "zip_sha256": OLD_SHA}
    fake = sm._parse_api_skills([raw])[0]
    sm.MANIFEST_PATH.write_text(json.dumps({KEY.replace(GEN, OTHER): OLD_MANIFEST[KEY]}))
    assert sm.get_skill_mounts([fake]) == {}
    data = flat_zip()
    serve_zip(sm, monkeypatch, data)
    assert asyncio.run(sm.ensure_skill_cached(sm._parse_api_skills([upload(data, OTHER)])[0])) is None
    assert (cache_dir / "SKILL.md").read_bytes() == OLD_SKILL


def test_archive_without_skill_file_cannot_displace_a_verified_cache(sm, monkeypatch, tmp_path):
    prior_cache(sm)
    before = snapshot(tmp_path)
    data = zip_of([("missing.txt", b"unexpected")])
    serve_zip(sm, monkeypatch, data)
    assert cache(sm, data) is None
    assert snapshot(tmp_path) == before


def test_disk_cache_from_another_user_cannot_supply_mounts(sm):
    prior_cache(sm)
    raw = {**upload(b"data"), "zip_sha256": OLD_SHA}
    sm._save_user_config_cache("reader", {"email": "owner", "enabled_skills": [raw]})
    assert not [s for s in sm.get_user_skills_sync("reader") if s.category == "user"]


@pytest.fixture
def peer(sm):
    """A second worker shares the filesystem but no Python objects with the first."""
    spec = importlib.util.spec_from_file_location("skill_manager_peer", sm.__file__)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for key in ("SKILLS_CACHE_DIR", "MANIFEST_PATH", "USER_CONFIGS_DIR", "SKILLS_CACHE_HOST_PATH",
                "MCP_TOKENS_URL", "MCP_TOKENS_API_KEY"):
        setattr(module, key, getattr(sm, key))
    return module


def config_reply(entries, wait=None):
    async def json_body():
        if wait:
            await wait()
        return {"email": "reader", "enabled_skills": entries}

    request = MagicMock()
    request.__aenter__.return_value = MagicMock(status=200, json=json_body)
    return request


@pytest.mark.parametrize("lookup", ["sync", "async", "expired"])
def test_peer_removal_supersedes_warm_offline_config(sm, peer, monkeypatch, lookup):
    prior_cache(sm)
    raw = {**upload(b"zip"), "zip_sha256": OLD_SHA}
    sm._save_user_config_cache("reader", {"email": "reader", "enabled_skills": [raw]})
    serve_zip(sm, monkeypatch, None)
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader")))
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([])))
    assert peer.get_skill_mounts(asyncio.run(peer.get_user_skills("reader"))) == {}
    serve_zip(sm, monkeypatch, None)
    if lookup == "expired":
        monkeypatch.setattr(sm, "MEMORY_CACHE_TTL", 0)
    result = asyncio.run(sm.get_user_skills("reader")) if lookup == "async" else sm.get_user_skills_sync("reader")
    assert sm.get_skill_mounts(result) == {}
    assert "invoice" not in sm.build_available_skills_xml(result)
    assert "invoice" not in sm.build_sub_agent_skills_text(result)


@pytest.mark.parametrize("change", ["missing", "broken"])
def test_lost_disk_config_cannot_resurrect_warm_grants(sm, monkeypatch, change):
    prior_cache(sm)
    raw = {**upload(b"zip"), "zip_sha256": OLD_SHA}
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([raw])))
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader")))
    path, = sm.USER_CONFIGS_DIR.glob("*.json")
    if change == "missing":
        path.unlink()
    else:
        path.write_text("{")
    serve_zip(sm, monkeypatch, None)
    assert sm.get_skill_mounts(sm.get_user_skills_sync("reader")) == {}
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader"))) == {}


def test_late_worker_response_cannot_restore_removed_config(sm, peer, monkeypatch):
    prior_cache(sm)
    raw = {**upload(b"zip"), "zip_sha256": OLD_SHA}
    started, release = asyncio.Event(), asyncio.Event()

    async def pause():
        started.set()
        await release.wait()

    replies = [config_reply([raw], pause), config_reply([])]
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(side_effect=replies))

    async def race():
        delayed = asyncio.create_task(sm.get_user_skills("reader"))
        await asyncio.wait_for(started.wait(), 2)
        try:
            assert peer.get_skill_mounts(await asyncio.wait_for(peer.get_user_skills("reader"), 2)) == {}
        finally:
            release.set()
        return await delayed

    late = asyncio.run(race())
    sm._memory_cache.clear()
    serve_zip(sm, monkeypatch, None)
    assert sm.get_skill_mounts(sm.get_user_skills_sync("reader")) == {}
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader"))) == {}
    assert sm.get_skill_mounts(late) == {}


@pytest.mark.parametrize("status", [409, 200])
def test_timeout_fallback_is_not_shared_with_rejected_or_later_requests(sm, monkeypatch, status):
    prior_cache(sm)
    raw = upload(b"changed")
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([raw])))
    started, release = asyncio.Event(), asyncio.Event()

    async def timeout():
        started.set()
        await release.wait()
        raise asyncio.TimeoutError

    async def overlap():
        offline = await sm.get_user_skills("reader")
        rejected = await sm.get_user_skills("reader")
        serve_zip(sm, monkeypatch, flat_zip(), hold=timeout)
        delayed = asyncio.create_task(sm.ensure_skill_cached(offline[0]))
        await asyncio.wait_for(started.wait(), 2)

        async def reject():
            release.set()
            assert await delayed

        serve_zip(sm, monkeypatch, b"wrong", status, enter=reject)
        assert await sm.ensure_skill_cached(rejected[0]) is None
        assert sm.get_skill_mounts(offline)
        assert sm.get_skill_mounts(rejected) == {}
        assert sm.get_skill_mounts(await sm.get_user_skills("reader")) == {}
        assert sm.get_skill_mounts(sm.get_user_skills_sync("reader")) == {}

    asyncio.run(overlap())


@pytest.mark.parametrize("failure", ["stat", "read", "lock", "malformed", "wrong-shape"])
def test_unusable_manifest_preserves_builtins_and_previous_cache(sm, tmp_path, monkeypatch, failure):
    prior_cache(sm)
    builtins = sm.get_user_skills_sync(None)
    data = flat_zip()
    mixed = sm._parse_api_skills([upload(data)])
    if failure in ("malformed", "wrong-shape"):
        sm.MANIFEST_PATH.write_text("{" if failure == "malformed" else "[]")
    before = snapshot(tmp_path)
    broken = MagicMock(side_effect=OSError("unavailable"))
    if failure == "stat":
        monkeypatch.setattr(Path, "is_dir", broken)
    if failure == "lock":
        monkeypatch.setattr(sm.fcntl, "flock", broken)
    if failure == "read":
        monkeypatch.setattr(Path, "read_text", broken)
    assert sm.get_skill_mounts(builtins) == {}
    broken.assert_not_called()
    assert sm.get_skill_mounts(mixed) == {}
    serve_zip(sm, monkeypatch, data)
    assert asyncio.run(sm.ensure_skill_cached(mixed[0])) is None
    assert snapshot(tmp_path) == before


def test_peer_removal_while_downloading_prevents_a_new_mount(sm, peer, monkeypatch):
    data = flat_zip()
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([upload(data)])))
    pending = asyncio.run(sm.get_user_skills("reader"))

    async def remove_before_download_finishes():
        monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([])))
        assert peer.get_skill_mounts(await peer.get_user_skills("reader")) == {}

    serve_zip(sm, monkeypatch, data, hold=remove_before_download_finishes)
    assert asyncio.run(sm.ensure_skill_cached(pending[0]))
    assert sm.get_skill_mounts(pending) == {}


def test_malformed_refresh_state_cannot_supply_an_offline_grant_or_block_recovery(sm, monkeypatch):
    prior_cache(sm)
    raw = {**upload(b"zip"), "zip_sha256": OLD_SHA}
    sm._save_user_config_cache("reader", {"email": "reader", "enabled_skills": [raw], "_epoch": "broken"})
    assert sm.get_skill_mounts(sm.get_user_skills_sync("reader")) == {}
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([raw])))
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader")))

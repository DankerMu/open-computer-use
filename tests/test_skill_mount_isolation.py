# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
"""Exercise the registry-to-Docker handoff with real directories and a recording Docker client."""

import asyncio
import json
import secrets
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from tests.test_skill_config_refresh import skill_docker
from tests.test_skill_manager import GEN, OTHER, isolated_skill_cache, snapshot, upload, zip_of

OWNER = "owner@example.test"
READER = "reader@example.test"
ADMIN = "admin@example.test"
TARGET = "/mnt/skills/user/invoice"


def _archive(contents, name="invoice"):
    frontmatter = f"---\nname: {name}\ndescription: Invoices\n---\n".encode()
    script = f"print({contents!r})\n".encode()
    return zip_of([("SKILL.md", frontmatter + contents), ("scripts/run.py", script)])


def _query(entry):
    return sorted((key, entry[key]) for key in ("generation", "zip_sha256"))


class MountRegistry:
    """WebUI supplies per-user eligibility. Record the actual client requests on loopback."""

    def __init__(self, sm, client):
        self.sm = sm
        self.client = client
        self.lists = {}
        self.lookups = []
        self.downloads = []
        self.responses = {}
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()

    async def config(self, request):
        email = request.match_info["email"]
        self.lookups.append(email)
        entries = self.lists[email]
        if entries is None:
            return web.Response(status=503)
        return web.json_response({"email": email, "enabled_skills": entries})

    async def download(self, request):
        name = request.match_info["name"]
        self.downloads.append((name, sorted(request.query.items())))
        # Capture the bytes authorized at request time, even if another generation arrives first.
        status, body = self.responses[name]
        if not self.release.is_set() and not self.started.is_set():
            self.started.set()
            await self.release.wait()
        return web.Response(status=status, body=body, content_type="application/zip")

    async def refresh(self, email, entries):
        import app

        self.lists[email] = entries
        # Simulate a cold lookup so an outage exercises the persisted user configuration.
        self.sm._memory_cache.pop(email, None)
        before = len(self.lookups)
        result = await app.skill_mounts_endpoint(user_email=email)
        assert self.lookups[before] == email
        return result

    async def create(self, email):
        import docker_manager as dm
        import system_prompt

        chat = str(uuid.uuid4())
        previous = dm.current_user_email.set(email)
        before = self.client.containers.create.call_count
        try:
            await asyncio.to_thread(dm._create_container, chat, f"owui-chat-{chat}")
        finally:
            dm.current_user_email.reset(previous)
            system_prompt.invalidate_render_cache(chat)
        assert self.client.containers.create.call_count == before + 1
        volumes = self.client.containers.create.call_args.kwargs["volumes"]
        return {
            source: spec for source, spec in volumes.items()
            if spec["bind"].startswith("/mnt/skills/") or Path(source).is_relative_to(self.sm.SKILLS_CACHE_HOST_PATH)
        }

    async def launch(self, email, entries):
        advertised = await self.refresh(email, entries)
        volumes = await self.create(email)
        assert volumes == advertised
        return volumes

    def expected(self, generation, name="invoice"):
        source = self.sm.SKILLS_CACHE_HOST_PATH / "generations" / generation / name
        return {str(source): {"bind": f"/mnt/skills/user/{name}", "mode": "ro"}}


@asynccontextmanager
async def _registry(tmp_path, monkeypatch):
    sm = isolated_skill_cache(tmp_path, monkeypatch)
    # The same directory has different names inside the orchestrator and on the Docker host.
    sm.SKILLS_CACHE_HOST_PATH.symlink_to(sm.SKILLS_CACHE_DIR, target_is_directory=True)
    registry = MountRegistry(sm, skill_docker(monkeypatch, tmp_path))
    server = web.Application()
    server.router.add_get("/api/internal/user-config/{email}", registry.config)
    server.router.add_get("/api/internal/skills/{name}/download", registry.download)
    async with TestServer(server, host="127.0.0.1") as origin:
        monkeypatch.setattr(sm, "MCP_TOKENS_URL", str(origin.make_url("")).rstrip("/"))
        monkeypatch.setattr(sm, "MCP_TOKENS_API_KEY", secrets.token_hex(16))
        try:
            yield registry
        finally:
            registry.release.set()


def test_new_containers_only_mount_their_users_effective_packages(tmp_path, monkeypatch):
    async def scenario():
        async with _registry(tmp_path, monkeypatch) as registry:
            first, personal = _archive(b"shared"), _archive(b"personal", "report")
            invoice = upload(first)
            report = upload(personal, OTHER, "report")
            registry.responses.update(invoice=(200, first), report=(200, personal))
            assert await registry.launch(OWNER, [invoice]) == registry.expected(GEN)
            own = registry.expected(OTHER, "report")
            both = {**own, **registry.expected(GEN)}
            # The registry omits the shared item before addition, during disable and after revocation.
            for state, entries, expected in (
                ("not added", [report], own),
                ("added", [report, invoice], both),
                ("disabled", [report], own),
                ("enabled again", [report, invoice], both),
                ("revoked", [report], own),
                ("offline after revocation", None, own),
            ):
                assert await registry.launch(READER, entries) == expected, state
            assert await registry.launch(OWNER, [invoice]) == registry.expected(GEN)
            assert registry.downloads == [("invoice", _query(invoice)), ("report", _query(report))]

    asyncio.run(scenario())


@pytest.mark.parametrize("next_owner,identical", [(OWNER, False), (OWNER, True), (ADMIN, True)])
def test_private_recreation_and_edit_cannot_reach_an_existing_reader_source(
    tmp_path, monkeypatch, next_owner, identical
):
    async def scenario():
        async with _registry(tmp_path, monkeypatch) as registry:
            original = _archive(b"public")
            registry.responses["invoice"] = (200, original)
            old_entry = upload(original)
            owner_volumes = await registry.launch(OWNER, [old_entry])
            old_volumes = await registry.launch(READER, [old_entry])
            assert owner_volumes == old_volumes
            old_source, = map(Path, old_volumes)
            assert old_volumes[str(old_source)] == {"bind": TARGET, "mode": "ro"}
            original_tree = snapshot(old_source)
            assert original_tree["SKILL.md"].endswith(b"\npublic")
            old_inode = old_source.stat().st_ino

            # The owner's empty response is the gap between deletion and private recreation.
            assert await registry.launch(OWNER, []) == {}
            recreated = original if identical else _archive(b"private")
            registry.responses["invoice"] = (200, recreated)
            new_entry = upload(recreated, OTHER)
            new_volumes = await registry.launch(next_owner, [new_entry])
            new_source, = map(Path, new_volumes)
            assert snapshot(old_source) == original_tree
            assert new_source.is_dir()
            assert not new_source.samefile(old_source)
            assert old_volumes == registry.expected(GEN)
            assert new_volumes == registry.expected(OTHER)
            assert (new_source / "SKILL.md").read_bytes().endswith(b"\npublic" if identical else b"\nprivate")

            inode = new_source.stat().st_ino
            replacement = _archive(b"private edit")
            registry.responses["invoice"] = (200, replacement)
            edited = upload(replacement, OTHER)
            assert await registry.launch(next_owner, [edited]) == new_volumes
            assert new_source.stat().st_ino == inode
            assert (new_source / "SKILL.md").read_bytes().endswith(b"\nprivate edit")
            assert old_source.stat().st_ino == old_inode and snapshot(old_source) == original_tree
            index = json.loads(registry.sm.MANIFEST_PATH.read_text())
            for generation, entry in ((GEN, old_entry), (OTHER, edited)):
                assert index[f"generations/{generation}/invoice"]["sha256"] == entry["zip_sha256"]

            assert await registry.launch(READER, None) == old_volumes
            assert registry.downloads == [("invoice", _query(entry)) for entry in (old_entry, new_entry, edited)]
            # A cold reader without the first directory must not substitute the new one.
            old_source.rename(tmp_path / "original-source")
            registry.responses["invoice"] = (409, b"")
            assert await registry.refresh(READER, None) == {}
            assert registry.downloads[3:] == [("invoice", _query(old_entry))]
            assert await registry.create(READER) == {}
            assert all(call == ("invoice", _query(old_entry)) for call in registry.downloads[3:])
            assert snapshot(tmp_path / "original-source") == original_tree
            assert (new_source / "SKILL.md").read_bytes().endswith(b"\nprivate edit")
            assert await registry.launch(READER, []) == {}

    asyncio.run(scenario())


def test_old_download_finishing_last_cannot_replace_the_private_mount(tmp_path, monkeypatch):
    async def scenario():
        async with _registry(tmp_path, monkeypatch) as registry:
            original, private = _archive(b"public"), _archive(b"private")
            old_entry, new_entry = upload(original), upload(private, OTHER)
            registry.responses["invoice"] = (200, original)
            registry.release.clear()
            delayed = asyncio.create_task(registry.refresh(READER, [old_entry]))
            try:
                await asyncio.wait_for(registry.started.wait(), 3)
                registry.responses["invoice"] = (200, private)
                new_volumes = await registry.launch(OWNER, [new_entry])
                source, = map(Path, new_volumes)
                assert (source / "SKILL.md").read_bytes().endswith(b"\nprivate")
            finally:
                registry.release.set()
                old_volumes = await asyncio.wait_for(delayed, 3)
            assert (source / "SKILL.md").read_bytes().endswith(b"\nprivate")
            assert await registry.create(OWNER) == new_volumes == registry.expected(OTHER)
            assert await registry.create(READER) == old_volumes == registry.expected(GEN)
            old_source, = map(Path, old_volumes)
            assert (old_source / "SKILL.md").read_bytes().endswith(b"\npublic")
            assert registry.downloads == [("invoice", _query(old_entry)), ("invoice", _query(new_entry))]
            assert await registry.launch(READER, []) == {}
            assert await registry.launch(READER, None) == {}

    asyncio.run(scenario())

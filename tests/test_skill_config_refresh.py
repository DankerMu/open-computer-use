# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
"""A registry decision that cannot be saved must still fence earlier grants."""

import asyncio
import json
import os
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from tests import test_skill_manager
from tests.test_skill_manager import OLD_SHA, config_reply, prior_cache, serve_zip, upload

sm = test_skill_manager.sm
peer = test_skill_manager.peer


@pytest.fixture
def granted(sm):
    prior_cache(sm)
    entry = {**upload(b"zip"), "zip_sha256": OLD_SHA}
    sm._save_user_config_cache("reader", {"email": "reader", "enabled_skills": [entry]})
    assert sm.get_skill_mounts(sm.get_user_skills_sync("reader"))
    return entry


def _fail_publication(module, patch, fault):
    broken = MagicMock(side_effect=OSError("shared storage unavailable"))
    if fault == "read":
        patch.setattr(Path, "read_text", broken)
    elif fault == "lock":
        patch.setattr(module.fcntl, "flock", broken)
    else:
        patch.setattr(os, "replace", broken)
        patch.setattr(Path, "unlink", broken)
    return broken


@pytest.mark.parametrize("fault", ["read", "lock", "read-only"])
def test_failed_removal_cannot_restore_an_old_grant(sm, peer, granted, monkeypatch, fault):
    # The old worker is offline and has a warm cache when the peer sees the removal.
    serve_zip(sm, monkeypatch, None)
    pending = asyncio.run(sm.get_user_skills("reader"))
    assert sm.get_skill_mounts(pending)
    with monkeypatch.context() as patch:
        broken = None

        async def after_response():
            nonlocal broken
            broken = _fail_publication(peer, patch, fault)

        patch.setattr(peer.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([], after_response)))
        removed = asyncio.run(peer.get_user_skills("reader"))
        assert broken.called
        if fault == "read":
            broken.assert_called_once()

    assert peer.get_skill_mounts(removed) == {}
    assert sm.get_skill_mounts(pending) == {}
    for worker in (peer, sm):
        assert not [s for s in worker.get_user_skills_sync("reader") if s.category == "user"]
        assert worker.get_skill_mounts(asyncio.run(worker.get_user_skills("reader"))) == {}
        worker._memory_cache.clear()
        assert worker.get_skill_mounts(asyncio.run(worker.get_user_skills("reader"))) == {}
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([granted])))
    sm._memory_cache.clear()
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader")))
    assert peer.get_skill_mounts(peer.get_user_skills_sync("reader"))


def test_failed_newer_removal_blocks_a_late_older_reply(sm, peer, granted, monkeypatch):
    async def remove():
        with monkeypatch.context() as patch:
            async def fail_read():
                _fail_publication(peer, patch, "read")

            patch.setattr(peer.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([], fail_read)))
            await peer.get_user_skills("reader")

    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([granted], remove)))
    late = asyncio.run(sm.get_user_skills("reader"))
    assert not [s for s in late if s.category == "user"]
    assert sm.get_skill_mounts(late) == {}
    assert peer.get_skill_mounts(peer.get_user_skills_sync("reader")) == {}


def test_unreadable_start_does_not_erase_a_peer_decision(sm, peer, granted, monkeypatch):
    serve_zip(sm, monkeypatch, None)
    with monkeypatch.context() as patch:
        _fail_publication(sm, patch, "read")
        assert not [s for s in asyncio.run(sm.get_user_skills("reader")) if s.category == "user"]
    assert peer.get_skill_mounts(peer.get_user_skills_sync("reader"))
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader")))


@pytest.mark.parametrize("withdraw", [False, True])
def test_first_response_waits_for_peer_before_caching_a_prompt(sm, peer, granted, monkeypatch, withdraw):
    import system_prompt

    async def overlap():
        first_started, second_started, finish = asyncio.Event(), asyncio.Event(), asyncio.Event()

        async def first():
            first_started.set()
            await second_started.wait()

        async def second():
            second_started.set()
            await finish.wait()

        updated = {**granted, "description": "Updated invoice"}
        replies = [config_reply([updated], first), config_reply([] if withdraw else [updated], second)]

        async def first_published():
            path, = sm.USER_CONFIGS_DIR.glob("*.json")
            while json.loads(path.read_text())["enabled_skills"] != [updated]:
                await asyncio.sleep(0.005)

        monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(side_effect=replies))
        prompt = asyncio.create_task(system_prompt.render_system_prompt("overlap", "reader"))
        await asyncio.wait_for(first_started.wait(), 2)
        later = asyncio.create_task(peer.get_user_skills("reader"))
        try:
            await asyncio.wait_for(second_started.wait(), 2)
            # The first response must reach the shared file before the peer may finish.
            await asyncio.wait_for(first_published(), 2)
            done, _ = await asyncio.wait({prompt}, timeout=0.05)
        finally:
            finish.set()
        await asyncio.wait_for(later, 2)
        result = await asyncio.wait_for(prompt, 2)
        assert not done, "the in-flight response became a cached prompt"
        assert ("/mnt/skills/user/invoice/SKILL.md" in result) is not withdraw
        assert result == await system_prompt.render_system_prompt("overlap", "reader")
        assert bool(sm.get_skill_mounts(sm.get_user_skills_sync("reader"))) is not withdraw

    system_prompt.invalidate_render_cache("overlap")
    try:
        asyncio.run(overlap())
    finally:
        system_prompt.invalidate_render_cache("overlap")


@pytest.fixture
def warm(sm, granted, monkeypatch):
    serve_zip(sm, monkeypatch, None)
    skills = asyncio.run(sm.get_user_skills("reader"))
    assert sm.get_skill_mounts(skills)
    return skills


async def _during_refresh(peer, granted, monkeypatch, check, *, cancel=False):
    started, release = asyncio.Event(), asyncio.Event()

    async def hold():
        started.set()
        await release.wait()

    monkeypatch.setattr(peer.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([granted], hold)))
    refresh = asyncio.create_task(peer.get_user_skills("reader"))
    try:
        await asyncio.wait_for(started.wait(), 2)
        await asyncio.wait_for(check(), 3)
    finally:
        if cancel:
            refresh.cancel()
            with pytest.raises(asyncio.CancelledError):
                await refresh
        else:
            release.set()
            await asyncio.wait_for(refresh, 2)


def skill_docker(monkeypatch, tmp_path):
    """Capture Docker creation without replacing skill lookup, mount selection or file discovery."""
    import docker_manager as dm
    import uploads
    from tests.orchestrator.test_lifecycle import _docker

    client = _docker()
    monkeypatch.setattr(dm, "get_docker_client", lambda: client)
    monkeypatch.setattr(dm, "BASE_DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(uploads, "BASE_DATA_DIR", dm.BASE_DATA_DIR)
    monkeypatch.setattr(dm, "ENABLE_NETWORK", False)
    monkeypatch.delenv("OCU_SANDBOX_DNS", raising=False)
    return client


def test_pending_refresh_prevents_permanent_missing_container_mount(sm, peer, granted, warm, monkeypatch, tmp_path):
    import docker_manager as dm
    import system_prompt
    from tests.orchestrator.test_lifecycle import CHAT

    client = skill_docker(monkeypatch, tmp_path)

    def create():
        email = dm.current_user_email.set("reader")
        try:
            dm._create_container(CHAT, f"owui-chat-{CHAT}")
        finally:
            dm.current_user_email.reset(email)

    async def check():
        with pytest.raises(dm.LaunchFailed) as retry:
            await asyncio.to_thread(create)
        assert retry.value.status_code == 503
        client.containers.create.assert_not_called()

    try:
        asyncio.run(_during_refresh(peer, granted, monkeypatch, check))
        create()
    finally:
        system_prompt.invalidate_render_cache(CHAT)
    volumes = client.containers.create.call_args.kwargs["volumes"]
    assert volumes[str(sm.SKILLS_CACHE_HOST_PATH / test_skill_manager.KEY)] == {
        "bind": "/mnt/skills/user/invoice", "mode": "ro"
    }


@pytest.mark.parametrize("path", ["/system-prompt", "/skill-mounts", "/skill-list"])
def test_peer_timeout_is_retryable_and_does_not_cache_an_empty_answer(
    sm, peer, granted, warm, monkeypatch, path
):
    import secrets
    import app
    import system_prompt
    from fastapi.testclient import TestClient

    key = secrets.token_hex()
    monkeypatch.setenv("OCU_INTERNAL_TOKEN", key)
    client = TestClient(app.app, headers={"Authorization": f"Bearer {key}"})
    monkeypatch.setattr(sm, "API_TIMEOUT", 0.05)
    system_prompt.invalidate_render_cache()

    def fetch():
        return client.get(path, params={"user_email": "reader"})

    async def check():
        response = await asyncio.to_thread(fetch)
        assert response.status_code == 503
        assert response.headers["retry-after"] == "1"

    try:
        asyncio.run(_during_refresh(peer, granted, monkeypatch, check))
        response = fetch()
        assert response.status_code == 200
        assert "/mnt/skills/user/invoice" in response.text
    finally:
        system_prompt.invalidate_render_cache()
        client.close()


def test_pending_mount_recheck_and_cancelled_refresh_remain_distinct(sm, peer, granted, warm, monkeypatch):
    async def check():
        with pytest.raises(sm.SkillRefreshPending, match="refresh"):
            sm.get_skill_mounts(warm)

    asyncio.run(_during_refresh(peer, granted, monkeypatch, check, cancel=True))
    sm._memory_cache.clear()
    assert sm.get_skill_mounts(sm.get_user_skills_sync("reader")) == {}
    monkeypatch.setattr(sm.aiohttp.ClientSession, "get", MagicMock(return_value=config_reply([granted])))
    assert sm.get_skill_mounts(asyncio.run(sm.get_user_skills("reader")))

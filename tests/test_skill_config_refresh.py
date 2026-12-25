# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2025 Open Computer Use Contributors
"""A registry decision that cannot be saved must still fence earlier grants."""

import asyncio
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

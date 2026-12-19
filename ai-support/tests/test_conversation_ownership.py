"""A stored conversation is only ever continued by the account that owns it (SupportConversation."userId").

Another account's id, and any id sent without a signed-in user, is refused with the same 404 as an
unknown id, before anything is read from or written to that conversation.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import HTTPException

from app.routes.chat import CONVERSATION_NOT_FOUND, EPHEMERAL, resolve_conversation

OWNER = "user-1"
CONV = "conv-of-user-1"


@pytest.fixture
def owned_db(mock_db):
    """get_conversation behaves like the real query: a row only for the owner's id."""
    async def get_conversation(conversation_id, user_id):
        return {"id": CONV, "userId": OWNER} if conversation_id == CONV and user_id == OWNER else None

    mock_db.get_conversation = AsyncMock(side_effect=get_conversation)
    mock_db.create_conversation = AsyncMock(return_value="conv-new")
    return mock_db


# ── resolve_conversation ─────────────────────────────────────────────


@pytest.mark.asyncio
async def test_the_owner_continues_their_conversation(owned_db):
    assert await resolve_conversation(owned_db, CONV, OWNER) == CONV
    owned_db.create_conversation.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("caller", ["user-2", None], ids=["another account", "signed out"])
async def test_someone_else_is_refused(owned_db, caller):
    with pytest.raises(HTTPException) as err:
        await resolve_conversation(owned_db, CONV, caller)
    assert err.value.status_code == 404
    assert err.value.detail == CONVERSATION_NOT_FOUND
    owned_db.create_conversation.assert_not_awaited()


@pytest.mark.asyncio
async def test_unknown_and_foreign_ids_get_the_same_answer(owned_db):
    """No way to probe whether an id exists."""
    answers = []
    for conv in (CONV, "no-such-conversation"):
        with pytest.raises(HTTPException) as err:
            await resolve_conversation(owned_db, conv, "user-2")
        answers.append((err.value.status_code, err.value.detail))
    assert answers[0] == answers[1]


@pytest.mark.asyncio
@pytest.mark.parametrize("requested", [None, "", EPHEMERAL])
async def test_no_conversation_starts_one_when_signed_in(owned_db, requested):
    assert await resolve_conversation(owned_db, requested, "user-2") == "conv-new"
    owned_db.create_conversation.assert_awaited_once_with("user-2")


@pytest.mark.asyncio
@pytest.mark.parametrize("requested", [None, EPHEMERAL])
async def test_signed_out_without_a_conversation_is_answered_but_not_stored(owned_db, requested):
    assert await resolve_conversation(owned_db, requested, None) == EPHEMERAL
    owned_db.get_conversation.assert_not_awaited()
    owned_db.create_conversation.assert_not_awaited()


# ── Through the HTTP routes ──────────────────────────────────────────


@asynccontextmanager
async def client_as(settings, db, user_id):
    from app import main

    with patch.object(main, "settings", settings), patch.object(main, "db", db), \
            patch("app.routes.chat.get_current_user", new_callable=AsyncMock, return_value=user_id), \
            patch("app.routes.history.get_current_user", new_callable=AsyncMock, return_value=user_id):
        transport = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/support/chat", "/api/support/chat/stream"])
@pytest.mark.parametrize("caller", ["user-2", None], ids=["another account", "signed out"])
async def test_chat_refuses_a_conversation_the_caller_does_not_own(settings, owned_db, path, caller):
    async with client_as(settings, owned_db, caller) as client:
        r = await client.post(path, json={"message": "what did I ask before?", "conversation_id": CONV})

    assert r.status_code == 404
    assert r.json()["detail"] == CONVERSATION_NOT_FOUND
    # Nothing of the owner's conversation was read, and nothing was written to it.
    owned_db.get_recent_messages.assert_not_awaited()
    owned_db.count_user_messages.assert_not_awaited()
    owned_db.add_message.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("caller,status", [("user-2", 404), (None, 401)], ids=["another account", "signed out"])
async def test_history_refuses_a_conversation_the_caller_does_not_own(settings, owned_db, caller, status):
    async with client_as(settings, owned_db, caller) as client:
        r = await client.get("/api/support/history", params={"conversation_id": CONV})

    assert r.status_code == status
    owned_db.get_conversation_messages.assert_not_awaited()

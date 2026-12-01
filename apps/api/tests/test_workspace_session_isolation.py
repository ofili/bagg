import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.domains.auth.models import User, UserSession
from app.domains.auth.service import AuthService, hash_session_token
from app.domains.workspaces.models import Workspace


@pytest.mark.asyncio
async def test_workspace_switch_isolated_per_session(db_session):
    suffix = uuid.uuid4().hex

    user = User(
        email=f"workspace-session-{suffix}@example.com",
        is_active=True,
    )
    db_session.add(user)
    await db_session.flush()

    workspace_a = Workspace(
        owner_id=user.id,
        name="Workspace A",
        business_name="Business A",
    )
    workspace_b = Workspace(
        owner_id=user.id,
        name="Workspace B",
        business_name="Business B",
    )
    db_session.add_all([workspace_a, workspace_b])
    await db_session.flush()

    now = datetime.now(UTC)
    token_a = f"session-a-{suffix}"
    token_b = f"session-b-{suffix}"

    session_a = UserSession(
        id=hash_session_token(token_a),
        user_id=user.id,
        workspace_id=workspace_a.id,
        expires_at=now + timedelta(days=30),
    )
    session_b = UserSession(
        id=hash_session_token(token_b),
        user_id=user.id,
        workspace_id=workspace_a.id,
        expires_at=now + timedelta(days=30),
    )
    db_session.add_all([session_a, session_b])
    await db_session.commit()

    service = AuthService(db_session)

    activated = await service.activate_workspace(
        raw_session_token=token_a,
        user_id=user.id,
        workspace_id=workspace_b.id,
    )

    assert activated is not None
    assert activated.id == workspace_b.id

    resolved_a = await service.get_user_from_session(token_a)
    resolved_b = await service.get_user_from_session(token_b)

    assert resolved_a is not None
    assert resolved_b is not None

    assert resolved_a[1].id == workspace_b.id
    assert resolved_b[1].id == workspace_a.id


@pytest.mark.asyncio
async def test_workspace_switch_rejects_another_users_workspace(db_session):
    suffix = uuid.uuid4().hex

    user_a = User(
        email=f"workspace-owner-a-{suffix}@example.com",
        is_active=True,
    )
    user_b = User(
        email=f"workspace-owner-b-{suffix}@example.com",
        is_active=True,
    )
    db_session.add_all([user_a, user_b])
    await db_session.flush()

    workspace_a = Workspace(
        owner_id=user_a.id,
        name="Owner A",
        business_name="Business A",
    )
    workspace_b = Workspace(
        owner_id=user_b.id,
        name="Owner B",
        business_name="Business B",
    )
    db_session.add_all([workspace_a, workspace_b])
    await db_session.flush()

    token = f"session-{suffix}"
    session = UserSession(
        id=hash_session_token(token),
        user_id=user_a.id,
        workspace_id=workspace_a.id,
        expires_at=datetime.now(UTC) + timedelta(days=30),
    )
    db_session.add(session)
    await db_session.commit()

    result = await AuthService(db_session).activate_workspace(
        raw_session_token=token,
        user_id=user_a.id,
        workspace_id=workspace_b.id,
    )

    assert result is None

    resolved = await AuthService(db_session).get_user_from_session(token)
    assert resolved is not None
    assert resolved[1].id == workspace_a.id


@pytest.mark.asyncio
async def test_session_without_active_workspace_fails_closed(db_session):
    suffix = uuid.uuid4().hex

    user = User(
        email=f"workspace-missing-{suffix}@example.com",
        is_active=True,
    )
    db_session.add(user)
    await db_session.flush()

    token = f"session-{suffix}"
    session = UserSession(
        id=hash_session_token(token),
        user_id=user.id,
        workspace_id=None,
        expires_at=datetime.now(UTC) + timedelta(days=30),
    )
    db_session.add(session)
    await db_session.commit()

    result = await AuthService(db_session).get_user_from_session(token)

    assert result is None


from datetime import UTC, datetime, timedelta

from app.domains.auth.models import User, UserSession
from app.domains.auth.service import AuthService, hash_session_token
from app.domains.team.models import WorkspaceMembership
from app.domains.workspaces.models import Workspace


async def _create_workspace_session(
    db_session,
    *,
    member_status: str | None,
):
    owner = User(
        email="owner@example.com",
        full_name="Workspace Owner",
        is_active=True,
    )
    member = User(
        email="member@example.com",
        full_name="Workspace Member",
        is_active=True,
    )
    db_session.add_all([owner, member])
    await db_session.flush()

    workspace = Workspace(
        owner_id=owner.id,
        name="Test Workspace",
        business_name="Test Business",
        brand_color="#10B981",
        country="NG",
        default_currency="NGN",
    )
    db_session.add(workspace)
    await db_session.flush()

    if member_status is not None:
        db_session.add(
            WorkspaceMembership(
                workspace_id=workspace.id,
                user_id=member.id,
                role="member",
                status=member_status,
                removed_at=(
                    datetime.now(UTC)
                    if member_status == "removed"
                    else None
                ),
            )
        )

    raw_token = "team-auth-test-session-token"
    db_session.add(
        UserSession(
            id=hash_session_token(raw_token),
            user_id=member.id,
            workspace_id=workspace.id,
            expires_at=datetime.now(UTC) + timedelta(days=10),
        )
    )

    await db_session.flush()

    return member, workspace, raw_token


async def test_active_member_can_resolve_workspace_session(db_session):
    _member, workspace, token = await _create_workspace_session(
        db_session,
        member_status="active",
    )

    result = await AuthService(db_session).get_user_from_session(token)

    assert result is not None
    user, resolved_workspace = result
    assert user.email == "member@example.com"
    assert resolved_workspace.id == workspace.id


async def test_removed_member_cannot_resolve_workspace_session(db_session):
    await _create_workspace_session(
        db_session,
        member_status="removed",
    )

    result = await AuthService(db_session).get_user_from_session(
        "team-auth-test-session-token"
    )

    assert result is None


async def test_non_member_cannot_resolve_workspace_session(db_session):
    await _create_workspace_session(
        db_session,
        member_status=None,
    )

    result = await AuthService(db_session).get_user_from_session(
        "team-auth-test-session-token"
    )

    assert result is None


async def test_workspace_owner_does_not_need_membership_row(db_session):
    owner = User(
        email="owner-only@example.com",
        full_name="Owner",
        is_active=True,
    )
    db_session.add(owner)
    await db_session.flush()

    workspace = Workspace(
        owner_id=owner.id,
        name="Owner Workspace",
        business_name="Owner Business",
        brand_color="#10B981",
        country="NG",
        default_currency="NGN",
    )
    db_session.add(workspace)
    await db_session.flush()

    token = "owner-session-test-token"
    db_session.add(
        UserSession(
            id=hash_session_token(token),
            user_id=owner.id,
            workspace_id=workspace.id,
            expires_at=datetime.now(UTC) + timedelta(days=10),
        )
    )
    await db_session.flush()

    result = await AuthService(db_session).get_user_from_session(token)

    assert result is not None
    assert result[0].id == owner.id
    assert result[1].id == workspace.id

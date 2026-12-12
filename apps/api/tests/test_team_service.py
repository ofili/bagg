
import hashlib
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.domains.auth.models import User
from app.domains.team.models import WorkspaceInvitation, WorkspaceMembership
from app.domains.team.service import (
    TeamConflictError,
    TeamEntitlementError,
    TeamSeatLimitError,
    TeamService,
)
from app.domains.workspaces.models import Workspace

def _team_entitlements(monkeypatch, *, enabled: bool, limit: int):
    async def fake_get_workspace_entitlements(*, db, workspace):
        return {
            "entitlements": {
                "team.enabled": enabled,
                "team.members.limit": limit,
            }
        }

    monkeypatch.setattr(
        "app.domains.team.service.get_workspace_entitlements",
        fake_get_workspace_entitlements,
    )

async def _create_workspace(db_session):
    suffix = uuid.uuid4().hex

    owner = User(
        email=f"owner-{suffix}@example.com",
        full_name="Workspace Owner",
        is_active=True,
    )
    member = User(
        email=f"member-{suffix}@example.com",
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

    return owner, member, workspace

@pytest.mark.asyncio
async def test_expired_invitation_is_persisted_before_conflict(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=True, limit=3)
    owner, member, workspace = await _create_workspace(db_session)

    token = f"expired-{uuid.uuid4().hex}"
    invitation = WorkspaceInvitation(
        workspace_id=workspace.id,
        email=member.email,
        normalized_email=member.email.casefold(),
        role="member",
        token_hash=hashlib.sha256(token.encode("utf-8")).hexdigest(),
        status="pending",
        invited_by_user_id=owner.id,
        expires_at=datetime.now(UTC) - timedelta(minutes=1),
    )
    db_session.add(invitation)
    await db_session.commit()

    with pytest.raises(TeamConflictError, match="expired"):
        await TeamService(db_session).accept_invitation(
            actor=member,
            token=token,
        )

    await db_session.refresh(invitation)
    assert invitation.status == "expired"

@pytest.mark.asyncio
async def test_downgrade_preserves_member_visibility_and_removal(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=False, limit=0)
    owner, member, workspace = await _create_workspace(db_session)

    membership = WorkspaceMembership(
        workspace_id=workspace.id,
        user_id=member.id,
        role="member",
        status="active",
        invited_by_user_id=owner.id,
        joined_at=datetime.now(UTC),
    )
    db_session.add(membership)
    await db_session.commit()

    service = TeamService(db_session)

    overview = await service.list_team(
        workspace_id=workspace.id,
        actor=owner,
    )

    visible_member_ids = {
        item["user_id"]
        for item in overview["members"]
    }
    assert member.id in visible_member_ids
    assert overview["seats"]["enabled"] is False
    assert overview["seats"]["limit"] == 0

    removed = await service.remove_member(
        workspace_id=workspace.id,
        membership_id=membership.id,
        actor=owner,
    )

    assert removed.status == "removed"

@pytest.mark.asyncio
async def test_downgrade_blocks_new_invitations(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=False, limit=0)
    owner, _member, workspace = await _create_workspace(db_session)

    with pytest.raises(TeamEntitlementError):
        await TeamService(db_session).create_invitation(
            workspace_id=workspace.id,
            actor=owner,
            email=f"new-{uuid.uuid4().hex}@example.com",
            role="member",
        )

@pytest.mark.asyncio
async def test_pending_invitation_reserves_a_team_seat(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=True, limit=1)
    owner, _member, workspace = await _create_workspace(db_session)

    # Prevent the test from creating a real email-outbox record.
    monkeypatch.setattr(
        "app.domains.team.service.enqueue_email",
        lambda *args, **kwargs: None,
    )

    await TeamService(db_session).create_invitation(
        workspace_id=workspace.id,
        actor=owner,
        email=f"invite-{uuid.uuid4().hex}@example.com",
        role="member",
    )

    with pytest.raises(TeamSeatLimitError) as error:
        await TeamService(db_session).create_invitation(
            workspace_id=workspace.id,
            actor=owner,
            email=f"second-{uuid.uuid4().hex}@example.com",
            role="member",
        )
    
    assert error.type is TeamSeatLimitError

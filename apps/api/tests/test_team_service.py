
"""Workspace team service regression tests."""

import hashlib
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.domains.auth.models import User
from app.domains.team.models import WorkspaceInvitation, WorkspaceMembership
from app.domains.team.service import (
    TeamConflictError,
    TeamEntitlementError,
    TeamPermissionError,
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


def _make_invitation(
    *,
    workspace: Workspace,
    owner: User,
    email: str,
    token: str,
    role: str = "member",
    expires_at: datetime | None = None,
) -> WorkspaceInvitation:
    return WorkspaceInvitation(
        workspace_id=workspace.id,
        email=email,
        normalized_email=email.casefold(),
        role=role,
        token_hash=hashlib.sha256(token.encode("utf-8")).hexdigest(),
        status="pending",
        invited_by_user_id=owner.id,
        expires_at=expires_at or (
            datetime.now(UTC) + timedelta(days=7)
        ),
    )


@pytest.mark.asyncio
async def test_expired_invitation_is_persisted_before_conflict(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=True, limit=3)
    owner, member, workspace = await _create_workspace(db_session)

    workspace_id = workspace.id
    token = f"expired-{uuid.uuid4().hex}"

    invitation = WorkspaceInvitation(
        workspace_id=workspace_id,
        email=member.email,
        normalized_email=member.email.casefold(),
        role="member",
        token_hash=hashlib.sha256(token.encode("utf-8")).hexdigest(),
        status="pending",
        invited_by_user_id=owner.id,
        expires_at=datetime.now(UTC) - timedelta(minutes=1),
    )

    db_session.add(invitation)
    await db_session.flush()
    invitation_id = invitation.id
    await db_session.commit()

    await db_session.refresh(member)

    with pytest.raises(TeamConflictError, match="expired"):
        await TeamService(db_session).accept_invitation(
            actor=member,
            token=token,
        )

    persisted = await db_session.scalar(
        select(WorkspaceInvitation).where(
            WorkspaceInvitation.id == invitation_id
        )
    )
    assert persisted is not None
    assert persisted.status == "expired"


@pytest.mark.asyncio
async def test_downgrade_preserves_member_visibility_and_removal(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=False, limit=0)
    owner, member, workspace = await _create_workspace(db_session)

    workspace_id = workspace.id
    member_id = member.id

    membership = WorkspaceMembership(
        workspace_id=workspace_id,
        user_id=member_id,
        role="member",
        status="active",
        invited_by_user_id=owner.id,
        joined_at=datetime.now(UTC),
    )
    db_session.add(membership)
    await db_session.flush()
    membership_id = membership.id
    await db_session.commit()

    await db_session.refresh(owner)

    service = TeamService(db_session)

    overview = await service.list_team(
        workspace_id=workspace_id,
        actor=owner,
    )

    visible_member_ids = {
        item["user_id"]
        for item in overview["members"]
    }

    assert member_id in visible_member_ids
    assert overview["seats"]["enabled"] is False
    assert overview["seats"]["limit"] == 0

    # list_team commits its transaction, so refresh the actor before reuse.
    await db_session.refresh(owner)

    removed = await service.remove_member(
        workspace_id=workspace_id,
        membership_id=membership_id,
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

    workspace_id = workspace.id
    await db_session.commit()
    await db_session.refresh(owner)

    with pytest.raises(TeamEntitlementError):
        await TeamService(db_session).create_invitation(
            workspace_id=workspace_id,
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

    workspace_id = workspace.id

    monkeypatch.setattr(
        "app.domains.team.service.enqueue_email",
        lambda *args, **kwargs: None,
    )

    await db_session.commit()
    await db_session.refresh(owner)

    await TeamService(db_session).create_invitation(
        workspace_id=workspace_id,
        actor=owner,
        email=f"invite-{uuid.uuid4().hex}@example.com",
        role="member",
    )

    # create_invitation commits; refresh the actor before reusing it.
    await db_session.refresh(owner)

    with pytest.raises(TeamSeatLimitError):
        await TeamService(db_session).create_invitation(
            workspace_id=workspace_id,
            actor=owner,
            email=f"second-{uuid.uuid4().hex}@example.com",
            role="member",
        )


@pytest.mark.asyncio
async def test_invitation_acceptance_creates_membership_and_is_single_use(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=True, limit=3)
    owner, member, workspace = await _create_workspace(db_session)

    workspace_id = workspace.id
    member_id = member.id
    token = f"accept-{uuid.uuid4().hex}"

    invitation = _make_invitation(
        workspace=workspace,
        owner=owner,
        email=member.email,
        token=token,
    )

    db_session.add(invitation)
    await db_session.flush()
    invitation_id = invitation.id
    await db_session.commit()

    await db_session.refresh(member)

    _accepted_workspace, membership = (
        await TeamService(db_session).accept_invitation(
            actor=member,
            token=token,
        )
    )

    assert membership.workspace_id == workspace_id
    assert membership.user_id == member_id
    assert membership.status == "active"
    assert membership.role == "member"

    persisted_invitation = await db_session.scalar(
        select(WorkspaceInvitation).where(
            WorkspaceInvitation.id == invitation_id
        )
    )
    assert persisted_invitation is not None
    assert persisted_invitation.status == "accepted"
    assert persisted_invitation.accepted_by_user_id == member_id
    assert persisted_invitation.accepted_at is not None

    # Acceptance commits and expires other ORM instances.
    await db_session.refresh(member)

    with pytest.raises(
        TeamConflictError,
        match="no longer pending",
    ):
        await TeamService(db_session).accept_invitation(
            actor=member,
            token=token,
        )


@pytest.mark.asyncio
async def test_invitation_acceptance_requires_matching_email(
    db_session,
):
    owner, _member, workspace = await _create_workspace(db_session)

    wrong_user = User(
        email=f"wrong-{uuid.uuid4().hex}@example.com",
        full_name="Wrong User",
        is_active=True,
    )
    db_session.add(wrong_user)
    await db_session.flush()

    token = f"email-check-{uuid.uuid4().hex}"
    invitation = _make_invitation(
        workspace=workspace,
        owner=owner,
        email=f"invited-{uuid.uuid4().hex}@example.com",
        token=token,
    )

    db_session.add(invitation)
    await db_session.flush()

    # Generated primary keys are available only after flush.
    invitation_id = invitation.id
    workspace_id = workspace.id
    wrong_user_id = wrong_user.id

    await db_session.commit()
    await db_session.refresh(wrong_user)

    with pytest.raises(TeamPermissionError, match="email address"):
        await TeamService(db_session).accept_invitation(
            actor=wrong_user,
            token=token,
        )

    persisted_invitation = await db_session.scalar(
        select(WorkspaceInvitation).where(
            WorkspaceInvitation.id == invitation_id
        )
    )
    assert persisted_invitation is not None
    assert persisted_invitation.status == "pending"

    membership = await db_session.scalar(
        select(WorkspaceMembership).where(
            WorkspaceMembership.workspace_id == workspace_id,
            WorkspaceMembership.user_id == wrong_user_id,
        )
    )
    assert membership is None


@pytest.mark.asyncio
async def test_revoked_invitation_cannot_be_accepted(
    db_session,
):
    owner, member, workspace = await _create_workspace(db_session)

    workspace_id = workspace.id
    member_id = member.id
    token = f"revoke-{uuid.uuid4().hex}"

    invitation = _make_invitation(
        workspace=workspace,
        owner=owner,
        email=member.email,
        token=token,
    )

    db_session.add(invitation)
    await db_session.flush()

    # Capture the generated ID after flush, before the commit expires it.
    invitation_id = invitation.id
    await db_session.commit()

    await db_session.refresh(owner)

    revoked = await TeamService(db_session).revoke_invitation(
        workspace_id=workspace_id,
        invitation_id=invitation_id,
        actor=owner,
    )

    assert revoked.status == "revoked"
    assert revoked.revoked_at is not None

    await db_session.refresh(member)

    with pytest.raises(
        TeamConflictError,
        match="no longer pending",
    ):
        await TeamService(db_session).accept_invitation(
            actor=member,
            token=token,
        )

    persisted_invitation = await db_session.scalar(
        select(WorkspaceInvitation).where(
            WorkspaceInvitation.id == invitation_id
        )
    )
    assert persisted_invitation is not None
    assert persisted_invitation.status == "revoked"

    membership = await db_session.scalar(
        select(WorkspaceMembership).where(
            WorkspaceMembership.workspace_id == workspace_id,
            WorkspaceMembership.user_id == member_id,
        )
    )
    assert membership is None


@pytest.mark.asyncio
async def test_regular_member_cannot_manage_workspace_team(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=True, limit=3)
    owner, member, workspace = await _create_workspace(db_session)

    workspace_id = workspace.id

    membership = WorkspaceMembership(
        workspace_id=workspace_id,
        user_id=member.id,
        role="member",
        status="active",
        invited_by_user_id=owner.id,
        joined_at=datetime.now(UTC),
    )
    db_session.add(membership)
    await db_session.commit()

    await db_session.refresh(member)

    service = TeamService(db_session)

    with pytest.raises(TeamPermissionError):
        await service.list_team(
            workspace_id=workspace_id,
            actor=member,
        )

    # The failed service operation rolls back and expires ORM instances.
    await db_session.refresh(member)

    with pytest.raises(TeamPermissionError):
        await service.create_invitation(
            workspace_id=workspace_id,
            actor=member,
            email=f"unauthorised-{uuid.uuid4().hex}@example.com",
            role="member",
        )


@pytest.mark.asyncio
async def test_admin_cannot_appoint_or_remove_another_admin(
    db_session,
    monkeypatch,
):
    _team_entitlements(monkeypatch, enabled=True, limit=5)

    owner, _member, workspace = await _create_workspace(db_session)

    suffix = uuid.uuid4().hex

    admin = User(
        email=f"admin-{suffix}@example.com",
        full_name="Workspace Admin",
        is_active=True,
    )
    other_admin = User(
        email=f"other-admin-{suffix}@example.com",
        full_name="Other Admin",
        is_active=True,
    )
    db_session.add_all([admin, other_admin])
    await db_session.flush()

    workspace_id = workspace.id
    admin_id = admin.id
    other_admin_id = other_admin.id

    admin_membership = WorkspaceMembership(
        workspace_id=workspace_id,
        user_id=admin_id,
        role="admin",
        status="active",
        invited_by_user_id=owner.id,
        joined_at=datetime.now(UTC),
    )
    other_admin_membership = WorkspaceMembership(
        workspace_id=workspace_id,
        user_id=other_admin_id,
        role="admin",
        status="active",
        invited_by_user_id=owner.id,
        joined_at=datetime.now(UTC),
    )
    db_session.add_all([admin_membership, other_admin_membership])
    await db_session.flush()

    admin_membership_id = admin_membership.id
    other_admin_membership_id = other_admin_membership.id

    await db_session.commit()

    monkeypatch.setattr(
        "app.domains.team.service.enqueue_email",
        lambda *args, **kwargs: None,
    )

    await db_session.refresh(admin)

    service = TeamService(db_session)

    # Admins may invite ordinary members but cannot appoint other admins.
    with pytest.raises(
        TeamPermissionError,
        match="cannot appoint other admins",
    ):
        await service.create_invitation(
            workspace_id=workspace_id,
            actor=admin,
            email=f"new-admin-{suffix}@example.com",
            role="admin",
        )

    await db_session.refresh(admin)

    # Admins cannot remove another admin.
    with pytest.raises(
        TeamPermissionError,
        match="cannot remove another team admin",
    ):
        await service.remove_member(
            workspace_id=workspace_id,
            membership_id=other_admin_membership_id,
            actor=admin,
        )

    await db_session.refresh(admin)

    # Admins cannot change another member's role.
    with pytest.raises(
        TeamPermissionError,
        match="Only the workspace owner",
    ):
        await service.change_member_role(
            workspace_id=workspace_id,
            membership_id=admin_membership_id,
            actor=admin,
            role="member",
        )

    # The owner retains authority to change an admin's role.
    await db_session.refresh(owner)

    changed = await service.change_member_role(
        workspace_id=workspace_id,
        membership_id=other_admin_membership_id,
        actor=owner,
        role="member",
    )

    assert changed.role == "member"

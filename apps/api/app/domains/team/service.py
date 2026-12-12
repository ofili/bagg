
"""Workspace team membership and invitation lifecycle."""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from html import escape
from urllib.parse import urlencode

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.domains.auth.models import User
from app.domains.email.service import enqueue_email
from app.domains.entitlements.service import get_workspace_entitlements
from app.domains.team.models import WorkspaceInvitation, WorkspaceMembership
from app.domains.workspaces.models import Workspace


INVITATION_TTL = timedelta(days=7)
VALID_ROLES = frozenset({"admin", "member"})


class TeamError(Exception):
    """Base exception for workspace team operations."""


class TeamNotFoundError(TeamError):
    pass


class TeamPermissionError(TeamError):
    pass


class TeamEntitlementError(TeamError):
    pass


class TeamSeatLimitError(TeamError):
    pass


class TeamConflictError(TeamError):
    pass


class TeamValidationError(TeamError):
    pass


def _now() -> datetime:
    return datetime.now(UTC)


def _normalise_email(email: str) -> str:
    return email.strip().casefold()


def _hash_invitation_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def _lock_workspace(
    db: AsyncSession,
    workspace_id: str,
) -> Workspace:
    result = await db.execute(
        select(Workspace)
        .where(Workspace.id == workspace_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    workspace = result.scalar_one_or_none()

    if workspace is None:
        raise TeamNotFoundError("Workspace not found.")

    return workspace


async def _expire_pending_invitations(
    db: AsyncSession,
    workspace_id: str,
    now: datetime,
) -> None:
    result = await db.execute(
        select(WorkspaceInvitation)
        .where(
            WorkspaceInvitation.workspace_id == workspace_id,
            WorkspaceInvitation.status == "pending",
            WorkspaceInvitation.expires_at <= now,
        )
        .with_for_update()
    )

    for invitation in result.scalars().all():
        invitation.status = "expired"
        invitation.updated_at = now


async def _seat_state(
    db: AsyncSession,
    workspace: Workspace,
    *,
    now: datetime | None = None,
) -> dict:
    current_time = now or _now()

    await _expire_pending_invitations(
        db,
        workspace.id,
        current_time,
    )

    await db.flush()

    snapshot = await get_workspace_entitlements(
        db=db,
        workspace=workspace,
    )
    entitlements = snapshot["entitlements"]

    enabled = entitlements.get("team.enabled") is True
    limit = entitlements.get("team.members.limit", 0)

    if type(limit) is not int or limit < 0:
        raise TeamEntitlementError(
            "The workspace has an invalid team seat entitlement."
        )

    active_result = await db.execute(
        select(func.count(WorkspaceMembership.id)).where(
            WorkspaceMembership.workspace_id == workspace.id,
            WorkspaceMembership.status == "active",
        )
    )
    active_count = int(active_result.scalar_one() or 0)

    pending_result = await db.execute(
        select(func.count(WorkspaceInvitation.id)).where(
            WorkspaceInvitation.workspace_id == workspace.id,
            WorkspaceInvitation.status == "pending",
            WorkspaceInvitation.expires_at > current_time,
        )
    )
    pending_count = int(pending_result.scalar_one() or 0)

    return {
        "enabled": enabled,
        "limit": limit,
        "active": active_count,
        "pending": pending_count,
        "available": max(0, limit - active_count - pending_count),
        "total_used": active_count + pending_count,
    }


async def _require_team_entitlement(
    db: AsyncSession,
    workspace: Workspace,
) -> dict:
    state = await _seat_state(db, workspace)

    if not state["enabled"] or state["limit"] < 1:
        raise TeamEntitlementError(
            "Workspace Team is available on the Professional plan."
        )

    return state


async def _get_actor_membership(
    db: AsyncSession,
    workspace: Workspace,
    actor: User,
) -> WorkspaceMembership | None:
    if workspace.owner_id == actor.id:
        return None

    result = await db.execute(
        select(WorkspaceMembership).where(
            WorkspaceMembership.workspace_id == workspace.id,
            WorkspaceMembership.user_id == actor.id,
            WorkspaceMembership.status == "active",
        )
    )
    return result.scalar_one_or_none()


async def _require_manager(
    db: AsyncSession,
    workspace: Workspace,
    actor: User,
) -> str:
    if workspace.owner_id == actor.id:
        return "owner"

    membership = await _get_actor_membership(db, workspace, actor)

    if membership is None or membership.role != "admin":
        raise TeamPermissionError(
            "Only the workspace owner or a team admin can manage members."
        )

    return "admin"


async def _find_membership(
    db: AsyncSession,
    workspace_id: str,
    user_id: str,
    *,
    lock: bool = False,
) -> WorkspaceMembership | None:
    statement = select(WorkspaceMembership).where(
        WorkspaceMembership.workspace_id == workspace_id,
        WorkspaceMembership.user_id == user_id,
    )

    if lock:
        statement = statement.with_for_update()

    return (await db.execute(statement)).scalar_one_or_none()


async def list_team(
    db: AsyncSession,
    *,
    workspace: Workspace,
    actor: User,
) -> dict:
    await _require_manager(db, workspace, actor)

    state = await _seat_state(db, workspace)

    members_result = await db.execute(
        select(WorkspaceMembership, User)
        .join(User, User.id == WorkspaceMembership.user_id)
        .where(
            WorkspaceMembership.workspace_id == workspace.id,
            WorkspaceMembership.status == "active",
        )
        .order_by(WorkspaceMembership.joined_at.asc())
    )

    members = [
        {
            "id": membership.id,
            "user_id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "role": membership.role,
            "joined_at": membership.joined_at,
            "is_owner": False,
        }
        for membership, user in members_result.all()
    ]

    owner_result = await db.execute(
        select(User).where(User.id == workspace.owner_id)
    )
    owner = owner_result.scalar_one_or_none()

    if owner is not None:
        members.insert(
            0,
            {
                "id": None,
                "user_id": owner.id,
                "email": owner.email,
                "full_name": owner.full_name,
                "role": "owner",
                "joined_at": owner.created_at,
                "is_owner": True,
            },
        )

    invitations_result = await db.execute(
        select(WorkspaceInvitation)
        .where(
            WorkspaceInvitation.workspace_id == workspace.id,
            WorkspaceInvitation.status == "pending",
        )
        .order_by(WorkspaceInvitation.created_at.desc())
    )

    invitations = [
        {
            "id": item.id,
            "email": item.email,
            "role": item.role,
            "status": item.status,
            "expires_at": item.expires_at,
            "created_at": item.created_at,
        }
        for item in invitations_result.scalars().all()
    ]

    return {
        "workspace_id": workspace.id,
        "seats": state,
        "members": members,
        "invitations": invitations,
    }


async def create_invitation(
    db: AsyncSession,
    *,
    workspace_id: str,
    actor: User,
    email: str,
    role: str,
) -> WorkspaceInvitation:
    if role not in VALID_ROLES:
        raise TeamValidationError("Role must be admin or member.")

    normalized_email = _normalise_email(email)

    if not normalized_email or "@" not in normalized_email:
        raise TeamValidationError("A valid email address is required.")

    workspace = await _lock_workspace(db, workspace_id)
    actor_role = await _require_manager(db, workspace, actor)
    state = await _require_team_entitlement(db, workspace)

    if actor_role == "admin" and role != "member":
        raise TeamPermissionError(
            "Team admins may invite members but cannot appoint other admins."
        )

    if normalized_email == _normalise_email(actor.email):
        raise TeamConflictError("You are already a workspace user.")

    if normalized_email == _normalise_email(
        (
            await db.execute(
                select(User.email).where(User.id == workspace.owner_id)
            )
        ).scalar_one()
    ):
        raise TeamConflictError("The workspace owner cannot be invited.")

    existing_user_result = await db.execute(
        select(User).where(func.lower(User.email) == normalized_email)
    )
    existing_user = existing_user_result.scalar_one_or_none()

    if existing_user is not None:
        existing_membership = await _find_membership(
            db,
            workspace.id,
            existing_user.id,
        )
        if (
            existing_membership is not None
            and existing_membership.status == "active"
        ):
            raise TeamConflictError(
                "This user is already a member of the workspace."
            )

    pending_result = await db.execute(
        select(WorkspaceInvitation)
        .where(
            WorkspaceInvitation.workspace_id == workspace.id,
            WorkspaceInvitation.normalized_email == normalized_email,
            WorkspaceInvitation.status == "pending",
        )
        .with_for_update()
    )
    pending = pending_result.scalar_one_or_none()

    if pending is not None:
        raise TeamConflictError(
            "A pending invitation already exists for this email address."
        )

    if state["available"] < 1:
        raise TeamSeatLimitError(
            "No team seats are available. Remove a member or increase the plan."
        )

    now = _now()
    raw_token = secrets.token_urlsafe(48)
    invitation = WorkspaceInvitation(
        workspace_id=workspace.id,
        email=email.strip(),
        normalized_email=normalized_email,
        role=role,
        token_hash=_hash_invitation_token(raw_token),
        status="pending",
        invited_by_user_id=actor.id,
        expires_at=now + INVITATION_TTL,
    )
    db.add(invitation)
    await db.flush()

    accept_url = (
        f"{settings.WEB_BASE_URL.rstrip('/')}/invite/accept?"
        f"{urlencode({'token': raw_token})}"
    )

    enqueue_email(
        db,
        message_type="workspace_team_invitation",
        aggregate_id=invitation.id,
        payload={
            "to_email": invitation.email,
            "subject": "You have been invited to join a Bagg workspace",
            "html": (
                "<div style='font-family:Arial,sans-serif;max-width:560px;margin:auto'>"
                "<h2>Workspace invitation</h2>"
                f"<p>{escape(actor.full_name or actor.email)} invited you "
                f"to join <strong>{escape(workspace.business_name)}</strong> "
                "on Bagg.</p>"
                f"<p><a href='{escape(accept_url, quote=True)}'>"
                "Accept invitation</a></p>"
                "<p>This invitation expires in 7 days. "
                "Sign in or create a Bagg account using the invited email address.</p>"
                "</div>"
            ),
        },
    )

    return invitation


async def accept_invitation(
    db: AsyncSession,
    *,
    actor: User,
    token: str,
) -> tuple[Workspace, WorkspaceMembership]:
    if not token or len(token) > 256:
        raise TeamValidationError("Invalid invitation token.")

    token_hash = _hash_invitation_token(token)

    # Initial lookup is deliberately unlocked to discover the workspace.
    lookup = await db.execute(
        select(WorkspaceInvitation).where(
            WorkspaceInvitation.token_hash == token_hash
        )
    )
    invitation_ref = lookup.scalar_one_or_none()

    if invitation_ref is None:
        raise TeamNotFoundError("Invitation not found or no longer available.")

    workspace = await _lock_workspace(db, invitation_ref.workspace_id)

    # All state-changing team operations lock workspace before invitation.
    invitation_result = await db.execute(
        select(WorkspaceInvitation)
        .where(
            WorkspaceInvitation.id == invitation_ref.id,
            WorkspaceInvitation.workspace_id == workspace.id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    invitation = invitation_result.scalar_one_or_none()

    now = _now()

    if invitation is None or invitation.status != "pending":
        raise TeamConflictError("This invitation is no longer pending.")

    if invitation.expires_at <= now:
        invitation.status = "expired"
        invitation.updated_at = now
        raise TeamConflictError("This invitation has expired.")

    if _normalise_email(actor.email) != invitation.normalized_email:
        raise TeamPermissionError(
            "Sign in using the email address to which this invitation was sent."
        )

    if not actor.is_active:
        raise TeamPermissionError("This account is inactive.")

    if workspace.owner_id == actor.id:
        raise TeamConflictError("The workspace owner cannot accept a team invite.")

    state = await _require_team_entitlement(db, workspace)

    existing = await _find_membership(
        db,
        workspace.id,
        actor.id,
        lock=True,
    )

    if existing is not None and existing.status == "active":
        raise TeamConflictError("You are already a member of this workspace.")

    if state["available"] < 1:
        raise TeamSeatLimitError(
            "No team seats are currently available in this workspace."
        )

    if existing is None:
        membership = WorkspaceMembership(
            workspace_id=workspace.id,
            user_id=actor.id,
            role=invitation.role,
            status="active",
            invited_by_user_id=invitation.invited_by_user_id,
            joined_at=now,
        )
        db.add(membership)
    else:
        existing.role = invitation.role
        existing.status = "active"
        existing.invited_by_user_id = invitation.invited_by_user_id
        existing.joined_at = now
        existing.removed_at = None
        existing.updated_at = now
        membership = existing

    invitation.status = "accepted"
    invitation.accepted_at = now
    invitation.accepted_by_user_id = actor.id
    invitation.updated_at = now

    await db.flush()
    return workspace, membership


async def revoke_invitation(
    db: AsyncSession,
    *,
    workspace_id: str,
    invitation_id: str,
    actor: User,
) -> WorkspaceInvitation:
    workspace = await _lock_workspace(db, workspace_id)
    await _require_manager(db, workspace, actor)

    result = await db.execute(
        select(WorkspaceInvitation)
        .where(
            WorkspaceInvitation.id == invitation_id,
            WorkspaceInvitation.workspace_id == workspace.id,
        )
        .with_for_update()
    )
    invitation = result.scalar_one_or_none()

    if invitation is None:
        raise TeamNotFoundError("Invitation not found.")

    if invitation.status != "pending":
        raise TeamConflictError("Only pending invitations can be revoked.")

    invitation.status = "revoked"
    invitation.revoked_at = _now()
    invitation.updated_at = _now()
    return invitation


async def remove_member(
    db: AsyncSession,
    *,
    workspace_id: str,
    membership_id: str,
    actor: User,
) -> WorkspaceMembership:
    workspace = await _lock_workspace(db, workspace_id)
    actor_role = await _require_manager(db, workspace, actor)

    result = await db.execute(
        select(WorkspaceMembership)
        .where(
            WorkspaceMembership.id == membership_id,
            WorkspaceMembership.workspace_id == workspace.id,
        )
        .with_for_update()
    )
    membership = result.scalar_one_or_none()

    if membership is None or membership.status != "active":
        raise TeamNotFoundError("Active team member not found.")

    if membership.user_id == workspace.owner_id:
        raise TeamPermissionError("The workspace owner cannot be removed.")

    if actor_role == "admin" and membership.role == "admin":
        raise TeamPermissionError(
            "A team admin cannot remove another team admin."
        )

    membership.status = "removed"
    membership.removed_at = _now()
    membership.updated_at = _now()
    return membership


async def change_member_role(
    db: AsyncSession,
    *,
    workspace_id: str,
    membership_id: str,
    actor: User,
    role: str,
) -> WorkspaceMembership:
    if role not in VALID_ROLES:
        raise TeamValidationError("Role must be admin or member.")

    workspace = await _lock_workspace(db, workspace_id)
    actor_role = await _require_manager(db, workspace, actor)

    if actor_role != "owner":
        raise TeamPermissionError(
            "Only the workspace owner can appoint or remove team admins."
        )

    result = await db.execute(
        select(WorkspaceMembership)
        .where(
            WorkspaceMembership.id == membership_id,
            WorkspaceMembership.workspace_id == workspace.id,
        )
        .with_for_update()
    )
    membership = result.scalar_one_or_none()

    if membership is None or membership.status != "active":
        raise TeamNotFoundError("Active team member not found.")

    membership.role = role
    membership.updated_at = _now()
    return membership

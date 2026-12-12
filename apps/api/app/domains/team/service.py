
"""Workspace team use cases and transaction boundary."""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from html import escape
from urllib.parse import urlencode

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.domains.auth.models import User
from app.domains.email.service import enqueue_email
from app.domains.entitlements.service import get_workspace_entitlements
from app.domains.team.models import WorkspaceInvitation, WorkspaceMembership
from app.domains.team.repository import TeamRepository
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


class TeamService:
    def __init__(self, db: AsyncSession):
        self.db = db
        self.repository = TeamRepository(db)

    async def _workspace(
        self,
        workspace_id: str,
        *,
        lock: bool = False,
    ) -> Workspace:
        workspace = await self.repository.get_workspace(
            workspace_id,
            for_update=lock,
        )
        if workspace is None:
            raise TeamNotFoundError("Workspace not found.")
        return workspace

    async def _expire_invitations(
        self,
        workspace_id: str,
        now: datetime,
    ) -> int:
        expired = await self.repository.list_expired_pending_invitations(
            workspace_id,
            now=now,
            for_update=True,
        )
        for invitation in expired:
            invitation.status = "expired"
            invitation.updated_at = now
        if expired:
            await self.repository.flush()
        return len(expired)

    async def _seat_state(
        self,
        workspace: Workspace,
        *,
        now: datetime | None = None,
    ) -> dict:
        current_time = now or _now()

        await self._expire_invitations(workspace.id, current_time)

        snapshot = await get_workspace_entitlements(
            db=self.db,
            workspace=workspace,
        )
        entitlements = snapshot["entitlements"]

        enabled = entitlements.get("team.enabled") is True
        limit = entitlements.get("team.members.limit", 0)

        if type(limit) is not int or limit < 0:
            raise TeamEntitlementError(
                "The workspace has an invalid team seat entitlement."
            )

        active_count = await self.repository.count_active_members(
            workspace.id,
        )
        pending_count = await self.repository.count_pending_invitations(
            workspace.id,
            now=current_time,
        )

        return {
            "enabled": enabled,
            "limit": limit,
            "active": active_count,
            "pending": pending_count,
            "available": max(
                0,
                limit - active_count - pending_count,
            ),
            "total_used": active_count + pending_count,
        }

    async def _require_team_entitlement(
        self,
        workspace: Workspace,
    ) -> dict:
        state = await self._seat_state(workspace)

        if not state["enabled"] or state["limit"] < 1:
            raise TeamEntitlementError(
                "Workspace Team is available on the Professional plan."
            )

        return state

    async def _require_manager(
        self,
        workspace: Workspace,
        actor: User,
    ) -> str:
        if workspace.owner_id == actor.id:
            return "owner"

        membership = await self.repository.get_active_membership(
            workspace.id,
            actor.id,
        )

        if membership is None or membership.role != "admin":
            raise TeamPermissionError(
                "Only the workspace owner or a team admin can manage members."
            )

        return "admin"

    async def _rollback_and_raise(self, exc: Exception):
        await self.db.rollback()
        raise exc

    async def list_team(
        self,
        *,
        workspace_id: str,
        actor: User,
    ) -> dict:
        try:
            workspace = await self._workspace(workspace_id)
            await self._require_manager(workspace, actor)

            # Listing and removal remain available after downgrade.
            # Seat state reports the current entitlement without blocking
            # visibility of existing members.
            state = await self._seat_state(workspace)

            member_rows = await self.repository.list_active_members(
                workspace.id,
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
                for membership, user in member_rows
            ]

            owner = await self.repository.get_workspace_owner(workspace.id)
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

            invitations = await self.repository.list_pending_invitations(
                workspace.id,
            )

            response = {
                "workspace_id": workspace.id,
                "seats": state,
                "members": members,
                "invitations": [
                    {
                        "id": item.id,
                        "email": item.email,
                        "role": item.role,
                        "status": item.status,
                        "expires_at": item.expires_at,
                        "created_at": item.created_at,
                    }
                    for item in invitations
                ],
            }

            await self.db.commit()
            return response

        except Exception:
            await self.db.rollback()
            raise

    async def create_invitation(
        self,
        *,
        workspace_id: str,
        actor: User,
        email: str,
        role: str,
    ) -> WorkspaceInvitation:
        try:
            if role not in VALID_ROLES:
                raise TeamValidationError("Role must be admin or member.")

            normalized_email = _normalise_email(email)
            if not normalized_email or "@" not in normalized_email:
                raise TeamValidationError(
                    "A valid email address is required."
                )

            # This lock serializes all seat-changing operations for a
            # workspace, including concurrent invitation creation.
            workspace = await self._workspace(workspace_id, lock=True)
            actor_role = await self._require_manager(workspace, actor)
            state = await self._require_team_entitlement(workspace)

            if actor_role == "admin" and role != "member":
                raise TeamPermissionError(
                    "Team admins may invite members but cannot appoint other admins."
                )

            if normalized_email == _normalise_email(actor.email):
                raise TeamConflictError(
                    "You are already a workspace user."
                )

            owner = await self.repository.get_workspace_owner(workspace.id)
            if (
                owner is not None
                and normalized_email == _normalise_email(owner.email)
            ):
                raise TeamConflictError(
                    "The workspace owner cannot be invited."
                )

            existing_user = await self.repository.get_user_by_email(
                normalized_email,
            )

            if existing_user is not None:
                existing_membership = await self.repository.get_membership(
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

            pending = await self.repository.get_pending_invitation(
                workspace.id,
                normalized_email,
                for_update=True,
            )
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
            await self.repository.add_invitation(invitation)

            accept_url = (
                f"{settings.WEB_BASE_URL.rstrip('/')}/invite/accept?"
                f"{urlencode({'token': raw_token})}"
            )

            enqueue_email(
                self.db,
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

            await self.db.commit()
            await self.repository.refresh(invitation)
            return invitation

        except IntegrityError as exc:
            await self.db.rollback()
            raise TeamConflictError(
                "An invitation already exists for this email address."
            ) from exc
        except Exception:
            await self.db.rollback()
            raise

    async def accept_invitation(
        self,
        *,
        actor: User,
        token: str,
    ) -> tuple[Workspace, WorkspaceMembership]:
        if not token or len(token) > 256:
            raise TeamValidationError("Invalid invitation token.")

        # First lookup discovers the workspace. The workspace lock is then
        # acquired before locking the invitation, preserving lock order.
        invitation_ref = (
            await self.repository.get_invitation_by_token_hash(
                _hash_invitation_token(token),
            )
        )
        if invitation_ref is None:
            raise TeamNotFoundError(
                "Invitation not found or no longer available."
            )

        try:
            workspace = await self._workspace(
                invitation_ref.workspace_id,
                lock=True,
            )
            invitation = await self.repository.get_invitation_for_acceptance(
                workspace.id,
                invitation_ref.id,
            )

            now = _now()

            if invitation is None or invitation.status != "pending":
                raise TeamConflictError(
                    "This invitation is no longer pending."
                )

            if invitation.expires_at <= now:
                invitation.status = "expired"
                invitation.updated_at = now

                # Persist expiry before returning the conflict. This is
                # intentionally committed inside the service.
                await self.db.commit()
                raise TeamConflictError(
                    "This invitation has expired."
                )

            if _normalise_email(actor.email) != invitation.normalized_email:
                raise TeamPermissionError(
                    "Sign in using the email address to which this invitation was sent."
                )

            if not actor.is_active:
                raise TeamPermissionError("This account is inactive.")

            if workspace.owner_id == actor.id:
                raise TeamConflictError(
                    "The workspace owner cannot accept a team invite."
                )

            state = await self._require_team_entitlement(workspace)

            existing = await self.repository.get_membership(
                workspace.id,
                actor.id,
                for_update=True,
            )

            if existing is not None and existing.status == "active":
                raise TeamConflictError(
                    "You are already a member of this workspace."
                )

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
                await self.repository.add_membership(membership)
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

            await self.db.commit()
            await self.repository.refresh(membership)
            return workspace, membership

        except TeamConflictError:
            # The expiry branch has already committed. A rollback here
            # would be harmless after commit, but avoid obscuring that
            # explicit lifecycle transition.
            if self.db.in_transaction():
                await self.db.rollback()
            raise
        except Exception:
            await self.db.rollback()
            raise

    async def revoke_invitation(
        self,
        *,
        workspace_id: str,
        invitation_id: str,
        actor: User,
    ) -> WorkspaceInvitation:
        try:
            workspace = await self._workspace(workspace_id, lock=True)
            await self._require_manager(workspace, actor)

            invitation = await self.repository.get_invitation(
                workspace.id,
                invitation_id,
                for_update=True,
            )

            if invitation is None:
                raise TeamNotFoundError("Invitation not found.")

            if invitation.status != "pending":
                raise TeamConflictError(
                    "Only pending invitations can be revoked."
                )

            now = _now()
            invitation.status = "revoked"
            invitation.revoked_at = now
            invitation.updated_at = now

            await self.db.commit()
            await self.repository.refresh(invitation)
            return invitation

        except Exception:
            await self.db.rollback()
            raise

    async def remove_member(
        self,
        *,
        workspace_id: str,
        membership_id: str,
        actor: User,
    ) -> WorkspaceMembership:
        try:
            workspace = await self._workspace(workspace_id, lock=True)
            actor_role = await self._require_manager(workspace, actor)

            membership = await self.repository.get_membership_by_id(
                workspace.id,
                membership_id,
                for_update=True,
            )

            if membership is None or membership.status != "active":
                raise TeamNotFoundError(
                    "Active team member not found."
                )

            if membership.user_id == workspace.owner_id:
                raise TeamPermissionError(
                    "The workspace owner cannot be removed."
                )

            if actor_role == "admin" and membership.role == "admin":
                raise TeamPermissionError(
                    "A team admin cannot remove another team admin."
                )

            now = _now()
            membership.status = "removed"
            membership.removed_at = now
            membership.updated_at = now

            await self.db.commit()
            await self.repository.refresh(membership)
            return membership

        except Exception:
            await self.db.rollback()
            raise

    async def change_member_role(
        self,
        *,
        workspace_id: str,
        membership_id: str,
        actor: User,
        role: str,
    ) -> WorkspaceMembership:
        try:
            if role not in VALID_ROLES:
                raise TeamValidationError(
                    "Role must be admin or member."
                )

            workspace = await self._workspace(workspace_id, lock=True)
            actor_role = await self._require_manager(workspace, actor)

            if actor_role != "owner":
                raise TeamPermissionError(
                    "Only the workspace owner can appoint or remove team admins."
                )

            membership = await self.repository.get_membership_by_id(
                workspace.id,
                membership_id,
                for_update=True,
            )

            if membership is None or membership.status != "active":
                raise TeamNotFoundError(
                    "Active team member not found."
                )

            membership.role = role
            membership.updated_at = _now()

            await self.db.commit()
            await self.repository.refresh(membership)
            return membership

        except Exception:
            await self.db.rollback()
            raise


"""Persistence boundary for workspace team membership and invitations."""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.auth.models import User
from app.domains.team.models import WorkspaceInvitation, WorkspaceMembership
from app.domains.workspaces.models import Workspace


class TeamRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_workspace(
        self,
        workspace_id: str,
        *,
        for_update: bool = False,
    ) -> Workspace | None:
        statement = select(Workspace).where(Workspace.id == workspace_id)

        if for_update:
            statement = (
                statement
                .with_for_update()
                .execution_options(populate_existing=True)
            )

        result = await self.db.execute(statement)
        return result.scalar_one_or_none()

    async def get_workspace_owner(self, workspace_id: str) -> User | None:
        result = await self.db.execute(
            select(User)
            .join(Workspace, Workspace.owner_id == User.id)
            .where(Workspace.id == workspace_id)
        )
        return result.scalar_one_or_none()

    async def get_user_by_email(self, normalized_email: str) -> User | None:
        result = await self.db.execute(
            select(User).where(
                func.lower(User.email) == normalized_email,
            )
        )
        return result.scalar_one_or_none()

    async def get_membership(
        self,
        workspace_id: str,
        user_id: str,
        *,
        for_update: bool = False,
    ) -> WorkspaceMembership | None:
        statement = select(WorkspaceMembership).where(
            WorkspaceMembership.workspace_id == workspace_id,
            WorkspaceMembership.user_id == user_id,
        )

        if for_update:
            statement = statement.with_for_update()

        result = await self.db.execute(statement)
        return result.scalar_one_or_none()

    async def get_membership_by_id(
        self,
        workspace_id: str,
        membership_id: str,
        *,
        for_update: bool = False,
    ) -> WorkspaceMembership | None:
        statement = select(WorkspaceMembership).where(
            WorkspaceMembership.workspace_id == workspace_id,
            WorkspaceMembership.id == membership_id,
        )

        if for_update:
            statement = statement.with_for_update()

        result = await self.db.execute(statement)
        return result.scalar_one_or_none()

    async def get_active_membership(
        self,
        workspace_id: str,
        user_id: str,
    ) -> WorkspaceMembership | None:
        result = await self.db.execute(
            select(WorkspaceMembership).where(
                WorkspaceMembership.workspace_id == workspace_id,
                WorkspaceMembership.user_id == user_id,
                WorkspaceMembership.status == "active",
            )
        )
        return result.scalar_one_or_none()

    async def is_active_member(
        self,
        workspace_id: str,
        user_id: str,
    ) -> bool:
        return (
            await self.get_active_membership(workspace_id, user_id)
        ) is not None

    async def list_active_workspace_ids(self, user_id: str) -> list[str]:
        result = await self.db.execute(
            select(WorkspaceMembership.workspace_id).where(
                WorkspaceMembership.user_id == user_id,
                WorkspaceMembership.status == "active",
            )
        )
        return list(result.scalars().all())

    async def list_active_members(
        self,
        workspace_id: str,
    ) -> list[tuple[WorkspaceMembership, User]]:
        result = await self.db.execute(
            select(WorkspaceMembership, User)
            .join(User, User.id == WorkspaceMembership.user_id)
            .where(
                WorkspaceMembership.workspace_id == workspace_id,
                WorkspaceMembership.status == "active",
            )
            .order_by(WorkspaceMembership.joined_at.asc())
        )
        return list(result.all())

    async def count_active_members(self, workspace_id: str) -> int:
        result = await self.db.execute(
            select(func.count(WorkspaceMembership.id)).where(
                WorkspaceMembership.workspace_id == workspace_id,
                WorkspaceMembership.status == "active",
            )
        )
        return int(result.scalar_one() or 0)

    async def count_pending_invitations(
        self,
        workspace_id: str,
        *,
        now,
    ) -> int:
        result = await self.db.execute(
            select(func.count(WorkspaceInvitation.id)).where(
                WorkspaceInvitation.workspace_id == workspace_id,
                WorkspaceInvitation.status == "pending",
                WorkspaceInvitation.expires_at > now,
            )
        )
        return int(result.scalar_one() or 0)

    async def list_expired_pending_invitations(
        self,
        workspace_id: str,
        *,
        now,
        for_update: bool = False,
    ) -> list[WorkspaceInvitation]:
        statement = select(WorkspaceInvitation).where(
            WorkspaceInvitation.workspace_id == workspace_id,
            WorkspaceInvitation.status == "pending",
            WorkspaceInvitation.expires_at <= now,
        )

        if for_update:
            statement = statement.with_for_update()

        result = await self.db.execute(statement)
        return list(result.scalars().all())

    async def list_pending_invitations(
        self,
        workspace_id: str,
    ) -> list[WorkspaceInvitation]:
        result = await self.db.execute(
            select(WorkspaceInvitation)
            .where(
                WorkspaceInvitation.workspace_id == workspace_id,
                WorkspaceInvitation.status == "pending",
            )
            .order_by(WorkspaceInvitation.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_invitation_by_token_hash(
        self,
        token_hash: str,
    ) -> WorkspaceInvitation | None:
        result = await self.db.execute(
            select(WorkspaceInvitation).where(
                WorkspaceInvitation.token_hash == token_hash,
            )
        )
        return result.scalar_one_or_none()

    async def get_invitation(
        self,
        workspace_id: str,
        invitation_id: str,
        *,
        for_update: bool = False,
    ) -> WorkspaceInvitation | None:
        statement = select(WorkspaceInvitation).where(
            WorkspaceInvitation.workspace_id == workspace_id,
            WorkspaceInvitation.id == invitation_id,
        )

        if for_update:
            statement = statement.with_for_update()

        result = await self.db.execute(statement)
        return result.scalar_one_or_none()

    async def get_invitation_for_acceptance(
        self,
        workspace_id: str,
        invitation_id: str,
    ) -> WorkspaceInvitation | None:
        result = await self.db.execute(
            select(WorkspaceInvitation)
            .where(
                WorkspaceInvitation.workspace_id == workspace_id,
                WorkspaceInvitation.id == invitation_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def get_pending_invitation(
        self,
        workspace_id: str,
        normalized_email: str,
        *,
        for_update: bool = False,
    ) -> WorkspaceInvitation | None:
        statement = select(WorkspaceInvitation).where(
            WorkspaceInvitation.workspace_id == workspace_id,
            WorkspaceInvitation.normalized_email == normalized_email,
            WorkspaceInvitation.status == "pending",
        )

        if for_update:
            statement = statement.with_for_update()

        result = await self.db.execute(statement)
        return result.scalar_one_or_none()

    async def add_membership(
        self,
        membership: WorkspaceMembership,
    ) -> WorkspaceMembership:
        self.db.add(membership)
        await self.db.flush()
        return membership

    async def add_invitation(
        self,
        invitation: WorkspaceInvitation,
    ) -> WorkspaceInvitation:
        self.db.add(invitation)
        await self.db.flush()
        return invitation

    async def flush(self) -> None:
        await self.db.flush()

    async def refresh(self, entity) -> None:
        await self.db.refresh(entity)

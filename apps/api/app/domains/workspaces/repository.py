"""Persistence boundary for workspace queries."""

from __future__ import annotations

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.team.models import WorkspaceMembership
from app.domains.workspaces.models import Workspace


class WorkspaceRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def list_accessible_to_user(
        self,
        user_id: str,
    ) -> list[Workspace]:
        membership_workspace_ids = (
            select(WorkspaceMembership.workspace_id)
            .where(
                WorkspaceMembership.user_id == user_id,
                WorkspaceMembership.status == "active",
            )
        )

        result = await self.db.execute(
            select(Workspace)
            .where(
                or_(
                    Workspace.owner_id == user_id,
                    Workspace.id.in_(membership_workspace_ids),
                )
            )
            .order_by(Workspace.created_at.asc())
        )

        return list(result.scalars().all())

    async def get_by_id(
        self,
        workspace_id: str,
        *,
        for_update: bool = False,
    ) -> Workspace | None:
        statement = select(Workspace).where(
            Workspace.id == workspace_id,
        )

        if for_update:
            statement = (
                statement
                .with_for_update()
                .execution_options(populate_existing=True)
            )

        result = await self.db.execute(statement)
        return result.scalar_one_or_none()

    async def flush(self) -> None:
        await self.db.flush()

    async def refresh(self, workspace: Workspace) -> None:
        await self.db.refresh(workspace)
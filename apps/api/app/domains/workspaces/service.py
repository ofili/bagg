"""Workspace use cases and transaction boundaries."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.auth.models import User
from app.domains.workspaces.models import Workspace
from app.domains.workspaces.repository import WorkspaceRepository
from app.domains.workspaces.schemas import WorkspaceUpdate


class WorkspaceService:
    def __init__(self, db: AsyncSession):
        self.db = db
        self.repository = WorkspaceRepository(db)

    async def list_user_workspaces(self, user: User) -> list[Workspace]:
        return await self.repository.list_accessible_to_user(user.id)

    async def update_workspace(
        self,
        *,
        workspace_id: str,
        payload: WorkspaceUpdate,
    ) -> Workspace | None:
        """Update workspace settings within a service-owned transaction."""

        try:
            workspace = await self.repository.get_by_id(
                workspace_id,
                for_update=True,
            )

            if workspace is None:
                await self.db.rollback()
                return None

            values = payload.model_dump(exclude_unset=True)

            for field, value in values.items():
                # Preserve the existing API contract: null does not clear
                # optional fields. Explicit empty strings remain supported.
                if value is not None:
                    setattr(workspace, field, value)

            await self.db.commit()
            await self.repository.refresh(workspace)

            return workspace

        except Exception:
            await self.db.rollback()
            raise
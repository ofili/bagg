
"""Workspace use cases."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.auth.models import User
from app.domains.workspaces.models import Workspace
from app.domains.workspaces.repository import WorkspaceRepository


class WorkspaceService:
    def __init__(self, db: AsyncSession):
        self.db = db
        self.repository = WorkspaceRepository(db)

    async def list_user_workspaces(self, user: User) -> list[Workspace]:
        return await self.repository.list_accessible_to_user(user.id)

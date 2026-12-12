
from fastapi import Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.auth.dependencies import require_auth
from app.domains.team.models import WorkspaceMembership


async def require_workspace_admin(
    auth_data=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    """Allow the workspace owner or an active team admin."""
    user, workspace = auth_data

    if workspace.owner_id == user.id:
        return auth_data

    result = await db.execute(
        select(WorkspaceMembership.id).where(
            WorkspaceMembership.workspace_id == workspace.id,
            WorkspaceMembership.user_id == user.id,
            WorkspaceMembership.role == "admin",
            WorkspaceMembership.status == "active",
        )
    )

    if result.scalar_one_or_none() is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Workspace administrator permission required.",
        )

    return auth_data


async def require_workspace_owner(
    auth_data=Depends(require_auth),
):
    """Restrict platform billing and ownership operations to the owner."""
    user, workspace = auth_data

    if workspace.owner_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the workspace owner can perform this operation.",
        )

    return workspace

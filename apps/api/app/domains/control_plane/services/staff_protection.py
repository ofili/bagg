from __future__ import annotations

from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.control_plane.rbac.models import AdminRole, AdminRoleAssignment
from app.domains.control_plane.rbac.repository import RBACRepository
from app.domains.control_plane.rbac.service import lock_rbac_mutations


async def ensure_not_final_platform_owner(
    db: AsyncSession,
    admin_user_id: str,
) -> None:
    """Protect the final active platform owner from removal or suspension."""
    await lock_rbac_mutations(db)
    
    role_keys = await RBACRepository(db).list_active_role_keys(
        admin_user_id=admin_user_id,
        scope_type="platform",
    )
    if "platform_owner" not in role_keys:
        return

    now = datetime.now(UTC)
    result = await db.execute(
        select(func.count(func.distinct(AdminRoleAssignment.admin_user_id)))
        .select_from(AdminRoleAssignment)
        .join(AdminRole, AdminRole.id == AdminRoleAssignment.role_id)
        .join(AdminUser, AdminUser.id == AdminRoleAssignment.admin_user_id)
        .where(
            AdminRole.key == "platform_owner",
            AdminRole.is_active.is_(True),
            AdminUser.status == AdminUserStatus.ACTIVE,
            AdminUser.id != admin_user_id,
            AdminRoleAssignment.scope_type == "platform",
            AdminRoleAssignment.scope_id.is_(None),
            AdminRoleAssignment.revoked_at.is_(None),
            or_(
                AdminRoleAssignment.expires_at.is_(None),
                AdminRoleAssignment.expires_at > now,
            ),
        )
    )

    if int(result.scalar_one()) == 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=("The final active Platform Owner cannot be suspended or disabled."),
        )

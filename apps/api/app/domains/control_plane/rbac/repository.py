from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
    AdminRolePermission,
)


class RBACRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def has_permission(
        self,
        *,
        admin_user_id: str,
        permission_key: str,
        scope_type: str = "platform",
        scope_id: str | None = None,
    ) -> bool:
        """Return whether a staff principal has the requested permission.

        Workspace checks accept either:
          - an explicit platform assignment; or
          - a workspace assignment matching scope_id.

        Platform checks accept platform assignments only.
        """

        now = datetime.now(UTC)

        statement = (
            select(AdminRoleAssignment.id)
            .join(
                AdminRole,
                AdminRole.id == AdminRoleAssignment.role_id,
            )
            .join(
                AdminRolePermission,
                AdminRolePermission.role_id == AdminRole.id,
            )
            .join(
                AdminUser,
                AdminUser.id == AdminRoleAssignment.admin_user_id,
            )
            .where(
                AdminRoleAssignment.admin_user_id == admin_user_id,
                AdminUser.status == AdminUserStatus.ACTIVE,
                AdminRole.is_active.is_(True),
                AdminRolePermission.permission_key == permission_key,
                AdminRoleAssignment.revoked_at.is_(None),
                or_(
                    AdminRoleAssignment.expires_at.is_(None),
                    AdminRoleAssignment.expires_at > now,
                ),
            )
        )

        if scope_type == "platform":
            statement = statement.where(
                AdminRoleAssignment.scope_type == "platform",
                AdminRoleAssignment.scope_id.is_(None),
            )

        elif scope_type == "workspace":
            if not scope_id:
                return False

            statement = statement.where(
                or_(
                    and_(
                        AdminRoleAssignment.scope_type == "platform",
                        AdminRoleAssignment.scope_id.is_(None),
                    ),
                    and_(
                        AdminRoleAssignment.scope_type == "workspace",
                        AdminRoleAssignment.scope_id == scope_id,
                    ),
                ),
            )

        else:
            return False

        result = await self.db.execute(statement.limit(1))
        return result.scalar_one_or_none() is not None

    async def list_effective_permissions(
        self,
        *,
        admin_user_id: str,
    ) -> list[str]:
        """Return distinct permissions from all active assignments."""

        now = datetime.now(UTC)

        statement = (
            select(AdminRolePermission.permission_key)
            .join(
                AdminRole,
                AdminRole.id == AdminRolePermission.role_id,
            )
            .join(
                AdminRoleAssignment,
                AdminRoleAssignment.role_id == AdminRole.id,
            )
            .join(
                AdminUser,
                AdminUser.id == AdminRoleAssignment.admin_user_id,
            )
            .where(
                AdminRoleAssignment.admin_user_id == admin_user_id,
                AdminUser.status == AdminUserStatus.ACTIVE,
                AdminRole.is_active.is_(True),
                AdminRoleAssignment.revoked_at.is_(None),
                or_(
                    AdminRoleAssignment.expires_at.is_(None),
                    AdminRoleAssignment.expires_at > now,
                ),
            )
            .distinct()
            .order_by(AdminRolePermission.permission_key)
        )

        result = await self.db.execute(statement)
        return list(result.scalars().all())

    async def list_active_role_keys(
        self,
        *,
        admin_user_id: str,
    ) -> list[str]:
        now = datetime.now(UTC)

        statement = (
            select(AdminRole.key)
            .join(
                AdminRoleAssignment,
                AdminRoleAssignment.role_id == AdminRole.id,
            )
            .join(
                AdminUser,
                AdminUser.id == AdminRoleAssignment.admin_user_id,
            )
            .where(
                AdminRoleAssignment.admin_user_id == admin_user_id,
                AdminUser.status == AdminUserStatus.ACTIVE,
                AdminRole.is_active.is_(True),
                AdminRoleAssignment.revoked_at.is_(None),
                or_(
                    AdminRoleAssignment.expires_at.is_(None),
                    AdminRoleAssignment.expires_at > now,
                ),
            )
            .distinct()
            .order_by(AdminRole.key)
        )

        result = await self.db.execute(statement)
        return list(result.scalars().all())

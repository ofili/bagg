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

    @staticmethod
    def _active_assignment_predicates(now: datetime) -> tuple:
        return (
            AdminRole.is_active.is_(True),
            AdminRoleAssignment.revoked_at.is_(None),
            or_(
                AdminRoleAssignment.expires_at.is_(None),
                AdminRoleAssignment.expires_at > now,
            ),
            AdminUser.status == AdminUserStatus.ACTIVE,
        )

    async def has_permission(
        self,
        *,
        admin_user_id: str,
        permission_key: str,
        scope_type: str = "platform",
        scope_id: str | None = None,
    ) -> bool:
        if scope_type not in {"platform", "workspace"}:
            return False
        if scope_type == "platform" and scope_id is not None:
            return False
        if scope_type == "workspace" and not scope_id:
            return False

        now = datetime.now(UTC)
        statement = (
            select(AdminRoleAssignment.id)
            .join(AdminRole, AdminRole.id == AdminRoleAssignment.role_id)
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
                AdminRolePermission.permission_key == permission_key,
                *self._active_assignment_predicates(now),
            )
        )

        if scope_type == "platform":
            statement = statement.where(
                AdminRoleAssignment.scope_type == "platform",
                AdminRoleAssignment.scope_id.is_(None),
            )
        else:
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
                )
            )

        result = await self.db.execute(statement.limit(1))
        return result.scalar_one_or_none() is not None

    async def list_effective_permissions(
        self,
        *,
        admin_user_id: str,
        scope_type: str = "platform",
        scope_id: str | None = None,
    ) -> list[str]:
        if scope_type not in {"platform", "workspace"}:
            return []
        if scope_type == "platform" and scope_id is not None:
            return []
        if scope_type == "workspace" and not scope_id:
            return []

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
                *self._active_assignment_predicates(now),
            )
        )

        if scope_type == "platform":
            statement = statement.where(
                AdminRoleAssignment.scope_type == "platform",
                AdminRoleAssignment.scope_id.is_(None),
            )
        else:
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
                )
            )

        statement = statement.distinct().order_by(AdminRolePermission.permission_key)
        result = await self.db.execute(statement)
        return list(result.scalars().all())

    async def list_active_role_keys(
        self,
        *,
        admin_user_id: str,
        scope_type: str | None = None,
        scope_id: str | None = None,
    ) -> list[str]:
        if scope_type not in {None, "platform", "workspace"}:
            return []
        if scope_type == "platform" and scope_id is not None:
            return []
        if scope_type == "workspace" and not scope_id:
            return []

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
                *self._active_assignment_predicates(now),
            )
        )

        if scope_type == "platform":
            statement = statement.where(
                AdminRoleAssignment.scope_type == "platform",
                AdminRoleAssignment.scope_id.is_(None),
            )
        elif scope_type == "workspace":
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
                )
            )

        statement = statement.distinct().order_by(AdminRole.key)
        result = await self.db.execute(statement)
        return list(result.scalars().all())

    async def list_scoped_access(self, *, admin_user_id: str) -> dict:
        """Return platform access and each workspace grant independently."""
        now = datetime.now(UTC)
        statement = (
            select(
                AdminRole.key,
                AdminRoleAssignment.scope_type,
                AdminRoleAssignment.scope_id,
                AdminRolePermission.permission_key,
            )
            .join(
                AdminRoleAssignment,
                AdminRoleAssignment.role_id == AdminRole.id,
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
                *self._active_assignment_predicates(now),
            )
            .order_by(
                AdminRoleAssignment.scope_type,
                AdminRoleAssignment.scope_id,
                AdminRole.key,
                AdminRolePermission.permission_key,
            )
        )
        result = await self.db.execute(statement)

        platform_roles: set[str] = set()
        platform_permissions: set[str] = set()
        workspaces: dict[str, dict[str, set[str]]] = {}

        for role_key, scope_type, scope_id, permission_key in result.all():
            if scope_type == "platform":
                platform_roles.add(role_key)
                platform_permissions.add(permission_key)
                continue

            if not scope_id:
                continue

            entry = workspaces.setdefault(
                scope_id,
                {"roles": set(), "permissions": set()},
            )
            entry["roles"].add(role_key)
            entry["permissions"].add(permission_key)

        return {
            "platform": {
                "roles": sorted(platform_roles),
                "permissions": sorted(platform_permissions),
            },
            "workspaces": [
                {
                    "workspace_id": workspace_id,
                    "roles": sorted(access["roles"]),
                    "permissions": sorted(access["permissions"]),
                }
                for workspace_id, access in sorted(workspaces.items())
            ],
        }

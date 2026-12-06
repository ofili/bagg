from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.audit.service import record_platform_audit_event
from app.domains.control_plane.rbac.catalogue import ROLE_CATALOGUE
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
    AdminRolePermission,
)
from app.domains.control_plane.rbac.repository import RBACRepository

_RBAC_LOCK_KEY = 0x4241474752424143


class RBACError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        self.message = message
        self.status_code = status_code
        super().__init__(message)


async def _lock_rbac(db: AsyncSession) -> None:
    await db.execute(
        text("SELECT pg_advisory_xact_lock(:lock_key)"),
        {"lock_key": _RBAC_LOCK_KEY},
    )


async def seed_role_catalogue(db: AsyncSession) -> None:
    """Synchronize system roles and audit the exact before/after states."""
    for role_key, definition in ROLE_CATALOGUE.items():
        result = await db.execute(
            select(AdminRole).where(AdminRole.key == role_key).with_for_update()
        )
        role = result.scalar_one_or_none()
        created = role is None

        if created:
            role = AdminRole(
                key=role_key,
                name=definition["name"],
                description=definition["description"],
                is_system=True,
                is_active=True,
            )
            db.add(role)
            await db.flush()
            before_role = None
        else:
            if not role.is_system:
                raise RBACError(
                    f"Catalogue role {role_key!r} conflicts with a non-system role.",
                    409,
                )
            before_role = {
                "key": role.key,
                "name": role.name,
                "description": role.description,
                "is_active": role.is_active,
            }

        old_permissions_result = await db.execute(
            select(AdminRolePermission.permission_key).where(
                AdminRolePermission.role_id == role.id
            )
        )
        old_permissions = set(old_permissions_result.scalars().all())
        new_permissions = set(definition["permissions"])

        role_changed = created or (
            role.name != definition["name"]
            or role.description != definition["description"]
            or not role.is_active
        )

        role.name = definition["name"]
        role.description = definition["description"]
        role.is_active = True

        existing_result = await db.execute(
            select(AdminRolePermission).where(AdminRolePermission.role_id == role.id)
        )
        existing = {
            item.permission_key: item for item in existing_result.scalars().all()
        }

        for permission_key in new_permissions - set(existing):
            db.add(
                AdminRolePermission(
                    role_id=role.id,
                    permission_key=permission_key,
                )
            )

        for permission_key in set(existing) - new_permissions:
            await db.delete(existing[permission_key])

        permissions_changed = old_permissions != new_permissions

        if role_changed:
            await record_platform_audit_event(
                db,
                actor_type="system",
                actor_id="control_plane_rbac_catalogue",
                action=(
                    "control_plane.role.created"
                    if created
                    else "control_plane.role.updated"
                ),
                target_type="admin_role",
                target_id=role.id,
                before_state=before_role,
                after_state={
                    "key": role_key,
                    "name": definition["name"],
                    "description": definition["description"],
                    "is_active": True,
                },
            )

        if permissions_changed:
            await record_platform_audit_event(
                db,
                actor_type="system",
                actor_id="control_plane_rbac_catalogue",
                action="control_plane.role.permissions_synchronized",
                target_type="admin_role",
                target_id=role.id,
                before_state={"permissions": sorted(old_permissions)},
                after_state={"permissions": sorted(new_permissions)},
                metadata={
                    "added": sorted(new_permissions - old_permissions),
                    "removed": sorted(old_permissions - new_permissions),
                },
            )

    await db.flush()


async def _get_role(db: AsyncSession, role_key: str) -> AdminRole:
    result = await db.execute(
        select(AdminRole).where(
            AdminRole.key == role_key,
            AdminRole.is_active.is_(True),
        )
    )
    role = result.scalar_one_or_none()
    if role is None:
        raise RBACError("Active role not found.", 404)
    return role


async def _role_permissions(db: AsyncSession, role_id: str) -> set[str]:
    result = await db.execute(
        select(AdminRolePermission.permission_key).where(
            AdminRolePermission.role_id == role_id
        )
    )
    return set(result.scalars().all())


async def _active_admin(
    db: AsyncSession,
    admin_user_id: str,
    *,
    allow_invited: bool = False,
) -> AdminUser:
    result = await db.execute(
        select(AdminUser).where(AdminUser.id == admin_user_id).with_for_update()
    )
    admin = result.scalar_one_or_none()

    allowed_statuses = {AdminUserStatus.ACTIVE}
    if allow_invited:
        allowed_statuses.update(
            {AdminUserStatus.INVITED, AdminUserStatus.PENDING_ACTIVATION}
        )

    if admin is None or admin.status not in allowed_statuses:
        raise RBACError("Staff identity is unavailable for role assignment.", 404)
    return admin


async def assign_role(
    db: AsyncSession,
    *,
    target_admin_id: str,
    role_key: str,
    assigned_by_admin_id: str,
    reason: str,
    scope_type: str = "platform",
    scope_id: str | None = None,
    expires_at: datetime | None = None,
    correlation_id: str | None = None,
    allow_invited_target: bool = False,
) -> AdminRoleAssignment:
    await _lock_rbac(db)

    if target_admin_id == assigned_by_admin_id:
        raise RBACError("Staff cannot assign roles to themselves.", 403)
    if not reason or not reason.strip():
        raise RBACError("A reason is required for role assignment.")
    if scope_type not in {"platform", "workspace"}:
        raise RBACError("Unsupported role assignment scope.")
    if (scope_type == "platform" and scope_id is not None) or (
        scope_type == "workspace" and not scope_id
    ):
        raise RBACError("Role assignment scope and scope_id are inconsistent.")

    now = datetime.now(UTC)
    if expires_at is not None and (expires_at.tzinfo is None or expires_at <= now):
        raise RBACError("Role expiry must be a future timezone-aware timestamp.")
    target = await _active_admin(
        db,
        target_admin_id,
        allow_invited=allow_invited_target,
    )
    assigner = await _active_admin(db, assigned_by_admin_id)
    role = await _get_role(db, role_key)
    permissions = await _role_permissions(db, role.id)

    repository = RBACRepository(db)
    for permission_key in permissions:
        if not await repository.has_permission(
            admin_user_id=assigner.id,
            permission_key=permission_key,
            scope_type=scope_type,
            scope_id=scope_id,
        ):
            raise RBACError(
                "You cannot assign a role containing permissions "
                "you do not hold at the requested scope.",
                403,
            )

    # Expired assignments remain historical but are no longer active.
    # Revoke them so the database's partial unique index can protect the
    # non-revoked assignment invariant.
    existing_result = await db.execute(
        select(AdminRoleAssignment)
        .where(
            AdminRoleAssignment.admin_user_id == target.id,
            AdminRoleAssignment.role_id == role.id,
            AdminRoleAssignment.scope_type == scope_type,
            AdminRoleAssignment.scope_id == scope_id,
            AdminRoleAssignment.revoked_at.is_(None),
        )
        .with_for_update()
    )
    existing_assignments = existing_result.scalars().all()

    for existing in existing_assignments:
        if existing.expires_at is None or existing.expires_at > now:
            raise RBACError(
                "An active assignment for this role already exists.",
                409,
            )

        existing.revoked_at = now
        existing.revoked_by_admin_id = assigner.id
        existing.revocation_reason = (
            "Automatically closed because the assignment expired."
        )
        await record_platform_audit_event(
            db,
            actor_type="system",
            actor_id="control_plane_rbac_expiry",
            action="control_plane.role.expired",
            target_type="admin_role_assignment",
            target_id=existing.id,
            reason=existing.revocation_reason,
            before_state={
                "admin_user_id": existing.admin_user_id,
                "role_id": existing.role_id,
                "scope_type": existing.scope_type,
                "scope_id": existing.scope_id,
                "expires_at": existing.expires_at.isoformat(),
            },
            after_state={
                "revoked_at": now.isoformat(),
                "revoked_by_admin_id": assigner.id,
            },
            correlation_id=correlation_id,
        )

    assignment = AdminRoleAssignment(
        admin_user_id=target.id,
        role_id=role.id,
        scope_type=scope_type,
        scope_id=scope_id,
        assigned_by_admin_id=assigner.id,
        reason=reason.strip(),
        assigned_at=now,
        expires_at=expires_at,
    )
    db.add(assignment)
    await db.flush()

    await record_platform_audit_event(
        db,
        actor_type="admin",
        actor_id=assigner.id,
        action="control_plane.role.assigned",
        target_type="admin_role_assignment",
        target_id=assignment.id,
        reason=reason.strip(),
        after_state={
            "admin_user_id": target.id,
            "role_key": role.key,
            "scope_type": scope_type,
            "scope_id": scope_id,
            "expires_at": expires_at.isoformat() if expires_at else None,
        },
        correlation_id=correlation_id,
    )
    return assignment


async def bootstrap_platform_owner(
    db: AsyncSession,
    *,
    target_admin_id: str,
) -> AdminRoleAssignment:
    await _lock_rbac(db)
    target = await _active_admin(
        db,
        target_admin_id,
        allow_invited=True,
    )
    role = await _get_role(db, "platform_owner")
    now = datetime.now(UTC)

    existing_result = await db.execute(
        select(AdminRoleAssignment)
        .where(
            AdminRoleAssignment.role_id == role.id,
            AdminRoleAssignment.scope_type == "platform",
            AdminRoleAssignment.scope_id.is_(None),
            AdminRoleAssignment.revoked_at.is_(None),
        )
        .with_for_update()
    )
    existing_assignments = existing_result.scalars().all()

    for existing in existing_assignments:
        if existing.expires_at is None or existing.expires_at > now:
            raise RBACError(
                "A Platform Owner assignment already exists.",
                409,
            )

        existing.revoked_at = now
        existing.revoked_by_admin_id = None
        existing.revocation_reason = (
            "Automatically closed because the assignment expired."
        )
        await record_platform_audit_event(
            db,
            actor_type="system",
            actor_id="control_plane_rbac_expiry",
            action="control_plane.role.expired",
            target_type="admin_role_assignment",
            target_id=existing.id,
            reason=existing.revocation_reason,
            before_state={
                "admin_user_id": existing.admin_user_id,
                "role_id": existing.role_id,
                "expires_at": existing.expires_at.isoformat(),
            },
            after_state={"revoked_at": now.isoformat()},
        )

    assignment = AdminRoleAssignment(
        admin_user_id=target.id,
        role_id=role.id,
        scope_type="platform",
        scope_id=None,
        assigned_by_admin_id=None,
        reason="Initial Platform Owner bootstrap.",
        assigned_at=now,
    )
    db.add(assignment)
    await db.flush()

    await record_platform_audit_event(
        db,
        actor_type="system",
        actor_id="control_plane_bootstrap",
        action="control_plane.platform_owner.bootstrapped",
        target_type="admin_role_assignment",
        target_id=assignment.id,
        reason="Initial Platform Owner bootstrap.",
        after_state={
            "admin_user_id": target.id,
            "role_key": role.key,
            "scope_type": "platform",
        },
    )
    return assignment


async def revoke_role(
    db: AsyncSession,
    *,
    assignment_id: str,
    revoked_by_admin_id: str,
    reason: str,
    correlation_id: str | None = None,
) -> AdminRoleAssignment:
    await _lock_rbac(db)

    if not reason or not reason.strip():
        raise RBACError("A revocation reason is required.")

    actor = await _active_admin(db, revoked_by_admin_id)
    result = await db.execute(
        select(AdminRoleAssignment)
        .where(AdminRoleAssignment.id == assignment_id)
        .with_for_update()
    )
    assignment = result.scalar_one_or_none()

    if assignment is None:
        raise RBACError("Role assignment not found.", 404)
    if assignment.revoked_at is not None:
        raise RBACError("Role assignment has already been revoked.", 409)

    role_result = await db.execute(
        select(AdminRole).where(AdminRole.id == assignment.role_id)
    )
    role = role_result.scalar_one()

    now = datetime.now(UTC)
    if (
        role.key == "platform_owner"
        and assignment.scope_type == "platform"
        and (assignment.expires_at is None or assignment.expires_at > now)
    ):
        owner_result = await db.execute(
            select(AdminRoleAssignment)
            .where(
                AdminRoleAssignment.role_id == role.id,
                AdminRoleAssignment.scope_type == "platform",
                AdminRoleAssignment.scope_id.is_(None),
                AdminRoleAssignment.revoked_at.is_(None),
                or_(
                    AdminRoleAssignment.expires_at.is_(None),
                    AdminRoleAssignment.expires_at > now,
                ),
            )
            .with_for_update()
        )
        if len(owner_result.scalars().all()) <= 1:
            raise RBACError(
                "The final active Platform Owner assignment cannot be revoked.",
                409,
            )

    before_state = {
        "admin_user_id": assignment.admin_user_id,
        "role_key": role.key,
        "scope_type": assignment.scope_type,
        "scope_id": assignment.scope_id,
        "expires_at": (
            assignment.expires_at.isoformat() if assignment.expires_at else None
        ),
        "revoked_at": None,
    }

    assignment.revoked_at = now
    assignment.revoked_by_admin_id = actor.id
    assignment.revocation_reason = reason.strip()
    await db.flush()

    await record_platform_audit_event(
        db,
        actor_type="admin",
        actor_id=actor.id,
        action="control_plane.role.revoked",
        target_type="admin_role_assignment",
        target_id=assignment.id,
        reason=reason.strip(),
        before_state=before_state,
        after_state={
            **before_state,
            "revoked_at": now.isoformat(),
            "revoked_by_admin_id": actor.id,
            "revocation_reason": reason.strip(),
        },
        correlation_id=correlation_id,
    )
    return assignment


async def get_staff_access(
    db: AsyncSession,
    admin_user_id: str,
) -> dict:
    repository = RBACRepository(db)
    scoped_access = await repository.list_scoped_access(
        admin_user_id=admin_user_id,
    )

    # Compatibility fields intentionally describe platform access only.
    # Workspace grants are exposed separately and never flattened.
    return {
        "roles": scoped_access["platform"]["roles"],
        "permissions": scoped_access["platform"]["permissions"],
        **scoped_access,
    }

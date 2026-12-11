from __future__ import annotations

import secrets
from datetime import UTC, datetime

from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.domains.admin_auth.auth_models import AdminMfaCredential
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


async def lock_rbac_mutations(db: AsyncSession) -> None:
    """Serialize operations that can change effective staff access."""
    await _lock_rbac(db)


async def seed_role_catalogue(db: AsyncSession) -> None:
    """Synchronize system roles and audit the exact before/after states."""
    # Catalogue synchronization changes effective permissions. Serialize it
    # with role assignment, revocation, bootstrap, recovery, and owner guards.
    await _lock_rbac(db)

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
        elif role.is_system:
            before_role = {
                "key": role.key,
                "name": role.name,
                "description": role.description,
                "is_active": role.is_active,
            }

        else:
            raise RBACError(
                f"Catalogue role {role_key!r} conflicts with a non-system role.",
                409,
            )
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
    if not await repository.has_permission(
        admin_user_id=assigner.id,
        permission_key="staff.roles.manage",
        scope_type=scope_type,
        scope_id=scope_id,
    ):
        raise RBACError(
            "You do not have staff.roles.manage permission at the requested scope.",
            403,
        )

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
            "permissions": sorted(permissions),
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
    """Perform the one-time initial Platform Owner bootstrap.

    Bootstrap never replaces historical ownership. A retry for the same
    still-valid owner returns the original assignment without creating
    another audit event.
    """
    await _lock_rbac(db)

    target = await _active_admin(
        db,
        target_admin_id,
        allow_invited=True,
    )
    role = await _get_role(db, "platform_owner")
    now = datetime.now(UTC)

    history_result = await db.execute(
        select(AdminRoleAssignment)
        .where(
            AdminRoleAssignment.role_id == role.id,
            AdminRoleAssignment.scope_type == "platform",
            AdminRoleAssignment.scope_id.is_(None),
        )
        .order_by(AdminRoleAssignment.assigned_at)
        .with_for_update()
    )
    if history := history_result.scalars().all():
        # Idempotent retry is permitted only for the same owner while
        # the original assignment remains valid.
        if len(history) == 1:
            existing = history[0]
            assignment_is_current = (
                existing.admin_user_id == target.id
                and existing.revoked_at is None
                and (existing.expires_at is None or existing.expires_at > now)
            )

            if assignment_is_current:
                return existing

        raise RBACError(
            "Initial Platform Owner bootstrap has already been used. "
            "Use the controlled owner recovery operation.",
            409,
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
            "scope_id": None,
        },
    )

    return assignment


async def recover_platform_owner(
    db: AsyncSession,
    *,
    target_admin_id: str,
    recovery_token: str,
    reason: str,
    operator_id: str,
    correlation_id: str | None = None,
) -> AdminRoleAssignment:
    """Replace Platform Owner through a controlled break-glass operation.

    This is deliberately not exposed through the normal staff API.

    The caller owns the transaction and must commit or roll back.

    Recovery requires:
    - A configured, valid recovery secret.
    - An explicit operational reason and operator identifier.
    - An active target staff identity.
    - Verified MFA for the target.
    """
    await _lock_rbac(db)

    configured_token = settings.CONTROL_PLANE_OWNER_RECOVERY_TOKEN

    if (
        not configured_token
        or not isinstance(recovery_token, str)
        or not recovery_token
        or not secrets.compare_digest(
            configured_token,
            recovery_token,
        )
    ):
        raise RBACError(
            "Platform Owner recovery authorization failed.",
            403,
        )

    if not isinstance(reason, str) or not reason.strip():
        raise RBACError(
            "A recovery reason is required.",
        )

    clean_reason = reason.strip()
    if len(clean_reason) > 500:
        raise RBACError(
            "Recovery reason cannot exceed 500 characters.",
        )

    if not isinstance(operator_id, str) or not operator_id.strip():
        raise RBACError(
            "An operational operator identifier is required.",
        )

    clean_operator_id = operator_id.strip()
    if len(clean_operator_id) > 160:
        raise RBACError(
            "Operator identifier cannot exceed 160 characters.",
        )

    if correlation_id is not None and (
        not correlation_id.strip() or len(correlation_id.strip()) > 120
    ):
        raise RBACError("Invalid correlation identifier.")

    target = await _active_admin(
        db,
        target_admin_id,
        allow_invited=False,
    )

    mfa_result = await db.execute(
        select(AdminMfaCredential)
        .where(
            AdminMfaCredential.admin_user_id == target.id,
            AdminMfaCredential.verified_at.is_not(None),
        )
        .with_for_update()
    )
    verified_mfa = mfa_result.scalar_one_or_none()

    if verified_mfa is None:
        raise RBACError(
            "The replacement Platform Owner must have verified MFA.",
            403,
        )

    role = await _get_role(db, "platform_owner")
    now = datetime.now(UTC)

    history_result = await db.execute(
        select(AdminRoleAssignment)
        .where(
            AdminRoleAssignment.role_id == role.id,
            AdminRoleAssignment.scope_type == "platform",
            AdminRoleAssignment.scope_id.is_(None),
            AdminRoleAssignment.revoked_at.is_(None),
        )
        .order_by(AdminRoleAssignment.assigned_at)
        .with_for_update()
    )
    outstanding_assignments = history_result.scalars().all()

    # A repeated operational invocation for the same target must not
    # rotate the assignment or create duplicate audit records.
    if (
        len(outstanding_assignments) == 1
        and outstanding_assignments[0].admin_user_id == target.id
        and (
            outstanding_assignments[0].expires_at is None
            or outstanding_assignments[0].expires_at > now
        )
    ):
        return outstanding_assignments[0]

    revoked_assignment_ids: list[str] = []

    for existing in outstanding_assignments:
        before_state = {
            "admin_user_id": existing.admin_user_id,
            "role_id": existing.role_id,
            "scope_type": existing.scope_type,
            "scope_id": existing.scope_id,
            "assigned_at": existing.assigned_at.isoformat(),
            "expires_at": (
                existing.expires_at.isoformat() if existing.expires_at else None
            ),
            "revoked_at": None,
        }

        existing.revoked_at = now
        existing.revoked_by_admin_id = None
        existing.revocation_reason = (
            "Replaced through controlled Platform Owner recovery."
        )

        await db.flush()

        revoked_assignment_ids.append(existing.id)

        await record_platform_audit_event(
            db,
            actor_type="service",
            actor_id="control_plane_owner_recovery",
            action="control_plane.platform_owner.recovery_revoked",
            target_type="admin_role_assignment",
            target_id=existing.id,
            reason=clean_reason,
            before_state=before_state,
            after_state={
                **before_state,
                "revoked_at": now.isoformat(),
                "revocation_reason": existing.revocation_reason,
            },
            metadata={
                "operator_id": clean_operator_id,
                "replacement_admin_id": target.id,
            },
            correlation_id=correlation_id,
        )

    assignment = AdminRoleAssignment(
        admin_user_id=target.id,
        role_id=role.id,
        scope_type="platform",
        scope_id=None,
        assigned_by_admin_id=None,
        reason=clean_reason,
        assigned_at=now,
    )
    db.add(assignment)
    await db.flush()

    await record_platform_audit_event(
        db,
        actor_type="service",
        actor_id="control_plane_owner_recovery",
        action="control_plane.platform_owner.recovered",
        target_type="admin_role_assignment",
        target_id=assignment.id,
        reason=clean_reason,
        before_state={
            "outstanding_assignment_ids": revoked_assignment_ids,
        },
        after_state={
            "admin_user_id": target.id,
            "role_key": role.key,
            "assignment_id": assignment.id,
            "scope_type": "platform",
            "scope_id": None,
        },
        metadata={
            "operator_id": clean_operator_id,
            "replaced_assignment_ids": revoked_assignment_ids,
        },
        correlation_id=correlation_id,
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

    repository = RBACRepository(db)
    if not await repository.has_permission(
        admin_user_id=actor.id,
        permission_key="staff.roles.manage",
        scope_type=assignment.scope_type,
        scope_id=assignment.scope_id,
    ):
        raise RBACError(
            "You do not have staff.roles.manage permission at the assignment scope.",
            403,
        )

    permissions = await _role_permissions(db, role.id)
    now = datetime.now(UTC)
    if (
        role.key == "platform_owner"
        and role.is_active
        and assignment.scope_type == "platform"
        and assignment.scope_id is None
        and (
            assignment.expires_at is None
            or assignment.expires_at > now
        )
    ):
        owner_result = await db.execute(
            select(AdminRoleAssignment.id)
            .join(
                AdminUser,
                AdminUser.id == AdminRoleAssignment.admin_user_id,
            )
            .join(
                AdminRole,
                AdminRole.id == AdminRoleAssignment.role_id,
            )
            .where(
                AdminRole.key == "platform_owner",
                AdminRole.is_active.is_(True),
                AdminRoleAssignment.scope_type == "platform",
                AdminRoleAssignment.scope_id.is_(None),
                AdminRoleAssignment.revoked_at.is_(None),
                or_(
                    AdminRoleAssignment.expires_at.is_(None),
                    AdminRoleAssignment.expires_at > now,
                ),
                AdminUser.status == AdminUserStatus.ACTIVE,
            )
            .with_for_update()
        )

        active_owner_assignment_ids = owner_result.scalars().all()

        if len(active_owner_assignment_ids) <= 1:
            raise RBACError(
                "The final active Platform Owner assignment cannot be revoked.",
                409,
            )

    before_state = {
        "admin_user_id": assignment.admin_user_id,
        "role_key": role.key,
        "permissions": sorted(permissions),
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

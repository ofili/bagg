from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.models import AdminUser
from app.domains.admin_auth.step_up import require_step_up
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.rbac.denial_audit import (
    persist_rbac_denial,
)
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
    AdminRolePermission,
)
from app.domains.control_plane.rbac.permissions import PERMISSIONS
from app.domains.control_plane.rbac.schemas import (
    RoleAssignmentCreate,
    RoleAssignmentResponse,
    RoleAssignmentRevoke,
)
from app.domains.control_plane.rbac.service import (
    RBACError,
    assign_role,
    get_staff_access,
    revoke_role,
    seed_role_catalogue,
)
from app.domains.control_plane.routes.permission_dependencies import (
    staff_roles_manage,
)

router = APIRouter(
    prefix="/staff/roles",
    tags=["Control Plane - Staff Roles"],
)

require_role_management_step_up = require_step_up("staff.roles.manage")


@router.get("")
async def list_roles(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(staff_roles_manage),
):
    response.headers["Cache-Control"] = "no-store"

    result = await db.execute(
        select(AdminRole).where(AdminRole.is_active.is_(True)).order_by(AdminRole.key)
    )
    roles = result.scalars().all()

    permission_result = await db.execute(
        select(AdminRolePermission.role_id, AdminRolePermission.permission_key)
    )
    permissions_by_role: dict[str, set[str]] = {}
    for role_id, permission_key in permission_result.all():
        permissions_by_role.setdefault(role_id, set()).add(permission_key)

    return [
        {
            "id": role.id,
            "key": role.key,
            "name": role.name,
            "description": role.description,
            "is_system": role.is_system,
            "permissions": sorted(permissions_by_role.get(role.id, set())),
        }
        for role in roles
    ]


@router.get("/permissions")
async def list_permissions(
    response: Response,
    context: ControlRequestContext = Depends(staff_roles_manage),
):
    response.headers["Cache-Control"] = "no-store"

    return [
        {
            "key": permission.key,
            "resource": permission.resource,
            "action": permission.action,
            "description": permission.description,
        }
        for permission in sorted(
            PERMISSIONS.values(),
            key=lambda item: item.key,
        )
    ]


@router.get("/assignments", response_model=list[RoleAssignmentResponse])
async def list_role_assignments(
    response: Response,
    admin_user_id: str | None = Query(default=None, max_length=40),
    role_key: str | None = Query(default=None, max_length=80),
    scope_type: str | None = Query(
        default=None,
        pattern="^(platform|workspace)$",
    ),
    scope_id: str | None = Query(default=None, max_length=160),
    active_only: bool = False,
    expiring_within_days: int | None = Query(default=None, ge=1, le=365),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(staff_roles_manage),
):
    response.headers["Cache-Control"] = "no-store"

    now = datetime.now(UTC)
    conditions: list = []
    joins: list = []

    if admin_user_id:
        conditions.append(AdminRoleAssignment.admin_user_id == admin_user_id.strip())
    if role_key:
        joins.append((AdminRole, AdminRole.id == AdminRoleAssignment.role_id))
        conditions.append(AdminRole.key == role_key.strip().lower())
    if scope_type:
        conditions.append(AdminRoleAssignment.scope_type == scope_type)
    if scope_id:
        conditions.append(AdminRoleAssignment.scope_id == scope_id.strip())
    if active_only:
        conditions.append(AdminRoleAssignment.revoked_at.is_(None))
        conditions.append(
            or_(
                AdminRoleAssignment.expires_at.is_(None),
                AdminRoleAssignment.expires_at > now,
            )
        )
    if expiring_within_days is not None:
        conditions.append(AdminRoleAssignment.revoked_at.is_(None))
        conditions.append(AdminRoleAssignment.expires_at.is_not(None))
        conditions.append(AdminRoleAssignment.expires_at > now)
        conditions.append(
            AdminRoleAssignment.expires_at <= now + timedelta(days=expiring_within_days)
        )

    count_statement = select(func.count(AdminRoleAssignment.id))
    statement = select(AdminRoleAssignment)

    for target, on_clause in joins:
        count_statement = count_statement.join(target, on_clause)
        statement = statement.join(target, on_clause)

    total = (await db.execute(count_statement.where(*conditions))).scalar_one()

    statement = (
        statement.where(*conditions)
        .order_by(AdminRoleAssignment.assigned_at.desc())
        .offset(offset)
        .limit(limit)
    )

    result = await db.execute(statement)
    response.headers["X-Total-Count"] = str(total)
    return list(result.scalars().all())


@router.get("/access/{admin_user_id}")
async def get_staff_role_access(
    admin_user_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(staff_roles_manage),
):
    response.headers["Cache-Control"] = "no-store"

    staff = (
        await db.execute(select(AdminUser).where(AdminUser.id == admin_user_id))
    ).scalar_one_or_none()
    if staff is None:
        raise HTTPException(status_code=404, detail="Staff identity not found.")

    return {
        "staff": {
            "id": staff.id,
            "email": staff.email,
            "full_name": staff.full_name,
            "status": staff.status,
        },
        "access": await get_staff_access(db, staff.id),
    }


@router.post(
    "/assignments",
    response_model=RoleAssignmentResponse,
    status_code=201,
)
async def create_role_assignment(
    payload: RoleAssignmentCreate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(staff_roles_manage),
    _step_up: ControlRequestContext = Depends(require_role_management_step_up),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        assignment = await assign_role(
            db,
            target_admin_id=payload.admin_user_id,
            role_key=payload.role_key,
            assigned_by_admin_id=context.staff.id,
            reason=payload.reason,
            scope_type=payload.scope_type,
            scope_id=payload.scope_id,
            expires_at=payload.expires_at,
            correlation_id=context.correlation_id,
        )
        await db.commit()
        await db.refresh(assignment)
        return assignment

    except RBACError as exc:
        if (
            exc.status_code == 403
            and exc.message.startswith(
                "You cannot assign a role containing permissions"
            )
        ):
            await persist_rbac_denial(
                db,
                actor_id=context.staff.id,
                action="control_plane.role.assignment.denied",
                target_type="admin_user",
                target_id=payload.admin_user_id,
                reason_code="permission_bundle_exceeds_actor_permissions",
                metadata={
                    "target_admin_id": payload.admin_user_id,
                    "role_key": payload.role_key.strip().lower(),
                    "scope_type": payload.scope_type,
                    "scope_id": payload.scope_id,
                },
                correlation_id=context.correlation_id,
            )
        else:
            await db.rollback()

        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc

    except Exception:
        await db.rollback()
        raise


@router.post(
    "/assignments/{assignment_id}/revoke",
    response_model=RoleAssignmentResponse,
)
async def revoke_role_assignment(
    assignment_id: str,
    payload: RoleAssignmentRevoke,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(staff_roles_manage),
    _step_up: ControlRequestContext = Depends(require_role_management_step_up),
):
    response.headers["Cache-Control"] = "no-store"

    # Capture the target and immutable assignment scope before calling the
    # service. The service may reject the operation after loading these rows;
    # the denial audit must retain the actual target and scope.
    assignment_result = await db.execute(
        select(AdminRoleAssignment).where(
            AdminRoleAssignment.id == assignment_id
        )
    )
    existing_assignment = assignment_result.scalar_one_or_none()

    denial_context: dict[str, str | None] | None = None

    if existing_assignment is not None:
        role_result = await db.execute(
            select(AdminRole).where(
                AdminRole.id == existing_assignment.role_id
            )
        )
        existing_role = role_result.scalar_one_or_none()

        denial_context = {
            "target_admin_id": existing_assignment.admin_user_id,
            "role_key": existing_role.key if existing_role else None,
            "scope_type": existing_assignment.scope_type,
            "scope_id": existing_assignment.scope_id,
        }

    try:
        assignment = await revoke_role(
            db,
            assignment_id=assignment_id,
            revoked_by_admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
        await db.commit()
        await db.refresh(assignment)
        return assignment

    except RBACError as exc:
        if (
            exc.status_code == 403
            and exc.message
            == (
                "You do not have staff.roles.manage permission "
                "at the assignment scope."
            )
            and denial_context is not None
        ):
            await persist_rbac_denial(
                db,
                actor_id=context.staff.id,
                action="control_plane.role.revocation.denied",
                target_type="admin_role_assignment",
                target_id=assignment_id,
                reason_code="missing_scope_permission",
                metadata={
                    "assignment_id": assignment_id,
                    **denial_context,
                },
                correlation_id=context.correlation_id,
            )
        else:
            await db.rollback()

        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc

    except Exception:
        await db.rollback()
        raise


@router.post("/catalogue/synchronize", status_code=204)
async def synchronize_role_catalogue(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(staff_roles_manage),
    _step_up: ControlRequestContext = Depends(require_role_management_step_up),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        await seed_role_catalogue(db)
        await db.commit()
    except Exception:
        await db.rollback()
        raise

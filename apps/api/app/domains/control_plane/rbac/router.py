from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.rbac.catalogue import ROLE_CATALOGUE
from app.domains.control_plane.rbac.dependencies import require_permission
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
)
from app.domains.control_plane.rbac.schemas import (
    RoleAssignmentCreate,
    RoleAssignmentResponse,
    RoleAssignmentRevoke,
)
from app.domains.control_plane.rbac.service import (
    RBACError,
    assign_role,
    revoke_role,
    seed_role_catalogue,
)

router = APIRouter(
    prefix="/staff/roles",
    tags=["Control Plane - Staff Roles"],
)

require_role_management = require_permission("staff.roles.manage")


@router.get("")
async def list_roles(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_role_management),
):
    response.headers["Cache-Control"] = "no-store"

    result = await db.execute(
        select(AdminRole).where(AdminRole.is_active.is_(True)).order_by(AdminRole.key)
    )
    roles = result.scalars().all()

    return [
        {
            "id": role.id,
            "key": role.key,
            "name": role.name,
            "description": role.description,
            "is_system": role.is_system,
            "permissions": sorted(
                ROLE_CATALOGUE.get(role.key, {}).get("permissions", ())
            ),
        }
        for role in roles
    ]


@router.get("/assignments", response_model=list[RoleAssignmentResponse])
async def list_role_assignments(
    response: Response,
    admin_user_id: str | None = None,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_role_management),
):
    response.headers["Cache-Control"] = "no-store"

    statement = select(AdminRoleAssignment).order_by(
        AdminRoleAssignment.assigned_at.desc()
    )
    if admin_user_id:
        statement = statement.where(AdminRoleAssignment.admin_user_id == admin_user_id)

    result = await db.execute(statement)
    return list(result.scalars().all())


@router.post(
    "/assignments",
    response_model=RoleAssignmentResponse,
    status_code=201,
)
async def create_role_assignment(
    payload: RoleAssignmentCreate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_role_management),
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
    context: ControlRequestContext = Depends(require_role_management),
):
    response.headers["Cache-Control"] = "no-store"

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
    context: ControlRequestContext = Depends(require_role_management),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        await seed_role_catalogue(db)
        await db.commit()
    except Exception:
        await db.rollback()
        raise

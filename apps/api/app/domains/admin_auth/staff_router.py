from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.admin_auth.auth_service import AdminAuthenticationService
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.schemas import (
    AdminAuthMessage,
    StaffAccountActionRequest,
    StaffAccountResponse,
    StaffInviteRequest,
)
from app.domains.admin_auth.service import AdminAuthError, AdminUserService
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.rbac.dependencies import require_permission
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
    AdminRolePermission,
)
from app.domains.control_plane.rbac.repository import RBACRepository
from app.domains.control_plane.rbac.service import RBACError, assign_role

router = APIRouter(
    prefix="/control/v1/staff/accounts",
    tags=["Control Plane - Staff Accounts"],
)

require_staff_management = require_permission("staff.accounts.manage")


def _raise_service_error(exc: AdminAuthError | RBACError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


async def _assigned_role_keys(
    db: AsyncSession,
    admin_user_ids: list[str],
) -> dict[str, list[str]]:
    """Role keys for display, regardless of account status.

    The permission path only counts roles for active identities; an invited or
    suspended staff member still needs their assigned role shown in the
    directory so operators know what access a decision affects.
    """
    if not admin_user_ids:
        return {}

    now = datetime.now(UTC)
    result = await db.execute(
        select(AdminRoleAssignment.admin_user_id, AdminRole.key)
        .join(AdminRole, AdminRole.id == AdminRoleAssignment.role_id)
        .where(
            AdminRoleAssignment.admin_user_id.in_(admin_user_ids),
            AdminRole.is_active.is_(True),
            AdminRoleAssignment.revoked_at.is_(None),
            or_(
                AdminRoleAssignment.expires_at.is_(None),
                AdminRoleAssignment.expires_at > now,
            ),
        )
        .distinct()
        .order_by(AdminRoleAssignment.admin_user_id, AdminRole.key)
    )

    roles: dict[str, list[str]] = {}
    for admin_user_id, role_key in result.all():
        roles.setdefault(admin_user_id, []).append(role_key)
    return roles


async def _staff_response(
    db: AsyncSession,
    admin: AdminUser,
    role_keys: list[str] | None = None,
) -> StaffAccountResponse:
    if role_keys is None:
        role_keys = (await _assigned_role_keys(db, [admin.id])).get(admin.id, [])

    return StaffAccountResponse(
        id=admin.id,
        email=admin.email,
        full_name=admin.full_name,
        status=admin.status,
        invited_at=admin.invited_at,
        activated_at=admin.activated_at,
        suspended_at=admin.suspended_at,
        disabled_at=admin.disabled_at,
        created_at=admin.created_at,
        roles=role_keys,
    )


async def _get_target(db: AsyncSession, admin_user_id: str) -> AdminUser:
    result = await db.execute(select(AdminUser).where(AdminUser.id == admin_user_id))
    admin = result.scalar_one_or_none()
    if admin is None:
        raise HTTPException(status_code=404, detail="Staff identity not found.")
    return admin


async def _count_active_platform_owners(
    db: AsyncSession,
    *,
    exclude_admin_id: str,
) -> int:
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
            AdminUser.id != exclude_admin_id,
            AdminRoleAssignment.revoked_at.is_(None),
            or_(
                AdminRoleAssignment.expires_at.is_(None),
                AdminRoleAssignment.expires_at > now,
            ),
        )
    )
    return int(result.scalar_one())


async def _ensure_not_final_owner(db: AsyncSession, admin_user_id: str) -> None:
    roles = await RBACRepository(db).list_active_role_keys(
        admin_user_id=admin_user_id,
        scope_type="platform",
    )
    if "platform_owner" not in roles:
        return

    remaining = await _count_active_platform_owners(
        db,
        exclude_admin_id=admin_user_id,
    )
    if remaining == 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="The final active Platform Owner cannot be suspended or disabled.",
        )


async def _preflight_role(
    db: AsyncSession,
    *,
    actor_id: str,
    role_key: str,
) -> AdminRole:
    result = await db.execute(
        select(AdminRole).where(
            AdminRole.key == role_key,
            AdminRole.is_active.is_(True),
        )
    )
    role = result.scalar_one_or_none()
    if role is None:
        raise HTTPException(status_code=404, detail="Active role not found.")

    permission_result = await db.execute(
        select(AdminRolePermission.permission_key).where(
            AdminRolePermission.role_id == role.id
        )
    )
    repository = RBACRepository(db)
    for permission_key in permission_result.scalars().all():
        if not await repository.has_permission(
            admin_user_id=actor_id,
            permission_key=permission_key,
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You cannot grant a role containing permissions you do not hold.",
            )

    return role


@router.get("", response_model=list[StaffAccountResponse])
async def list_staff_accounts(
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    account_status: str | None = Query(
        default=None,
        alias="status",
        pattern="^(invited|pending_activation|active|suspended|disabled)$",
    ),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    staff = await AdminUserService(db).list_staff(
        limit=limit,
        offset=offset,
        status=account_status,
    )
    role_map = await _assigned_role_keys(db, [member.id for member in staff])
    _no_store(response)
    return [
        await _staff_response(db, member, role_map.get(member.id, []))
        for member in staff
    ]


@router.post("/invite", response_model=StaffAccountResponse, status_code=201)
async def invite_staff_account(
    payload: StaffInviteRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    role_key = (payload.role_key or "support").strip().lower()
    reason = (payload.reason or f"Invited as {role_key}.").strip()

    await _preflight_role(db, actor_id=context.staff.id, role_key=role_key)

    try:
        admin = await AdminUserService(db).provision_staff_user(
            email=str(payload.email),
            full_name=payload.full_name,
            invited_by_admin_id=context.staff.id,
        )
        await assign_role(
            db,
            target_admin_id=admin.id,
            role_key=role_key,
            assigned_by_admin_id=context.staff.id,
            reason=reason,
            allow_invited_target=True,
            correlation_id=context.correlation_id,
        )
        await db.commit()
        await AdminAuthenticationService(db).issue_invitation(
            admin,
            actor_id=context.staff.id,
        )
    except (AdminAuthError, RBACError) as exc:
        await db.rollback()
        _raise_service_error(exc)

    await record_admin_auth_event(
        db,
        action="admin.staff.invited",
        target_id=admin.id,
        actor_id=context.staff.id,
        reason=reason,
        metadata={"email": admin.email, "role_key": role_key},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    _no_store(response)
    return await _staff_response(db, admin)


@router.post("/{admin_user_id}/invitation/resend", response_model=AdminAuthMessage)
async def resend_staff_invitation(
    admin_user_id: str,
    payload: StaffAccountActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    admin = await _get_target(db, admin_user_id)
    auth_service = AdminAuthenticationService(db)

    try:
        if admin.status == AdminUserStatus.INVITED:
            await auth_service.issue_invitation(admin, actor_id=context.staff.id)
        elif admin.status == AdminUserStatus.PENDING_ACTIVATION:
            await AdminUserService(db).reset_staff_account(admin.id)
            await auth_service.issue_invitation(
                admin,
                actor_id=context.staff.id,
                reissued=True,
            )
        else:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Only invited or pending-activation identities can receive "
                    "a new activation link. Use account reset instead."
                ),
            )
    except AdminAuthError as exc:
        _raise_service_error(exc)

    await record_admin_auth_event(
        db,
        action="admin.staff.invitation_resent",
        target_id=admin.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={"email": admin.email, "status": admin.status},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    _no_store(response)
    return AdminAuthMessage(message="A new activation link has been sent.")


@router.post("/{admin_user_id}/reset", response_model=AdminAuthMessage)
async def reset_staff_account(
    admin_user_id: str,
    payload: StaffAccountActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    if admin_user_id == context.staff.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Use your own security settings to change your credentials.",
        )

    await _ensure_not_final_owner(db, admin_user_id)

    admin = await _get_target(db, admin_user_id)

    try:
        admin = await AdminUserService(db).reset_staff_account(admin.id)
    except AdminAuthError as exc:
        _raise_service_error(exc)

    await record_admin_auth_event(
        db,
        action="admin.staff.credentials_reset",
        target_id=admin.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={"email": admin.email, "status": admin.status},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    try:
        await AdminAuthenticationService(db).issue_invitation(
            admin,
            actor_id=context.staff.id,
            reissued=True,
        )
    except AdminAuthError as exc:
        _raise_service_error(exc)

    _no_store(response)
    return AdminAuthMessage(
        message="Staff credentials were cleared and a fresh activation link was sent."
    )


@router.post("/{admin_user_id}/password-reset", response_model=AdminAuthMessage)
async def send_staff_password_reset(
    admin_user_id: str,
    payload: StaffAccountActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    try:
        await AdminAuthenticationService(db).send_password_reset(
            admin_user_id=admin_user_id,
            actor_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except AdminAuthError as exc:
        _raise_service_error(exc)

    _no_store(response)
    return AdminAuthMessage(message="A password reset link has been sent.")


@router.post("/{admin_user_id}/unlock", response_model=AdminAuthMessage)
async def unlock_staff_account(
    admin_user_id: str,
    payload: StaffAccountActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    try:
        admin = await AdminUserService(db).unlock_staff_user(admin_user_id)
    except AdminAuthError as exc:
        _raise_service_error(exc)

    await record_admin_auth_event(
        db,
        action="admin.staff.unlocked",
        target_id=admin.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={"email": admin.email},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    _no_store(response)
    return AdminAuthMessage(message="The staff password lock has been cleared.")


@router.post("/{admin_user_id}/suspend", response_model=AdminAuthMessage)
async def suspend_staff_account(
    admin_user_id: str,
    payload: StaffAccountActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    if admin_user_id == context.staff.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="You cannot suspend your own staff identity.",
        )

    await _ensure_not_final_owner(db, admin_user_id)

    try:
        admin = await AdminUserService(db).suspend_staff_user(admin_user_id)
    except AdminAuthError as exc:
        _raise_service_error(exc)

    await record_admin_auth_event(
        db,
        action="admin.staff.suspended",
        target_id=admin.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={"email": admin.email},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    _no_store(response)
    return AdminAuthMessage(message="Staff access has been suspended.")


@router.post("/{admin_user_id}/reactivate", response_model=AdminAuthMessage)
async def reactivate_staff_account(
    admin_user_id: str,
    payload: StaffAccountActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    try:
        admin = await AdminUserService(db).reactivate_staff_user(admin_user_id)
    except AdminAuthError as exc:
        _raise_service_error(exc)

    await record_admin_auth_event(
        db,
        action="admin.staff.reactivated",
        target_id=admin.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={"email": admin.email},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    _no_store(response)
    return AdminAuthMessage(message="Staff access has been reactivated. They must sign in again.")


@router.post("/{admin_user_id}/disable", response_model=AdminAuthMessage)
async def disable_staff_account(
    admin_user_id: str,
    payload: StaffAccountActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(require_staff_management),
):
    if admin_user_id == context.staff.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="You cannot disable your own staff identity.",
        )

    await _ensure_not_final_owner(db, admin_user_id)

    try:
        admin = await AdminUserService(db).disable_staff_user(admin_user_id)
    except AdminAuthError as exc:
        _raise_service_error(exc)

    await record_admin_auth_event(
        db,
        action="admin.staff.disabled",
        target_id=admin.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={"email": admin.email},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    _no_store(response)
    return AdminAuthMessage(message="Staff access has been disabled.")

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.admin_auth.step_up import require_step_up
from app.domains.auth.models import User, UserSession
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    customers_read,
    customers_reinstate,
    customers_suspend,
)
from app.domains.workspaces.models import Workspace

router = APIRouter()


class CustomerActionRequest(BaseModel):
    reason: str = Field(min_length=5, max_length=500)


@router.get("/customers")
async def list_control_plane_customers(
    response: Response,
    q: str | None = Query(default=None, max_length=120),
    status: str | None = Query(default=None, pattern="^(active|suspended)$"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(customers_read),
):
    response.headers["Cache-Control"] = "no-store"

    workspace_counts = (
        select(
            Workspace.owner_id.label("owner_id"),
            func.count(Workspace.id).label("workspace_count"),
        )
        .group_by(Workspace.owner_id)
        .subquery()
    )

    statement = (
        select(
            User,
            func.coalesce(workspace_counts.c.workspace_count, 0),
        )
        .outerjoin(workspace_counts, workspace_counts.c.owner_id == User.id)
        .order_by(User.created_at.desc(), User.id.desc())
    )

    if status == "active":
        statement = statement.where(User.is_active.is_(True))
    elif status == "suspended":
        statement = statement.where(User.is_active.is_(False))

    if q and q.strip():
        pattern = f"%{q.strip()}%"
        statement = statement.where(
            or_(
                User.id.ilike(pattern),
                User.email.ilike(pattern),
                User.full_name.ilike(pattern),
            )
        )

    rows = (await db.execute(statement.offset(offset).limit(limit))).all()

    return [
        {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "phone": user.phone,
            "is_active": user.is_active,
            "created_at": user.created_at,
            "workspace_count": int(ws_count),
        }
        for user, ws_count in rows
    ]


@router.get("/customers/{user_id}")
async def get_control_plane_customer(
    user_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(customers_read),
):
    response.headers["Cache-Control"] = "no-store"

    user = (
        await db.execute(
            select(User).where(User.id == user_id)
        )
    ).scalar_one_or_none()

    if user is None:
        raise HTTPException(status_code=404, detail="Customer not found.")

    workspaces = (
        await db.execute(
            select(Workspace)
            .where(Workspace.owner_id == user.id)
            .order_by(Workspace.created_at.desc())
        )
    ).scalars().all()

    now = datetime.now(UTC)
    sessions = (
        await db.execute(
            select(UserSession)
            .where(
                UserSession.user_id == user.id,
                UserSession.revoked_at.is_(None),
                UserSession.expires_at > now,
            )
            .order_by(UserSession.created_at.desc())
        )
    ).scalars().all()

    return {
        "id": user.id,
        "email": user.email,
        "full_name": user.full_name,
        "phone": user.phone,
        "is_active": user.is_active,
        "created_at": user.created_at,
        "workspaces": [
            {
                "id": ws.id,
                "name": ws.name,
                "business_name": ws.business_name,
                "tier": ws.tier,
                "country": ws.country,
                "default_currency": ws.default_currency,
            }
            for ws in workspaces
        ],
        "active_sessions": [
            {
                "id": session.id,
                "workspace_id": session.workspace_id,
                "created_at": session.created_at,
                "expires_at": session.expires_at,
            }
            for session in sessions
        ],
    }


@router.post("/customers/{user_id}/suspend")
async def suspend_control_plane_customer(
    user_id: str,
    payload: CustomerActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(customers_suspend),
    step_up: None = Depends(require_step_up("customers.suspend")),
):
    response.headers["Cache-Control"] = "no-store"

    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(
            status_code=422,
            detail="A meaningful reason is required.",
        )

    user = (
        await db.execute(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if user is None:
        raise HTTPException(status_code=404, detail="Customer not found.")

    if not user.is_active:
        raise HTTPException(
            status_code=409,
            detail="Customer account is already suspended.",
        )

    now = datetime.now(UTC)
    user.is_active = False

    revoked = await db.execute(
        update(UserSession)
        .where(
            UserSession.user_id == user.id,
            UserSession.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )

    await record_admin_auth_event(
        db,
        action="admin.customer.suspended",
        target_type="customer_user",
        target_id=user.id,
        actor_id=context.staff.id,
        reason=reason,
        metadata={
            "email": user.email,
            "revoked_count": int(revoked.rowcount or 0),
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()

    return {
        "message": "Customer account suspended and active sessions revoked."
    }


@router.post("/customers/{user_id}/reinstate")
async def reinstate_control_plane_customer(
    user_id: str,
    payload: CustomerActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(customers_reinstate),
    step_up: None = Depends(require_step_up("customers.reinstate")),
):
    response.headers["Cache-Control"] = "no-store"

    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(
            status_code=422,
            detail="A meaningful reason is required.",
        )

    user = (
        await db.execute(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if user is None:
        raise HTTPException(status_code=404, detail="Customer not found.")

    if user.is_active:
        raise HTTPException(
            status_code=409,
            detail="Customer account is already active.",
        )

    user.is_active = True

    await record_admin_auth_event(
        db,
        action="admin.customer.reinstated",
        target_type="customer_user",
        target_id=user.id,
        actor_id=context.staff.id,
        reason=reason,
        metadata={"email": user.email},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    return {"message": "Customer account reinstated."}


@router.post("/customers/{user_id}/sessions/revoke")
async def revoke_control_plane_customer_sessions(
    user_id: str,
    payload: CustomerActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(customers_suspend),
    step_up: None = Depends(require_step_up("security.sessions.revoke")),
):
    response.headers["Cache-Control"] = "no-store"

    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(
            status_code=422,
            detail="A meaningful reason is required.",
        )

    user = (
        await db.execute(
            select(User).where(User.id == user_id)
        )
    ).scalar_one_or_none()

    if user is None:
        raise HTTPException(status_code=404, detail="Customer not found.")

    now = datetime.now(UTC)
    revoked = await db.execute(
        update(UserSession)
        .where(
            UserSession.user_id == user.id,
            UserSession.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )

    count = int(revoked.rowcount or 0)

    await record_admin_auth_event(
        db,
        action="admin.customer.sessions_revoked",
        target_type="customer_user",
        target_id=user.id,
        actor_id=context.staff.id,
        reason=reason,
        metadata={
            "email": user.email,
            "revoked_count": count,
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()

    return {
        "message": (
            f"Revoked {count} active customer session"
            f"{'s' if count != 1 else ''}."
        )
    }
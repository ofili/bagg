from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.admin_auth.step_up import require_step_up
from app.domains.auth.models import User
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    workspace_read,
    workspaces_manage,
    workspaces_read,
)
from app.domains.entitlements.catalog import ENTITLEMENT_KEYS
from app.domains.entitlements.service import (
    get_workspace_entitlements,
    get_workspace_usage,
)
from app.domains.onboarding.models import OnboardingProgress
from app.domains.workspaces.models import Workspace

router = APIRouter()


@router.get("/workspaces")
async def list_control_plane_workspaces(
    response: Response,
    q: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(workspaces_read),
):
    response.headers["Cache-Control"] = "no-store"

    statement = (
        select(Workspace, User)
        .join(User, User.id == Workspace.owner_id)
        .order_by(Workspace.created_at.desc(), Workspace.id.desc())
    )

    if q and q.strip():
        pattern = f"%{q.strip()}%"
        statement = statement.where(
            or_(
                Workspace.id.ilike(pattern),
                Workspace.name.ilike(pattern),
                Workspace.business_name.ilike(pattern),
                User.email.ilike(pattern),
                User.full_name.ilike(pattern),
            )
        )

    rows = (await db.execute(statement.offset(offset).limit(limit))).all()

    return [
        {
            "id": workspace.id,
            "name": workspace.name,
            "business_name": workspace.business_name,
            "country": workspace.country,
            "default_currency": workspace.default_currency,
            "tier": workspace.tier,
            "onboarding_completed": workspace.onboarding_completed,
            "created_at": workspace.created_at,
            "owner": {
                "id": owner.id,
                "email": owner.email,
                "full_name": owner.full_name,
                "is_active": owner.is_active,
            },
        }
        for workspace, owner in rows
    ]


@router.get("/workspaces/{workspace_id}")
async def get_control_plane_workspace(
    workspace_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(workspace_read),
):
    response.headers["Cache-Control"] = "no-store"

    row = (
        await db.execute(
            select(Workspace, User)
            .join(User, User.id == Workspace.owner_id)
            .where(Workspace.id == workspace_id)
        )
    ).one_or_none()

    if row is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    workspace, owner = row

    resolution = await get_workspace_entitlements(
        db=db,
        workspace=workspace,
    )
    usage = await get_workspace_usage(
        db=db,
        workspace=workspace,
        snapshot=resolution,
    )

    return {
        "id": workspace.id,
        "name": workspace.name,
        "business_name": workspace.business_name,
        "country": workspace.country,
        "timezone": workspace.timezone,
        "default_currency": workspace.default_currency,
        "tier": workspace.tier,
        "onboarding_completed": workspace.onboarding_completed,
        "created_at": workspace.created_at,
        "owner": {
            "id": owner.id,
            "email": owner.email,
            "full_name": owner.full_name,
            "is_active": owner.is_active,
        },
        "subscription": {
            "plan": resolution["plan"],
            "subscription_status": resolution["subscription_status"],
            "access_source": resolution["access_source"],
            "is_paid": resolution["is_paid"],
            "in_grace_period": resolution["in_grace_period"],
            "current_period_end": resolution["current_period_end"],
        },
        "entitlements": resolution["entitlements"],
        "available_entitlement_keys": sorted(ENTITLEMENT_KEYS),
        "usage": usage,
    }


class WorkspaceOwnershipTransferRequest(BaseModel):
    target_user_id: str | None = Field(default=None, max_length=40)
    target_email: str | None = Field(default=None, max_length=320)
    reason: str = Field(min_length=5, max_length=500)

    @model_validator(mode="after")
    def validate_target(self):
        has_id = bool(self.target_user_id and self.target_user_id.strip())
        has_email = bool(self.target_email and self.target_email.strip())

        if has_id == has_email:
            raise ValueError(
                "Provide exactly one of target_user_id or target_email."
            )

        self.reason = self.reason.strip()
        if len(self.reason) < 5:
            raise ValueError("A meaningful reason is required.")

        return self


@router.post("/workspaces/{workspace_id}/transfer-ownership")
async def transfer_control_plane_workspace_ownership(
    workspace_id: str,
    payload: WorkspaceOwnershipTransferRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(workspaces_manage),
    step_up: None = Depends(require_step_up("workspaces.ownership.transfer")),
):
    response.headers["Cache-Control"] = "no-store"

    workspace = (
        await db.execute(
            select(Workspace)
            .where(Workspace.id == workspace_id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    if payload.target_user_id:
        target = (
            await db.execute(
                select(User)
                .where(
                    User.id == payload.target_user_id.strip(),
                    User.is_active.is_(True),
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
    else:
        target_email = (payload.target_email or "").strip().casefold()
        target = (
            await db.execute(
                select(User)
                .where(
                    func.lower(User.email) == target_email,
                    User.is_active.is_(True),
                )
                .with_for_update()
            )
        ).scalar_one_or_none()

    if target is None:
        raise HTTPException(
            status_code=404,
            detail="Target customer not found or inactive.",
        )

    if target.id == workspace.owner_id:
        raise HTTPException(
            status_code=409,
            detail="Target customer already owns this workspace.",
        )

    previous_owner_id = workspace.owner_id
    workspace.owner_id = target.id

    await record_admin_auth_event(
        db,
        action="admin.workspace.ownership_transferred",
        target_type="workspace",
        target_id=workspace.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={
            "previous_owner_id": previous_owner_id,
            "new_owner_id": target.id,
            "new_owner_email": target.email,
            "workspace_name": workspace.name,
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()

    return {
        "workspace_id": workspace.id,
        "previous_owner_id": previous_owner_id,
        "new_owner_id": target.id,
    }


class WorkspaceActionRequest(BaseModel):
    reason: str = Field(min_length=5, max_length=500)

    @model_validator(mode="after")
    def validate_reason(self):
        self.reason = self.reason.strip()
        if len(self.reason) < 5:
            raise ValueError("A meaningful reason is required.")
        return self


@router.post("/workspaces/{workspace_id}/onboarding/reset")
async def reset_control_plane_workspace_onboarding(
    workspace_id: str,
    payload: WorkspaceActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(workspaces_manage),
):
    response.headers["Cache-Control"] = "no-store"

    workspace = (
        await db.execute(
            select(Workspace)
            .where(Workspace.id == workspace_id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    previous_completed = workspace.onboarding_completed
    workspace.onboarding_completed = False

    progress = (
        await db.execute(
            select(OnboardingProgress)
            .where(OnboardingProgress.workspace_id == workspace.id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if progress is not None:
        progress.status = "not_started"
        progress.current_step = "business_profile"
        progress.completed_steps = []
        progress.skipped_steps = []
        progress.started_at = None
        progress.completed_at = None

    await record_admin_auth_event(
        db,
        action="admin.workspace.onboarding_reset",
        target_type="workspace",
        target_id=workspace.id,
        actor_id=context.staff.id,
        reason=payload.reason,
        metadata={
            "previous_completed": previous_completed,
            "progress_reset": progress is not None,
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()

    return {
        "workspace_id": workspace.id,
        "onboarding_completed": False,
        "progress_reset": progress is not None,
    }

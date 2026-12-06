from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.audit.models import PlatformAuditEvent
from app.domains.auth.models import User
from app.domains.control_plane import analytics_service
from app.domains.control_plane.context import (
    ControlRequestContext,
    get_control_request_context,
)
from app.domains.control_plane.rbac.dependencies import require_permission
from app.domains.control_plane.rbac.service import get_staff_access
from app.domains.entitlements.catalog import ENTITLEMENT_KEYS
from app.domains.entitlements.governance_schemas import (
    EntitlementOverrideCreate,
    EntitlementOverrideResponse,
    EntitlementOverrideRevoke,
)
from app.domains.entitlements.service import (
    get_workspace_entitlements,
    grant_entitlement_override,
    list_entitlement_overrides,
    revoke_entitlement_override,
)
from app.domains.workspaces.models import Workspace
from app.jobs.observability import get_background_operations

# Mounted at /control/v1 and temporarily at /control-plane in main.py.
# Both mounts enforce the same staff authentication and RBAC dependencies.
router = APIRouter(tags=["Control Plane"])


def analytics_filters(
    from_date: date | None,
    to_date: date | None,
    country: str | None,
    plan_code: str | None,
    acquisition_source: str | None,
) -> dict:
    if from_date and to_date and from_date > to_date:
        raise HTTPException(
            status_code=422,
            detail="from_date cannot be later than to_date.",
        )

    return {
        "from_date": from_date,
        "to_date": to_date,
        "country": country,
        "plan_code": plan_code,
        "acquisition_source": acquisition_source,
    }


@router.get("/operations/background")
async def background_operations(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("control_plane.operations.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    return await get_background_operations(db)


@router.get("/me")
async def get_control_plane_identity(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(get_control_request_context),
):
    response.headers["Cache-Control"] = "no-store"

    staff = context.staff
    access = await get_staff_access(db, staff.id)

    return {
        "authenticated": True,
        "is_control_plane_admin": True,
        "staff": {
            "id": staff.id,
            "email": staff.email,
            "full_name": staff.full_name,
            "status": staff.status,
        },
        "access": access,
    }


@router.get("/analytics/overview")
async def analytics_overview(
    response: Response,
    from_date: date | None = None,
    to_date: date | None = None,
    country: str | None = None,
    plan_code: str | None = None,
    acquisition_source: str | None = None,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("control_plane.analytics.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    return await analytics_service.get_overview(
        db,
        **analytics_filters(
            from_date,
            to_date,
            country,
            plan_code,
            acquisition_source,
        ),
    )


@router.get("/analytics/funnel")
async def analytics_funnel(
    response: Response,
    from_date: date | None = None,
    to_date: date | None = None,
    country: str | None = None,
    plan_code: str | None = None,
    acquisition_source: str | None = None,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("control_plane.analytics.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    return await analytics_service.get_funnel(
        db,
        **analytics_filters(
            from_date,
            to_date,
            country,
            plan_code,
            acquisition_source,
        ),
    )


@router.get("/analytics/cohorts")
async def analytics_cohorts(
    response: Response,
    from_date: date | None = None,
    to_date: date | None = None,
    country: str | None = None,
    plan_code: str | None = None,
    acquisition_source: str | None = None,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("control_plane.analytics.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    return await analytics_service.get_cohorts(
        db,
        **analytics_filters(
            from_date,
            to_date,
            country,
            plan_code,
            acquisition_source,
        ),
    )


@router.get("/analytics/segments")
async def analytics_segments(
    response: Response,
    segment: str = Query(
        default="incomplete_setup",
        max_length=64,
    ),
    from_date: date | None = None,
    to_date: date | None = None,
    country: str | None = None,
    plan_code: str | None = None,
    acquisition_source: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("control_plane.analytics.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    filters = analytics_filters(
        from_date,
        to_date,
        country,
        plan_code,
        acquisition_source,
    )

    try:
        return await analytics_service.get_segments(
            db,
            segment=segment,
            limit=limit,
            offset=offset,
            **filters,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc


@router.get("/analytics/billing")
async def analytics_billing(
    response: Response,
    from_date: date | None = None,
    to_date: date | None = None,
    country: str | None = None,
    plan_code: str | None = None,
    acquisition_source: str | None = None,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("control_plane.analytics.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    return await analytics_service.get_billing(
        db,
        **analytics_filters(
            from_date,
            to_date,
            country,
            plan_code,
            acquisition_source,
        ),
    )


@router.get("/analytics/events")
async def analytics_events(
    response: Response,
    from_date: date | None = None,
    to_date: date | None = None,
    country: str | None = None,
    plan_code: str | None = None,
    acquisition_source: str | None = None,
    event_name: str | None = Query(
        default=None,
        max_length=120,
    ),
    event_source: str | None = Query(
        default=None,
        max_length=32,
    ),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("control_plane.analytics.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    return await analytics_service.get_events(
        db,
        from_date=from_date,
        to_date=to_date,
        country=country,
        plan_code=plan_code,
        acquisition_source=acquisition_source,
        event_name=event_name,
        event_source=event_source,
        limit=limit,
        offset=offset,
    )


@router.get("/workspaces")
async def list_control_plane_workspaces(
    response: Response,
    q: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("workspaces.read")
    ),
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
    context: ControlRequestContext = Depends(
        require_permission(
            "workspaces.read",
            scope_type="workspace",
            scope_id_param="workspace_id",
        )
    ),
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
    resolution = await get_workspace_entitlements(db=db, workspace=workspace)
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
    }


@router.get(
    "/workspaces/{workspace_id}/entitlement-overrides",
    response_model=list[EntitlementOverrideResponse],
)
async def get_workspace_entitlement_overrides(
    workspace_id: str,
    response: Response,
    status_filter: str | None = Query(
        default=None,
        alias="status",
        pattern="^(active|revoked|expired)$",
    ),
    entitlement_key: str | None = Query(
        default=None,
        max_length=120,
    ),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission(
            "entitlements.read",
            scope_type="workspace",
            scope_id_param="workspace_id",
        )
    ),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        return await list_entitlement_overrides(
            db,
            workspace_id=workspace_id,
            status=status_filter,
            entitlement_key=entitlement_key,
            limit=limit,
            offset=offset,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc


@router.post(
    "/workspaces/{workspace_id}/entitlement-overrides",
    response_model=EntitlementOverrideResponse,
    status_code=201,
)
async def create_workspace_entitlement_override(
    workspace_id: str,
    payload: EntitlementOverrideCreate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission(
            "entitlements.grant",
            scope_type="workspace",
            scope_id_param="workspace_id",
        )
    ),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        return await grant_entitlement_override(
            db,
            workspace_id=workspace_id,
            entitlement_key=payload.entitlement_key,
            override_value=payload.override_value,
            reason=payload.reason,
            admin_id=context.staff.id,
            effective_at=payload.effective_at,
            expires_at=payload.expires_at,
            correlation_id=context.correlation_id,
        )
    except ValueError as exc:
        detail = str(exc)

        status_code = (
            404
            if detail == "Workspace not found."
            else 409 if detail.startswith("An active override already exists") else 422
        )

        raise HTTPException(
            status_code=status_code,
            detail=detail,
        ) from exc


@router.post(
    "/workspaces/{workspace_id}/entitlement-overrides/{override_id}/revoke",
    response_model=EntitlementOverrideResponse,
)
async def revoke_workspace_entitlement_override(
    workspace_id: str,
    override_id: str,
    payload: EntitlementOverrideRevoke,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission(
            "entitlements.revoke",
            scope_type="workspace",
            scope_id_param="workspace_id",
        )
    ),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        return await revoke_entitlement_override(
            db,
            workspace_id=workspace_id,
            override_id=override_id,
            admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except ValueError as exc:
        detail = str(exc)

        status_code = (
            404
            if detail
            in {
                "Workspace not found.",
                "Entitlement override not found.",
            }
            else 409 if detail.startswith("Only active overrides") else 422
        )

        raise HTTPException(
            status_code=status_code,
            detail=detail,
        ) from exc


@router.get("/audit")
async def list_platform_audit_events(
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    action: str | None = Query(default=None, max_length=120),
    outcome: str | None = Query(
        default=None,
        pattern="^(success|failure|denied|partial)$",
    ),
    target_id: str | None = Query(default=None, max_length=160),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("audit.platform.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    statement = select(PlatformAuditEvent).order_by(
        PlatformAuditEvent.occurred_at.desc(),
        PlatformAuditEvent.id.desc(),
    )
    if action:
        statement = statement.where(PlatformAuditEvent.action == action.strip())
    if outcome:
        statement = statement.where(PlatformAuditEvent.outcome == outcome)
    if target_id:
        statement = statement.where(
            PlatformAuditEvent.target_id == target_id.strip()
        )

    result = await db.execute(statement.offset(offset).limit(limit))
    events = result.scalars().all()
    return [
        {
            "id": event.id,
            "actor_type": event.actor_type,
            "actor_id": event.actor_id,
            "action": event.action,
            "target_type": event.target_type,
            "target_id": event.target_id,
            "outcome": event.outcome,
            "reason": event.reason,
            "metadata": event.metadata_json,
            "correlation_id": event.correlation_id,
            "occurred_at": event.occurred_at,
        }
        for event in events
    ]

import csv
import io
import json
import re
from datetime import UTC, date, datetime, time, timedelta

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.admin_auth.auth_models import AdminCredential, AdminSession
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.security_settings import (
    SecuritySettingsError,
    get_effective_security_settings,
    update_security_settings,
)
from app.domains.admin_auth.service import AdminAuthError, AdminUserService
from app.domains.admin_auth.staff_router import _ensure_not_final_owner
from app.domains.attachments.models import Attachment
from app.domains.attachments.service import (
    ALLOWED_ATTACHMENT_CONTENT_TYPES,
    MAX_ATTACHMENT_SIZE_BYTES,
    AttachmentError,
    quarantine_attachment,
    release_attachment,
    update_attachment_policy,
)
from app.domains.audit.models import PlatformAuditEvent
from app.domains.audit.service import record_platform_audit_event
from app.domains.auth.models import User, UserSession
from app.domains.billing.models import (
    BillingCheckout,
    CreditLedgerEntry,
    Subscription,
    WebhookEvent,
)
from app.domains.billing.repository import BillingRepository
from app.domains.compliance.models import AbuseReport
from app.domains.control_plane import analytics_service
from app.domains.control_plane.context import (
    ControlRequestContext,
    get_control_request_context,
)
from app.domains.control_plane.rbac.dependencies import require_permission
from app.domains.control_plane.rbac.service import get_staff_access
from app.domains.control_plane.security_models import SecurityIncident
from app.domains.documents.models import DocumentGenerationJob
from app.domains.entitlements.catalog import ENTITLEMENT_KEYS, get_entitlement_catalog
from app.domains.entitlements.governance_schemas import (
    EntitlementOverrideCreate,
    EntitlementOverrideResponse,
    EntitlementOverrideRevoke,
)
from app.domains.entitlements.service import (
    get_workspace_entitlements,
    get_workspace_usage,
    grant_entitlement_override,
    list_entitlement_overrides,
    revoke_entitlement_override,
)
from app.domains.onboarding.models import OnboardingProgress
from app.domains.security.models import SecurityAuditEvent
from app.domains.workspaces.models import Workspace
from app.integrations.email_models import EmailOutbox
from app.jobs.observability import get_background_operations

# Mounted at /control/v1 and temporarily at /control-plane in main.py.
# Both mounts enforce the same staff authentication and RBAC dependencies.
router = APIRouter(tags=["Control Plane"])

# Platform-scoped permissions
_control_plane_operations_read = require_permission("control_plane.operations.read")
_control_plane_analytics_read = require_permission("control_plane.analytics.read")
_workspaces_read = require_permission("workspaces.read")
_audit_platform_read = require_permission("audit.platform.read")
_communications_retry = require_permission("communications.retry")
_automation_jobs_retry = require_permission("automation.jobs.retry")
_platform_settings_manage = require_permission("platform.settings.manage")

# Workspace-scoped permissions
_workspace_read = require_permission(
    "workspaces.read",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
_workspaces_manage = require_permission(
    "workspaces.manage",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
_entitlements_read = require_permission(
    "entitlements.read",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
_entitlements_grant = require_permission(
    "entitlements.grant",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
_entitlements_revoke = require_permission(
    "entitlements.revoke",
    scope_type="workspace",
    scope_id_param="workspace_id",
)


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
    context: ControlRequestContext = Depends(_control_plane_operations_read),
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
    context: ControlRequestContext = Depends(_control_plane_analytics_read),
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
    context: ControlRequestContext = Depends(_control_plane_analytics_read),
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
    context: ControlRequestContext = Depends(_control_plane_analytics_read),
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
    context: ControlRequestContext = Depends(_control_plane_analytics_read),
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
    context: ControlRequestContext = Depends(_control_plane_analytics_read),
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
    context: ControlRequestContext = Depends(_control_plane_analytics_read),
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
    context: ControlRequestContext = Depends(_workspaces_read),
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
    context: ControlRequestContext = Depends(_workspace_read),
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
    context: ControlRequestContext = Depends(_workspaces_manage),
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
    context: ControlRequestContext = Depends(_workspaces_manage),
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


@router.get("/entitlements/catalog")
async def get_control_plane_entitlement_catalog(
    response: Response,
    context: ControlRequestContext = Depends(
        require_permission("entitlements.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    return get_entitlement_catalog()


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
    context: ControlRequestContext = Depends(_entitlements_read),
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
    context: ControlRequestContext = Depends(_entitlements_grant),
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
    context: ControlRequestContext = Depends(_entitlements_revoke),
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


def _platform_audit_conditions(
    *,
    action: str | None,
    outcome: str | None,
    target_id: str | None,
    target_type: str | None,
    actor_type: str | None,
    actor_id: str | None,
    correlation_id: str | None,
    from_date: date | None,
    to_date: date | None,
) -> list:
    if from_date and to_date and from_date > to_date:
        raise HTTPException(
            status_code=422,
            detail="from_date cannot be later than to_date.",
        )

    conditions: list = []

    if action:
        conditions.append(PlatformAuditEvent.action == action.strip())
    if outcome:
        conditions.append(PlatformAuditEvent.outcome == outcome)
    if target_id:
        conditions.append(PlatformAuditEvent.target_id == target_id.strip())
    if target_type:
        conditions.append(PlatformAuditEvent.target_type == target_type.strip())
    if actor_type:
        conditions.append(PlatformAuditEvent.actor_type == actor_type)
    if actor_id:
        conditions.append(PlatformAuditEvent.actor_id == actor_id.strip())
    if correlation_id:
        conditions.append(
            PlatformAuditEvent.correlation_id == correlation_id.strip()
        )
    if from_date:
        conditions.append(
            PlatformAuditEvent.occurred_at
            >= datetime.combine(from_date, time.min, tzinfo=UTC)
        )
    if to_date:
        conditions.append(
            PlatformAuditEvent.occurred_at
            < datetime.combine(
                to_date + timedelta(days=1),
                time.min,
                tzinfo=UTC,
            )
        )

    return conditions


def _serialize_platform_audit_event(event: PlatformAuditEvent) -> dict:
    return {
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
    target_type: str | None = Query(default=None, max_length=80),
    actor_type: str | None = Query(
        default=None,
        pattern="^(admin|system|service)$",
    ),
    actor_id: str | None = Query(default=None, max_length=160),
    correlation_id: str | None = Query(default=None, max_length=120),
    from_date: date | None = None,
    to_date: date | None = None,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(_audit_platform_read),
):
    response.headers["Cache-Control"] = "no-store"

    conditions = _platform_audit_conditions(
        action=action,
        outcome=outcome,
        target_id=target_id,
        target_type=target_type,
        actor_type=actor_type,
        actor_id=actor_id,
        correlation_id=correlation_id,
        from_date=from_date,
        to_date=to_date,
    )

    total = (
        await db.execute(
            select(func.count(PlatformAuditEvent.id)).where(*conditions)
        )
    ).scalar_one()

    statement = (
        select(PlatformAuditEvent)
        .where(*conditions)
        .order_by(
            PlatformAuditEvent.occurred_at.desc(),
            PlatformAuditEvent.id.desc(),
        )
        .offset(offset)
        .limit(limit)
    )
    events = (await db.execute(statement)).scalars().all()

    response.headers["X-Total-Count"] = str(total)
    return [_serialize_platform_audit_event(event) for event in events]


def _csv_safe(value: str) -> str:
    """Neutralize spreadsheet formula prefixes in exported text cells.

    Audit fields can contain operator-supplied text. Prefixing a leading
    formula character keeps spreadsheet applications from executing it.
    """

    if value.startswith(("=", "+", "-", "@", "\t", "\r")):
        return f"'{value}"
    return value


@router.get("/audit/export")
async def export_platform_audit_events(
    action: str | None = Query(default=None, max_length=120),
    outcome: str | None = Query(
        default=None,
        pattern="^(success|failure|denied|partial)$",
    ),
    target_id: str | None = Query(default=None, max_length=160),
    target_type: str | None = Query(default=None, max_length=80),
    actor_type: str | None = Query(
        default=None,
        pattern="^(admin|system|service)$",
    ),
    actor_id: str | None = Query(default=None, max_length=160),
    correlation_id: str | None = Query(default=None, max_length=120),
    from_date: date | None = None,
    to_date: date | None = None,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(_audit_platform_read),
):
    conditions = _platform_audit_conditions(
        action=action,
        outcome=outcome,
        target_id=target_id,
        target_type=target_type,
        actor_type=actor_type,
        actor_id=actor_id,
        correlation_id=correlation_id,
        from_date=from_date,
        to_date=to_date,
    )

    events = (
        await db.execute(
            select(PlatformAuditEvent)
            .where(*conditions)
            .order_by(
                PlatformAuditEvent.occurred_at.desc(),
                PlatformAuditEvent.id.desc(),
            )
            .limit(10000)
        )
    ).scalars().all()

    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "id",
            "occurred_at",
            "actor_type",
            "actor_id",
            "action",
            "target_type",
            "target_id",
            "outcome",
            "reason",
            "correlation_id",
            "before_state",
            "after_state",
            "metadata",
        ]
    )

    for event in events:
        writer.writerow(
            [
                _csv_safe(event.id),
                event.occurred_at.isoformat(),
                event.actor_type,
                _csv_safe(event.actor_id or ""),
                _csv_safe(event.action),
                _csv_safe(event.target_type),
                _csv_safe(event.target_id),
                event.outcome,
                _csv_safe(event.reason or ""),
                _csv_safe(event.correlation_id or ""),
                json.dumps(event.before_state, sort_keys=True)
                if event.before_state is not None
                else "",
                json.dumps(event.after_state, sort_keys=True)
                if event.after_state is not None
                else "",
                json.dumps(event.metadata_json, sort_keys=True),
            ]
        )

    await record_platform_audit_event(
        db,
        actor_type="admin",
        actor_id=context.staff.id,
        action="control_plane.audit.exported",
        target_type="platform_audit_event",
        target_id="platform",
        reason="Platform audit export.",
        metadata={
            "row_count": len(events),
            "filters": {
                "action": action,
                "outcome": outcome,
                "target_id": target_id,
                "target_type": target_type,
                "actor_type": actor_type,
                "actor_id": actor_id,
                "correlation_id": correlation_id,
                "from_date": from_date.isoformat() if from_date else None,
                "to_date": to_date.isoformat() if to_date else None,
            },
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()

    filename = f"platform-audit-{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}.csv"
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )


@router.get("/operations/failures")
async def list_operations_failures(
    response: Response,
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(_control_plane_operations_read),
):
    response.headers["Cache-Control"] = "no-store"

    failed_emails = (
        (
            await db.execute(
                select(EmailOutbox)
                .where(EmailOutbox.status == "failed")
                .order_by(EmailOutbox.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    failed_jobs = (
        (
            await db.execute(
                select(DocumentGenerationJob)
                .where(DocumentGenerationJob.status == "failed")
                .order_by(DocumentGenerationJob.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    return {
        "emails": [
            {
                "id": email.id,
                "message_type": email.message_type,
                "aggregate_id": email.aggregate_id,
                "status": email.status,
                "attempts": email.attempts,
                "last_error_code": email.last_error_code,
                "failed_at": email.failed_at,
                "created_at": email.created_at,
            }
            for email in failed_emails
        ],
        "document_jobs": [
            {
                "id": job.id,
                "workspace_id": job.workspace_id,
                "document_type": job.document_type,
                "source_id": job.source_id,
                "status": job.status,
                "attempts": job.attempts,
                "last_error_code": job.last_error_code,
                "created_at": job.created_at,
            }
            for job in failed_jobs
        ],
    }


@router.post("/operations/communications/{email_id}/retry")
async def retry_failed_communication(
    email_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(_communications_retry),
):
    response.headers["Cache-Control"] = "no-store"
    email = (
        await db.execute(
            select(EmailOutbox).where(EmailOutbox.id == email_id).with_for_update()
        )
    ).scalar_one_or_none()
    if email is None:
        raise HTTPException(status_code=404, detail="Communication record not found.")
    if email.status != "failed":
        raise HTTPException(
            status_code=409,
            detail="Only failed communications can be retried.",
        )

    now = datetime.now(UTC)
    email.status = "pending"
    email.available_at = now
    email.locked_at = None
    email.locked_by = None
    email.failed_at = None
    await record_admin_auth_event(
        db,
        action="admin.operations.communication_retried",
        target_type="email_outbox",
        target_id=email.id,
        actor_id=context.staff.id,
        metadata={"message_type": email.message_type},
        correlation_id=context.correlation_id,
    )
    await db.commit()
    return {"message": "Communication queued for retry."}


@router.post("/operations/jobs/{job_id}/retry")
async def retry_failed_document_job(
    job_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(_automation_jobs_retry),
):
    response.headers["Cache-Control"] = "no-store"
    job = (
        await db.execute(
            select(DocumentGenerationJob)
            .where(DocumentGenerationJob.id == job_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Document job not found.")
    if job.status != "failed":
        raise HTTPException(
            status_code=409,
            detail="Only failed jobs can be retried.",
        )

    now = datetime.now(UTC)
    job.status = "pending"
    job.available_at = now
    job.locked_at = None
    job.locked_by = None
    job.claim_token = None
    await record_admin_auth_event(
        db,
        action="admin.operations.job_retried",
        target_type="document_generation_job",
        target_id=job.id,
        actor_id=context.staff.id,
        metadata={
            "document_type": job.document_type,
            "workspace_id": job.workspace_id,
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()
    return {"message": "Document job queued for retry."}


def _serialize_control_plane_settings(effective: dict[str, int]) -> dict:
    return {
        "environment": settings.ENVIRONMENT,
        "admin_email_domain": settings.control_plane_admin_email_domain,
        "session_hours": effective["session_hours"],
        "max_password_failures": effective["max_password_failures"],
        "password_lock_minutes": effective["password_lock_minutes"],
        "password_reset_minutes": effective["password_reset_minutes"],
        "owner_recovery_configured": bool(settings.CONTROL_PLANE_OWNER_RECOVERY_TOKEN),
    }


@router.get("/settings")
async def get_control_plane_settings(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(_platform_settings_manage),
):
    response.headers["Cache-Control"] = "no-store"
    return _serialize_control_plane_settings(
        await get_effective_security_settings(db)
    )


class SecuritySettingsUpdateRequest(BaseModel):
    session_hours: int | None = Field(default=None, ge=1, le=168)
    max_password_failures: int | None = Field(default=None, ge=3, le=20)
    password_lock_minutes: int | None = Field(default=None, ge=1, le=1440)
    password_reset_minutes: int | None = Field(default=None, ge=5, le=1440)
    reason: str = Field(min_length=5, max_length=500)

    @model_validator(mode="after")
    def validate_reason(self):
        self.reason = self.reason.strip()
        if len(self.reason) < 5:
            raise ValueError("A meaningful reason is required.")
        return self


@router.patch("/settings")
async def update_control_plane_settings(
    payload: SecuritySettingsUpdateRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(_platform_settings_manage),
):
    response.headers["Cache-Control"] = "no-store"

    changes = payload.model_dump(
        exclude={"reason"},
        exclude_none=True,
    )
    if not changes:
        raise HTTPException(
            status_code=422,
            detail="At least one setting must be provided.",
        )

    try:
        effective = await update_security_settings(
            db,
            changes=changes,
            reason=payload.reason,
            actor_id=context.staff.id,
            correlation_id=context.correlation_id,
        )
        await db.commit()
    except SecuritySettingsError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc
    except Exception:
        await db.rollback()
        raise

    return _serialize_control_plane_settings(effective)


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
    context: ControlRequestContext = Depends(
        require_permission("customers.read")
    ),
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
    context: ControlRequestContext = Depends(
        require_permission("customers.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    user = (
        await db.execute(select(User).where(User.id == user_id))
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
    context: ControlRequestContext = Depends(
        require_permission("customers.suspend")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="A meaningful reason is required.")

    user = (
        await db.execute(select(User).where(User.id == user_id).with_for_update())
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="Customer not found.")
    if not user.is_active:
        raise HTTPException(status_code=409, detail="Customer account is already suspended.")

    now = datetime.now(UTC)
    user.is_active = False
    revoked = await db.execute(
        update(UserSession)
        .where(UserSession.user_id == user.id, UserSession.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    await record_admin_auth_event(
        db,
        action="admin.customer.suspended",
        target_type="customer_user",
        target_id=user.id,
        actor_id=context.staff.id,
        reason=reason,
        metadata={"email": user.email, "revoked_count": int(revoked.rowcount or 0)},
        correlation_id=context.correlation_id,
    )
    await db.commit()
    return {"message": "Customer account suspended and active sessions revoked."}


@router.post("/customers/{user_id}/reinstate")
async def reinstate_control_plane_customer(
    user_id: str,
    payload: CustomerActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("customers.reinstate")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="A meaningful reason is required.")

    user = (
        await db.execute(select(User).where(User.id == user_id).with_for_update())
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="Customer not found.")
    if user.is_active:
        raise HTTPException(status_code=409, detail="Customer account is already active.")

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
    context: ControlRequestContext = Depends(
        require_permission("customers.suspend")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="A meaningful reason is required.")

    user = (
        await db.execute(select(User).where(User.id == user_id))
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="Customer not found.")

    now = datetime.now(UTC)
    revoked = await db.execute(
        update(UserSession)
        .where(UserSession.user_id == user.id, UserSession.revoked_at.is_(None))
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
        metadata={"email": user.email, "revoked_count": count},
        correlation_id=context.correlation_id,
    )
    await db.commit()
    return {"message": f"Revoked {count} active customer session{'s' if count != 1 else ''}."}


class CreditAdjustmentRequest(BaseModel):
    delta: int = Field(ge=-10000, le=10000)
    reason: str = Field(min_length=5, max_length=500)


_IDEMPOTENCY_KEY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$")


def _normalize_idempotency_key(value: str | None) -> str | None:
    if value is None:
        return None

    clean = value.strip()
    if not _IDEMPOTENCY_KEY_PATTERN.fullmatch(clean):
        raise HTTPException(
            status_code=422,
            detail=(
                "Idempotency-Key must be 8-128 characters and contain only "
                "letters, digits, dot, underscore, colon, or hyphen."
            ),
        )
    return clean


def _credit_adjustment_response(entry: CreditLedgerEntry) -> dict:
    return {
        "workspace_id": entry.workspace_id,
        "entry_id": entry.id,
        "delta": entry.amount,
        "balance_after": entry.balance_after,
    }


@router.get("/billing/overview")
async def get_control_plane_billing_overview(
    response: Response,
    q: str | None = Query(default=None, max_length=120),
    subscription_status: str | None = Query(
        default=None,
        pattern="^(active|past_due|canceled|downgraded)$",
    ),
    checkout_status: str | None = Query(default=None, max_length=24),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("billing.subscriptions.read")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    sub_stmt = (
        select(Subscription, Workspace)
        .join(Workspace, Workspace.id == Subscription.workspace_id)
        .order_by(Subscription.updated_at.desc())
        .limit(limit)
    )
    if subscription_status:
        sub_stmt = sub_stmt.where(Subscription.status == subscription_status)
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        sub_stmt = sub_stmt.where(
            or_(
                Workspace.id.ilike(pattern),
                Workspace.business_name.ilike(pattern),
                Subscription.processor_subscription_code.ilike(pattern),
            )
        )

    subscriptions = (await db.execute(sub_stmt)).all()

    co_stmt = (
        select(BillingCheckout, Workspace)
        .join(Workspace, Workspace.id == BillingCheckout.workspace_id)
        .order_by(BillingCheckout.created_at.desc())
        .limit(limit)
    )
    if checkout_status and checkout_status.strip():
        co_stmt = co_stmt.where(BillingCheckout.status == checkout_status.strip())
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        co_stmt = co_stmt.where(
            or_(
                Workspace.id.ilike(pattern),
                Workspace.business_name.ilike(pattern),
                BillingCheckout.provider_reference.ilike(pattern),
                BillingCheckout.provider_transaction_id.ilike(pattern),
            )
        )

    checkouts = (await db.execute(co_stmt)).all()

    webhooks = (
        await db.execute(
            select(WebhookEvent)
            .where(
                or_(
                    WebhookEvent.processed.is_(False),
                    WebhookEvent.error_message.is_not(None),
                )
            )
            .order_by(WebhookEvent.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    return {
        "subscriptions": [
            {
                "id": sub.id,
                "workspace_id": sub.workspace_id,
                "business_name": ws.business_name,
                "tier": sub.tier,
                "status": sub.status,
                "plan_code": sub.plan_code,
                "currency": sub.currency,
                "amount_minor": sub.amount_minor,
                "billing_interval": sub.billing_interval,
                "processor": sub.processor,
                "processor_subscription_code": sub.processor_subscription_code,
                "current_period_end": sub.current_period_end,
                "cancel_at_period_end": sub.cancel_at_period_end,
                "dunning_attempts": sub.dunning_attempts,
                "updated_at": sub.updated_at,
            }
            for sub, ws in subscriptions
        ],
        "checkouts": [
            {
                "id": co.id,
                "workspace_id": co.workspace_id,
                "business_name": ws.business_name,
                "provider": co.provider,
                "provider_reference": co.provider_reference,
                "provider_transaction_id": co.provider_transaction_id,
                "purchase_type": co.purchase_type,
                "plan_code": co.plan_code,
                "pack_code": co.pack_code,
                "currency": co.currency,
                "amount_minor": co.amount_minor,
                "status": co.status,
                "failure_reason": co.failure_reason,
                "paid_at": co.paid_at,
                "created_at": co.created_at,
            }
            for co, ws in checkouts
        ],
        "webhook_issues": [
            {
                "id": wh.id,
                "processor": wh.processor,
                "event_type": wh.event_type,
                "processed": wh.processed,
                "error_message": wh.error_message,
                "created_at": wh.created_at,
            }
            for wh in webhooks
        ],
    }


@router.get("/workspaces/{workspace_id}/billing")
async def get_workspace_billing(
    workspace_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission(
            "billing.subscriptions.read",
            scope_type="workspace",
            scope_id_param="workspace_id",
        )
    ),
):
    response.headers["Cache-Control"] = "no-store"

    workspace = (
        await db.execute(select(Workspace).where(Workspace.id == workspace_id))
    ).scalar_one_or_none()
    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    repo = BillingRepository(db)
    subscription = await repo.get_subscription(workspace_id)
    credit_balance = await repo.get_credit_balance(workspace_id)
    ledger = await repo.list_credit_history(workspace_id, limit=25)
    checkouts = (
        await db.execute(
            select(BillingCheckout)
            .where(BillingCheckout.workspace_id == workspace_id)
            .order_by(BillingCheckout.created_at.desc())
            .limit(25)
        )
    ).scalars().all()

    return {
        "workspace_id": workspace_id,
        "subscription": (
            {
                "id": subscription.id,
                "tier": subscription.tier,
                "status": subscription.status,
                "plan_code": subscription.plan_code,
                "currency": subscription.currency,
                "amount_minor": subscription.amount_minor,
                "billing_interval": subscription.billing_interval,
                "processor": subscription.processor,
                "processor_subscription_code": subscription.processor_subscription_code,
                "current_period_end": subscription.current_period_end,
                "cancel_at_period_end": subscription.cancel_at_period_end,
                "dunning_attempts": subscription.dunning_attempts,
            }
            if subscription
            else None
        ),
        "credit_balance": credit_balance,
        "credit_ledger": [
            {
                "id": entry.id,
                "amount": entry.amount,
                "balance_after": entry.balance_after,
                "reason": entry.reason,
                "description": entry.description,
                "reference": entry.reference,
                "created_at": entry.created_at,
            }
            for entry in ledger
        ],
        "checkouts": [
            {
                "id": co.id,
                "provider": co.provider,
                "provider_reference": co.provider_reference,
                "provider_transaction_id": co.provider_transaction_id,
                "purchase_type": co.purchase_type,
                "plan_code": co.plan_code,
                "pack_code": co.pack_code,
                "currency": co.currency,
                "amount_minor": co.amount_minor,
                "status": co.status,
                "failure_reason": co.failure_reason,
                "paid_at": co.paid_at,
                "created_at": co.created_at,
            }
            for co in checkouts
        ],
    }


@router.post("/workspaces/{workspace_id}/credits/adjust")
async def adjust_workspace_credits(
    workspace_id: str,
    payload: CreditAdjustmentRequest,
    response: Response,
    idempotency_key: str | None = Header(
        default=None,
        alias="Idempotency-Key",
    ),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission(
            "billing.credits.adjust",
            scope_type="workspace",
            scope_id_param="workspace_id",
        )
    ),
):
    response.headers["Cache-Control"] = "no-store"

    if payload.delta == 0:
        raise HTTPException(
            status_code=422,
            detail="Credit adjustment delta cannot be zero.",
        )

    reason_text = payload.reason.strip()
    if len(reason_text) < 5:
        raise HTTPException(status_code=422, detail="A meaningful reason is required.")

    clean_idempotency_key = _normalize_idempotency_key(idempotency_key)

    repo = BillingRepository(db)
    workspace = await repo.lock_workspace(workspace_id)
    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    def matching_entry(existing: CreditLedgerEntry) -> bool:
        return (
            existing.amount == payload.delta
            and existing.description == reason_text
            and existing.reference == f"adm:{context.staff.id}"
        )

    if clean_idempotency_key:
        existing = (
            await db.execute(
                select(CreditLedgerEntry)
                .where(
                    CreditLedgerEntry.workspace_id == workspace_id,
                    CreditLedgerEntry.idempotency_key == clean_idempotency_key,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()

        if existing is not None:
            if not matching_entry(existing):
                raise HTTPException(
                    status_code=409,
                    detail=(
                        "Idempotency-Key was already used with a different "
                        "credit adjustment."
                    ),
                )
            response.headers["Idempotent-Replayed"] = "true"
            return _credit_adjustment_response(existing)

    current_balance = await repo.get_credit_balance(workspace_id)
    new_balance = current_balance + payload.delta
    if new_balance < 0:
        raise HTTPException(
            status_code=409,
            detail="Credit balance cannot drop below zero.",
        )

    entry = CreditLedgerEntry(
        workspace_id=workspace_id,
        amount=payload.delta,
        balance_after=new_balance,
        reason="admin_adjustment",
        description=reason_text,
        reference=f"adm:{context.staff.id}",
        idempotency_key=clean_idempotency_key,
    )
    db.add(entry)
    await db.flush()

    await record_admin_auth_event(
        db,
        action="admin.billing.credits_adjusted",
        target_type="workspace",
        target_id=workspace_id,
        actor_id=context.staff.id,
        reason=reason_text,
        metadata={
            "delta": payload.delta,
            "balance_after": new_balance,
            "entry_id": entry.id,
            "idempotency_key": clean_idempotency_key,
        },
        correlation_id=context.correlation_id,
    )

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()

        if clean_idempotency_key:
            existing = (
                await db.execute(
                    select(CreditLedgerEntry).where(
                        CreditLedgerEntry.workspace_id == workspace_id,
                        CreditLedgerEntry.idempotency_key
                        == clean_idempotency_key,
                    )
                )
            ).scalar_one_or_none()

            if existing is not None and matching_entry(existing):
                response.headers["Idempotent-Replayed"] = "true"
                return _credit_adjustment_response(existing)

        raise

    return _credit_adjustment_response(entry)


class SecurityIncidentCreateRequest(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    summary: str = Field(min_length=5, max_length=2000)
    severity: str = Field(default="medium", pattern="^(low|medium|high|critical)$")
    target_type: str = Field(
        default="system",
        pattern="^(customer_user|admin_user|workspace|system)$",
    )
    target_id: str = Field(min_length=1, max_length=160)
    assigned_to_admin_id: str | None = Field(default=None, max_length=40)


class SecurityIncidentTriageRequest(BaseModel):
    status: str = Field(pattern="^(open|investigating|escalated|resolved)$")
    assigned_to_admin_id: str | None = Field(default=None, max_length=40)
    resolution_notes: str | None = Field(default=None, max_length=2000)


class SecurityInterventionRequest(BaseModel):
    target_type: str = Field(pattern="^(customer_user|admin_user)$")
    target_id: str = Field(min_length=1, max_length=160)
    reason: str = Field(min_length=5, max_length=500)


def _classify_security_risk(event_type: str, outcome: str) -> str:
    lowered = event_type.lower()
    if outcome in {"failure", "denied"} or any(
        token in lowered for token in ("lock", "revoke", "suspend", "invalid", "fail")
    ):
        return "high"
    if any(token in lowered for token in ("recovery", "email_change", "challenge", "mfa")):
        return "medium"
    return "low"


@router.get("/security/overview")
async def get_security_control_plane_overview(
    response: Response,
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("security.incidents.assign")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(UTC)

    incidents = (
        await db.execute(
            select(SecurityIncident)
            .order_by(SecurityIncident.updated_at.desc(), SecurityIncident.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    active_staff = (
        await db.execute(
            select(AdminUser)
            .where(AdminUser.status == AdminUserStatus.ACTIVE)
            .order_by(AdminUser.full_name.asc())
        )
    ).scalars().all()
    staff_emails = {member.id: member.email for member in active_staff}

    customer_events = (
        await db.execute(
            select(SecurityAuditEvent)
            .order_by(SecurityAuditEvent.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    staff_alerts = (
        await db.execute(
            select(PlatformAuditEvent)
            .where(
                or_(
                    PlatformAuditEvent.outcome.in_(("failure", "denied")),
                    PlatformAuditEvent.action.in_(
                        (
                            "admin.auth.login_failed",
                            "admin.auth.password_change_failed",
                            "admin.auth.mfa_reenrollment_failed",
                            "admin.security.account_suspended",
                            "admin.security.sessions_revoked",
                        )
                    ),
                )
            )
            .order_by(PlatformAuditEvent.occurred_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    abuse_reports = (
        await db.execute(
            select(AbuseReport)
            .order_by(AbuseReport.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    locked_staff_rows = (
        await db.execute(
            select(AdminCredential, AdminUser)
            .join(AdminUser, AdminUser.id == AdminCredential.admin_user_id)
            .where(
                AdminCredential.locked_until.is_not(None),
                AdminCredential.locked_until > now,
            )
        )
    ).all()

    return {
        "incidents": [
            {
                "id": inc.id,
                "title": inc.title,
                "summary": inc.summary,
                "severity": inc.severity,
                "status": inc.status,
                "target_type": inc.target_type,
                "target_id": inc.target_id,
                "assigned_to_admin_id": inc.assigned_to_admin_id,
                "assigned_to_email": staff_emails.get(inc.assigned_to_admin_id)
                if inc.assigned_to_admin_id
                else None,
                "resolution_notes": inc.resolution_notes,
                "escalated_at": inc.escalated_at,
                "resolved_at": inc.resolved_at,
                "created_at": inc.created_at,
                "updated_at": inc.updated_at,
            }
            for inc in incidents
        ],
        "security_events": [
            {
                "id": evt.id,
                "user_id": evt.user_id,
                "workspace_id": evt.workspace_id,
                "event_type": evt.event_type,
                "outcome": evt.outcome,
                "risk_level": _classify_security_risk(evt.event_type, evt.outcome),
                "ip_address": evt.ip_address,
                "correlation_id": evt.correlation_id,
                "created_at": evt.created_at,
            }
            for evt in customer_events
        ],
        "staff_alerts": [
            {
                "id": evt.id,
                "action": evt.action,
                "outcome": evt.outcome,
                "target_type": evt.target_type,
                "target_id": evt.target_id,
                "reason": evt.reason,
                "occurred_at": evt.occurred_at,
            }
            for evt in staff_alerts
        ],
        "abuse_reports": [
            {
                "id": rep.id,
                "workspace_id": rep.workspace_id,
                "invoice_id": rep.invoice_id,
                "reporter_email": rep.reporter_email,
                "reason": rep.reason,
                "status": rep.status,
                "workspace_restricted": rep.workspace_restricted,
                "created_at": rep.created_at,
            }
            for rep in abuse_reports
        ],
        "locked_staff": [
            {
                "admin_user_id": user.id,
                "email": user.email,
                "full_name": user.full_name,
                "locked_until": cred.locked_until,
            }
            for cred, user in locked_staff_rows
        ],
        "assignees": [
            {
                "id": member.id,
                "email": member.email,
                "full_name": member.full_name,
            }
            for member in active_staff
        ],
    }


@router.post("/security/incidents", status_code=201)
async def create_security_incident(
    payload: SecurityIncidentCreateRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("security.incidents.assign")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    if payload.assigned_to_admin_id:
        assignee = (
            await db.execute(
                select(AdminUser).where(
                    AdminUser.id == payload.assigned_to_admin_id,
                    AdminUser.status == AdminUserStatus.ACTIVE,
                )
            )
        ).scalar_one_or_none()
        if assignee is None:
            raise HTTPException(
                status_code=404,
                detail="Assigned staff member not found or inactive.",
            )

    incident = SecurityIncident(
        title=payload.title.strip(),
        summary=payload.summary.strip(),
        severity=payload.severity,
        status="investigating" if payload.assigned_to_admin_id else "open",
        target_type=payload.target_type,
        target_id=payload.target_id.strip(),
        assigned_to_admin_id=payload.assigned_to_admin_id,
        created_by_admin_id=context.staff.id,
    )
    db.add(incident)
    await db.flush()

    await record_admin_auth_event(
        db,
        action="admin.security.incident_created",
        target_type="security_incident",
        target_id=incident.id,
        actor_id=context.staff.id,
        metadata={
            "severity": incident.severity,
            "target_type": incident.target_type,
            "target_id": incident.target_id,
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()
    await db.refresh(incident)
    return {
        "id": incident.id,
        "title": incident.title,
        "status": incident.status,
        "severity": incident.severity,
        "assigned_to_admin_id": incident.assigned_to_admin_id,
    }


@router.post("/security/incidents/{incident_id}/triage")
async def triage_security_incident(
    incident_id: str,
    payload: SecurityIncidentTriageRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("security.incidents.assign")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    incident = (
        await db.execute(
            select(SecurityIncident)
            .where(SecurityIncident.id == incident_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if incident is None:
        raise HTTPException(status_code=404, detail="Security incident not found.")

    if payload.assigned_to_admin_id:
        assignee = (
            await db.execute(
                select(AdminUser).where(
                    AdminUser.id == payload.assigned_to_admin_id,
                    AdminUser.status == AdminUserStatus.ACTIVE,
                )
            )
        ).scalar_one_or_none()
        if assignee is None:
            raise HTTPException(
                status_code=404,
                detail="Assigned staff member not found or inactive.",
            )
        incident.assigned_to_admin_id = payload.assigned_to_admin_id

    now = datetime.now(UTC)
    incident.status = payload.status
    if payload.resolution_notes is not None and payload.resolution_notes.strip():
        incident.resolution_notes = payload.resolution_notes.strip()
    if payload.status == "escalated" and incident.escalated_at is None:
        incident.escalated_at = now
    if payload.status == "resolved":
        incident.resolved_at = now

    await record_admin_auth_event(
        db,
        action="admin.security.incident_triaged",
        target_type="security_incident",
        target_id=incident.id,
        actor_id=context.staff.id,
        reason=incident.resolution_notes,
        metadata={
            "status": incident.status,
            "assigned_to_admin_id": incident.assigned_to_admin_id,
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()
    return {
        "id": incident.id,
        "status": incident.status,
        "assigned_to_admin_id": incident.assigned_to_admin_id,
    }


@router.post("/security/sessions/revoke")
async def security_revoke_sessions(
    payload: SecurityInterventionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("security.sessions.revoke")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="A meaningful reason is required.")

    now = datetime.now(UTC)
    target_id = payload.target_id.strip()

    if payload.target_type == "customer_user":
        user = (
            await db.execute(select(User).where(User.id == target_id))
        ).scalar_one_or_none()
        if user is None:
            raise HTTPException(status_code=404, detail="Customer not found.")
        res = await db.execute(
            update(UserSession)
            .where(UserSession.user_id == target_id, UserSession.revoked_at.is_(None))
            .values(revoked_at=now)
        )
    else:
        staff = (
            await db.execute(select(AdminUser).where(AdminUser.id == target_id))
        ).scalar_one_or_none()
        if staff is None:
            raise HTTPException(status_code=404, detail="Staff identity not found.")
        res = await db.execute(
            update(AdminSession)
            .where(
                AdminSession.admin_user_id == target_id,
                AdminSession.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )

    count = int(res.rowcount or 0)
    await record_admin_auth_event(
        db,
        action="admin.security.sessions_revoked",
        target_type=payload.target_type,
        target_id=target_id,
        actor_id=context.staff.id,
        reason=reason,
        metadata={"revoked_count": count},
        correlation_id=context.correlation_id,
    )
    await db.commit()
    return {
        "message": f"Revoked {count} active session{'s' if count != 1 else ''}.",
    }


@router.post("/security/accounts/suspend")
async def security_suspend_account(
    payload: SecurityInterventionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("security.accounts.suspend")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="A meaningful reason is required.")

    now = datetime.now(UTC)
    target_id = payload.target_id.strip()

    if payload.target_type == "customer_user":
        user = (
            await db.execute(select(User).where(User.id == target_id).with_for_update())
        ).scalar_one_or_none()
        if user is None:
            raise HTTPException(status_code=404, detail="Customer not found.")
        if not user.is_active:
            raise HTTPException(status_code=409, detail="Customer account is already suspended.")
        user.is_active = False
        await db.execute(
            update(UserSession)
            .where(UserSession.user_id == target_id, UserSession.revoked_at.is_(None))
            .values(revoked_at=now)
        )
    else:
        if target_id == context.staff.id:
            raise HTTPException(
                status_code=409,
                detail="You cannot suspend your own staff identity.",
            )
        await _ensure_not_final_owner(db, target_id)
        try:
            await AdminUserService(db).suspend_staff_user(target_id)
        except AdminAuthError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    await record_admin_auth_event(
        db,
        action="admin.security.account_suspended",
        target_type=payload.target_type,
        target_id=target_id,
        actor_id=context.staff.id,
        reason=reason,
        correlation_id=context.correlation_id,
    )
    await db.commit()
    return {"message": f"Suspended {payload.target_type.replace('_', ' ')} {target_id}."}


class AttachmentActionRequest(BaseModel):
    reason: str = Field(min_length=5, max_length=500)


class AttachmentPolicyRequest(BaseModel):
    access_policy: str = Field(pattern="^(workspace_private|restricted_staff|public_token)$")
    retention_until: datetime | None = None
    reason: str = Field(min_length=5, max_length=500)


def _serialize_attachment(item: Attachment) -> dict:
    return {
        "id": item.id,
        "workspace_id": item.workspace_id,
        "uploaded_by_user_id": item.uploaded_by_user_id,
        "entity_type": item.entity_type,
        "entity_id": item.entity_id,
        "filename": item.filename,
        "content_type": item.content_type,
        "size_bytes": item.size_bytes,
        "sha256_hex": item.sha256_hex,
        "storage_key": item.storage_key,
        "status": item.status,
        "access_policy": item.access_policy,
        "retention_until": item.retention_until,
        "quarantined_at": item.quarantined_at,
        "quarantine_reason": item.quarantine_reason,
        "released_at": item.released_at,
        "created_at": item.created_at,
    }


@router.get("/attachments")
async def list_control_plane_attachments(
    response: Response,
    q: str | None = Query(default=None, max_length=120),
    status: str | None = Query(
        default=None,
        pattern="^(active|quarantined|archived|deleted)$",
    ),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("attachments.quarantine")
    ),
):
    response.headers["Cache-Control"] = "no-store"

    statement = select(Attachment).order_by(
        Attachment.created_at.desc(), Attachment.id.desc()
    )
    if status:
        statement = statement.where(Attachment.status == status)
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        statement = statement.where(
            or_(
                Attachment.id.ilike(pattern),
                Attachment.workspace_id.ilike(pattern),
                Attachment.entity_id.ilike(pattern),
                Attachment.filename.ilike(pattern),
            )
        )

    rows = (await db.execute(statement.offset(offset).limit(limit))).scalars().all()
    return {
        "attachments": [_serialize_attachment(item) for item in rows],
        "policy": {
            "allowed_content_types": sorted(ALLOWED_ATTACHMENT_CONTENT_TYPES),
            "max_size_bytes": MAX_ATTACHMENT_SIZE_BYTES,
        },
    }


@router.post("/attachments/{attachment_id}/quarantine")
async def quarantine_control_plane_attachment(
    attachment_id: str,
    payload: AttachmentActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("attachments.quarantine")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        attachment = await quarantine_attachment(
            db,
            attachment_id=attachment_id,
            admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except AttachmentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return _serialize_attachment(attachment)


@router.post("/attachments/{attachment_id}/release")
async def release_control_plane_attachment(
    attachment_id: str,
    payload: AttachmentActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("attachments.quarantine")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        attachment = await release_attachment(
            db,
            attachment_id=attachment_id,
            admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except AttachmentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return _serialize_attachment(attachment)


@router.post("/attachments/{attachment_id}/policy")
async def update_control_plane_attachment_policy(
    attachment_id: str,
    payload: AttachmentPolicyRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(
        require_permission("attachments.quarantine")
    ),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        attachment = await update_attachment_policy(
            db,
            attachment_id=attachment_id,
            access_policy=payload.access_policy,
            retention_until=payload.retention_until,
            admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except AttachmentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return _serialize_attachment(attachment)

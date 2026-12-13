from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.admin_auth.auth_models import AdminCredential, AdminSession
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.service import AdminAuthError, AdminUserService
from app.domains.admin_auth.step_up import require_step_up
from app.domains.audit.models import PlatformAuditEvent
from app.domains.auth.models import User, UserSession
from app.domains.compliance.models import AbuseReport
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    security_accounts_suspend,
    security_incidents_assign,
    security_incidents_read,
    security_sessions_revoke,
)
from app.domains.control_plane.security_models import SecurityIncident
from app.domains.control_plane.services.staff_protection import (
    ensure_not_final_platform_owner,
)
from app.domains.security.models import SecurityAuditEvent

router = APIRouter()


class SecurityIncidentCreateRequest(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    summary: str = Field(min_length=5, max_length=2000)
    severity: str = Field(
        default="medium",
        pattern="^(low|medium|high|critical)$",
    )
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

    if any(
        token in lowered for token in ("recovery", "email_change", "challenge", "mfa")
    ):
        return "medium"

    return "low"


@router.get("/security/overview")
async def get_security_control_plane_overview(
    response: Response,
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(security_incidents_read),
):
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(UTC)

    incidents = (
        (
            await db.execute(
                select(SecurityIncident)
                .order_by(
                    SecurityIncident.updated_at.desc(),
                    SecurityIncident.created_at.desc(),
                )
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    active_staff = (
        (
            await db.execute(
                select(AdminUser)
                .where(AdminUser.status == AdminUserStatus.ACTIVE)
                .order_by(AdminUser.full_name.asc())
            )
        )
        .scalars()
        .all()
    )

    staff_emails = {member.id: member.email for member in active_staff}

    customer_events = (
        (
            await db.execute(
                select(SecurityAuditEvent)
                .order_by(SecurityAuditEvent.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    staff_alerts = (
        (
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
        )
        .scalars()
        .all()
    )

    abuse_reports = (
        (
            await db.execute(
                select(AbuseReport).order_by(AbuseReport.created_at.desc()).limit(limit)
            )
        )
        .scalars()
        .all()
    )

    locked_staff_rows = (
        await db.execute(
            select(AdminCredential, AdminUser)
            .join(
                AdminUser,
                AdminUser.id == AdminCredential.admin_user_id,
            )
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
                "assigned_to_email": (
                    staff_emails.get(inc.assigned_to_admin_id)
                    if inc.assigned_to_admin_id
                    else None
                ),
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
                "risk_level": _classify_security_risk(
                    evt.event_type,
                    evt.outcome,
                ),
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
    context: ControlRequestContext = Depends(security_incidents_assign),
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
        status=("investigating" if payload.assigned_to_admin_id else "open"),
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
    context: ControlRequestContext = Depends(security_incidents_assign),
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
        raise HTTPException(
            status_code=404,
            detail="Security incident not found.",
        )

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
    context: ControlRequestContext = Depends(security_sessions_revoke),
    step_up: None = Depends(require_step_up("security.sessions.revoke")),
):
    response.headers["Cache-Control"] = "no-store"

    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(
            status_code=422,
            detail="A meaningful reason is required.",
        )

    now = datetime.now(UTC)
    target_id = payload.target_id.strip()

    if payload.target_type == "customer_user":
        user = (
            await db.execute(select(User).where(User.id == target_id))
        ).scalar_one_or_none()

        if user is None:
            raise HTTPException(
                status_code=404,
                detail="Customer not found.",
            )

        result = await db.execute(
            update(UserSession)
            .where(
                UserSession.user_id == target_id,
                UserSession.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )
    else:
        staff = (
            await db.execute(select(AdminUser).where(AdminUser.id == target_id))
        ).scalar_one_or_none()

        if staff is None:
            raise HTTPException(
                status_code=404,
                detail="Staff identity not found.",
            )

        result = await db.execute(
            update(AdminSession)
            .where(
                AdminSession.admin_user_id == target_id,
                AdminSession.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )

    count = int(result.rowcount or 0)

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
        "message": (f"Revoked {count} active session" f"{'s' if count != 1 else ''}."),
    }


@router.post("/security/accounts/suspend")
async def security_suspend_account(
    payload: SecurityInterventionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(security_accounts_suspend),
    step_up: None = Depends(require_step_up("security.accounts.suspend")),
):
    response.headers["Cache-Control"] = "no-store"

    reason = payload.reason.strip()
    if len(reason) < 5:
        raise HTTPException(
            status_code=422,
            detail="A meaningful reason is required.",
        )

    now = datetime.now(UTC)
    target_id = payload.target_id.strip()

    if payload.target_type == "customer_user":
        user = (
            await db.execute(select(User).where(User.id == target_id).with_for_update())
        ).scalar_one_or_none()

        if user is None:
            raise HTTPException(
                status_code=404,
                detail="Customer not found.",
            )

        if not user.is_active:
            raise HTTPException(
                status_code=409,
                detail="Customer account is already suspended.",
            )

        user.is_active = False

        await db.execute(
            update(UserSession)
            .where(
                UserSession.user_id == target_id,
                UserSession.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )
    else:
        if target_id == context.staff.id:
            raise HTTPException(
                status_code=409,
                detail="You cannot suspend your own staff identity.",
            )

        await ensure_not_final_platform_owner(db, target_id)

        try:
            await AdminUserService(db).suspend_staff_user(
                target_id,
                commit=False,
            )
        except AdminAuthError as exc:
            raise HTTPException(
                status_code=exc.status_code,
                detail=exc.message,
            ) from exc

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

    return {
        "message": (f"Suspended {payload.target_type.replace('_', ' ')} {target_id}.")
    }

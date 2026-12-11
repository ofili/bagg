
import csv
import io
import json
from datetime import UTC, date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.audit.models import PlatformAuditEvent
from app.domains.audit.service import record_platform_audit_event
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    audit_platform_read,
)

router = APIRouter()

EXPORT_LIMIT = 10_000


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

    # date.max has no representable following date. In that case, the
    # lower-bound and other filters are sufficient; do not overflow.
    if to_date and to_date < date.max:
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
    context: ControlRequestContext = Depends(audit_platform_read),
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
    """Neutralize spreadsheet formula prefixes in exported text cells."""
    if value.startswith(("=", "+", "-", "@", "\t", "\r")):
        return f"'{value}"
    return value


@router.get("/audit/export")
async def export_platform_audit_events(
    response: Response,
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
    context: ControlRequestContext = Depends(audit_platform_read),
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

    fetched_events = (
        await db.execute(
            select(PlatformAuditEvent)
            .where(*conditions)
            .order_by(
                PlatformAuditEvent.occurred_at.desc(),
                PlatformAuditEvent.id.desc(),
            )
            .limit(EXPORT_LIMIT + 1)
        )
    ).scalars().all()

    truncated = len(fetched_events) > EXPORT_LIMIT
    events = fetched_events[:EXPORT_LIMIT]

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
            "truncated": truncated,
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

    filename = (
        f"platform-audit-{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}.csv"
    )

    return Response(
        content=buffer.getvalue(),
        media_type="text/csv",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Export-Truncated": str(truncated).lower(),
        },
    )

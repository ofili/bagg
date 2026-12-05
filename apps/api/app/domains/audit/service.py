from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.audit.models import AuditEvent, PlatformAuditEvent
from app.domains.audit.repository import AuditRepository

ALLOWED_ACTOR_TYPES = {
    "user",
    "admin",
    "client",
    "system",
    "webhook",
    "service",
}

ALLOWED_OUTCOMES = {
    "success",
    "failure",
    "denied",
    "partial",
}

PLATFORM_ACTOR_TYPES = {
    "admin",
    "system",
    "service",
}

SENSITIVE_KEY_PATTERN = re.compile(
    r"password|passwd|secret|token|authorization|cookie|"
    r"credential|api[_-]?key|private[_-]?key|otp|mfa[_-]?code|"
    r"recovery[_-]?code|session",
    re.IGNORECASE,
)


def _validate_text(
    value: str,
    *,
    field: str,
    max_length: int,
) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} is required")

    normalized = value.strip()

    if len(normalized) > max_length:
        raise ValueError(
            f"{field} cannot exceed {max_length} characters",
        )

    return normalized


def _validate_json_object(
    value: dict[str, Any] | None,
    *,
    field: str,
) -> dict[str, Any] | None:
    if value is None:
        return None

    if not isinstance(value, dict):
        raise TypeError(f"{field} must be a dictionary")

    try:
        json.dumps(value, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise ValueError(
            f"{field} must contain JSON-serializable values",
        ) from exc

    return json.loads(json.dumps(value, allow_nan=False))


def _validate_platform_json(
    value: dict[str, Any] | None,
    *,
    field: str,
) -> dict[str, Any] | None:
    """Validate JSON and reject sensitive keys at every nesting level."""

    normalized = _validate_json_object(value, field=field)

    if normalized is None:
        return None

    def inspect(item: Any, path: str = "") -> None:
        if isinstance(item, dict):
            for key, child in item.items():
                key_text = str(key)
                current_path = f"{path}.{key_text}" if path else key_text

                if SENSITIVE_KEY_PATTERN.search(key_text):
                    raise ValueError(
                        f"{field} contains a prohibited sensitive key "
                        f"at {current_path}",
                    )

                inspect(child, current_path)

        elif isinstance(item, list):
            for index, child in enumerate(item):
                inspect(child, f"{path}[{index}]")

    inspect(normalized)
    return normalized


async def record_audit_event(
    db: AsyncSession,
    *,
    workspace_id: str,
    actor_type: str,
    action: str,
    entity_type: str,
    entity_id: str,
    outcome: str = "success",
    actor_id: str | None = None,
    before_state: dict[str, Any] | None = None,
    after_state: dict[str, Any] | None = None,
    metadata: dict[str, Any] | None = None,
    correlation_id: str | None = None,
    occurred_at: datetime | None = None,
) -> AuditEvent:
    """Record a workspace event in the caller's transaction."""

    workspace_id = _validate_text(
        workspace_id,
        field="workspace_id",
        max_length=64,
    )
    actor_type = _validate_text(
        actor_type,
        field="actor_type",
        max_length=24,
    ).lower()

    if actor_type not in ALLOWED_ACTOR_TYPES:
        raise ValueError("Unsupported actor_type")

    if actor_id is not None:
        actor_id = _validate_text(
            actor_id,
            field="actor_id",
            max_length=160,
        )

    action = _validate_text(
        action,
        field="action",
        max_length=120,
    )
    entity_type = _validate_text(
        entity_type,
        field="entity_type",
        max_length=80,
    )
    entity_id = _validate_text(
        entity_id,
        field="entity_id",
        max_length=160,
    )
    outcome = _validate_text(
        outcome,
        field="outcome",
        max_length=30,
    ).lower()

    if outcome not in ALLOWED_OUTCOMES:
        raise ValueError("Unsupported audit outcome")

    if correlation_id is not None:
        correlation_id = _validate_text(
            correlation_id,
            field="correlation_id",
            max_length=120,
        )

    timestamp = occurred_at or datetime.now(UTC)

    if timestamp.tzinfo is None or timestamp.utcoffset() is None:
        raise ValueError("occurred_at must be timezone-aware")

    event = AuditEvent(
        workspace_id=workspace_id,
        actor_type=actor_type,
        actor_id=actor_id,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        outcome=outcome,
        before_state=_validate_json_object(
            before_state,
            field="before_state",
        ),
        after_state=_validate_json_object(
            after_state,
            field="after_state",
        ),
        metadata_json=_validate_json_object(
            metadata if metadata is not None else {},
            field="metadata",
        ),
        correlation_id=correlation_id,
        occurred_at=timestamp,
    )

    db.add(event)
    await db.flush()
    return event


async def record_platform_audit_event(
    db: AsyncSession,
    *,
    actor_type: str,
    action: str,
    target_type: str,
    target_id: str,
    outcome: str = "success",
    actor_id: str | None = None,
    reason: str | None = None,
    before_state: dict[str, Any] | None = None,
    after_state: dict[str, Any] | None = None,
    metadata: dict[str, Any] | None = None,
    correlation_id: str | None = None,
    causation_event_id: str | None = None,
    occurred_at: datetime | None = None,
) -> PlatformAuditEvent:
    """Record a platform event in the caller's transaction.

    This function deliberately does not commit. The caller must decide
    whether the audit event shares the business transaction or requires
    a separate transaction because the business operation is rolling back.
    """

    actor_type = _validate_text(
        actor_type,
        field="actor_type",
        max_length=24,
    ).lower()

    if actor_type not in PLATFORM_ACTOR_TYPES:
        raise ValueError("Unsupported platform actor_type")

    if actor_id is not None:
        actor_id = _validate_text(
            actor_id,
            field="actor_id",
            max_length=160,
        )

    action = _validate_text(
        action,
        field="action",
        max_length=120,
    )
    target_type = _validate_text(
        target_type,
        field="target_type",
        max_length=80,
    )
    target_id = _validate_text(
        target_id,
        field="target_id",
        max_length=160,
    )
    outcome = _validate_text(
        outcome,
        field="outcome",
        max_length=30,
    ).lower()

    if outcome not in ALLOWED_OUTCOMES:
        raise ValueError("Unsupported audit outcome")

    if reason is not None:
        reason = _validate_text(
            reason,
            field="reason",
            max_length=500,
        )

    if correlation_id is not None:
        correlation_id = _validate_text(
            correlation_id,
            field="correlation_id",
            max_length=120,
        )

    if causation_event_id is not None:
        causation_event_id = _validate_text(
            causation_event_id,
            field="causation_event_id",
            max_length=40,
        )

    timestamp = occurred_at or datetime.now(UTC)

    if timestamp.tzinfo is None or timestamp.utcoffset() is None:
        raise ValueError("occurred_at must be timezone-aware")

    event = PlatformAuditEvent(
        actor_type=actor_type,
        actor_id=actor_id,
        action=action,
        target_type=target_type,
        target_id=target_id,
        outcome=outcome,
        reason=reason,
        before_state=_validate_platform_json(
            before_state,
            field="before_state",
        ),
        after_state=_validate_platform_json(
            after_state,
            field="after_state",
        ),
        metadata_json=_validate_platform_json(
            metadata if metadata is not None else {},
            field="metadata",
        ),
        correlation_id=correlation_id,
        causation_event_id=causation_event_id,
        occurred_at=timestamp,
    )

    db.add(event)
    await db.flush()
    return event


async def list_audit_events(
    db: AsyncSession,
    *,
    workspace_id: str,
    entity_type: str | None = None,
    entity_id: str | None = None,
    action: str | None = None,
    occurred_after: datetime | None = None,
    occurred_before: datetime | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[AuditEvent]:
    return await AuditRepository(db).list_events(
        workspace_id=workspace_id,
        entity_type=entity_type,
        entity_id=entity_id,
        action=action,
        occurred_after=occurred_after,
        occurred_before=occurred_before,
        limit=limit,
        offset=offset,
    )


async def list_platform_audit_events(
    db: AsyncSession,
    *,
    actor_type: str | None = None,
    actor_id: str | None = None,
    action: str | None = None,
    outcome: str | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    correlation_id: str | None = None,
    causation_event_id: str | None = None,
    occurred_after: datetime | None = None,
    occurred_before: datetime | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[PlatformAuditEvent]:
    return await AuditRepository(db).list_platform_events(
        actor_type=actor_type,
        actor_id=actor_id,
        action=action,
        outcome=outcome,
        target_type=target_type,
        target_id=target_id,
        correlation_id=correlation_id,
        causation_event_id=causation_event_id,
        occurred_after=occurred_after,
        occurred_before=occurred_before,
        limit=limit,
        offset=offset,
    )

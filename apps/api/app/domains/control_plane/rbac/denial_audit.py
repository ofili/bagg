from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.audit.service import record_platform_audit_event


async def persist_rbac_denial(
    db: AsyncSession,
    *,
    actor_id: str,
    action: str,
    target_type: str,
    target_id: str,
    reason_code: str,
    metadata: dict[str, Any],
    correlation_id: str | None = None,
) -> None:
    """Persist an authorization denial independently of the rejected operation.

    The rollback restores all state in the request transaction, including
    step-up proof consumption. The denial event is then committed separately.

    If the audit write fails, the exception propagates. Returning the original
    403 without retaining the required security event would conceal an
    operational audit failure.
    """
    await db.rollback()

    try:
        await record_platform_audit_event(
            db,
            actor_type="admin",
            actor_id=actor_id,
            action=action,
            target_type=target_type,
            target_id=target_id,
            outcome="denied",
            reason=reason_code,
            metadata=metadata,
            correlation_id=correlation_id,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise
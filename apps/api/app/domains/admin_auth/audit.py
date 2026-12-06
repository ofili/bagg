from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.audit.service import record_platform_audit_event

# Audit metadata deliberately uses neutral key names. The platform audit
# service rejects any key that looks like a credential, token, or session.


async def record_admin_auth_event(
    db: AsyncSession,
    *,
    action: str,
    target_id: str,
    outcome: str = "success",
    actor_id: str | None = None,
    actor_type: str = "admin",
    target_type: str = "admin_user",
    reason: str | None = None,
    metadata: dict[str, Any] | None = None,
    correlation_id: str | None = None,
) -> None:
    """Record a staff-authentication event in the caller's transaction.

    The caller owns the commit so the audit entry can share the business
    transaction when the operation succeeds.
    """

    await record_platform_audit_event(
        db,
        actor_type=actor_type,
        actor_id=actor_id,
        action=action,
        target_type=target_type,
        target_id=target_id,
        outcome=outcome,
        reason=reason,
        metadata=metadata,
        correlation_id=correlation_id,
    )

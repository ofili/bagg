from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.dialects.postgresql import insert

from app.core.database import AsyncSessionLocal
from app.jobs.heartbeat_models import BackgroundWorkerHeartbeat

logger = logging.getLogger("bagg.background-heartbeat")


def utcnow() -> datetime:
    return datetime.now(UTC)


async def record_heartbeat(
    *,
    worker_name: str,
    worker_id: str,
    status: str = "healthy",
    metadata: dict[str, Any] | None = None,
    successful: bool = False,
    error_code: str | None = None,
) -> None:
    """Insert or update one process heartbeat without changing its identity."""

    if status not in {"starting", "healthy", "stopping", "failed"}:
        raise ValueError(f"Unsupported heartbeat status: {status}")

    now = utcnow()

    values = {
        "worker_name": worker_name,
        "worker_id": worker_id,
        "status": status,
        "last_heartbeat_at": now,
        "metadata": metadata or {},
    }

    if status == "stopping":
        values["stopped_at"] = now
    elif status == "healthy":
        values["stopped_at"] = None

    if successful:
        values["last_success_at"] = now

    if error_code:
        values["last_error_at"] = now
        values["last_error_code"] = error_code[:100]

    statement = insert(BackgroundWorkerHeartbeat).values(**values)

    update_values = {
        "status": statement.excluded.status,
        "last_heartbeat_at": statement.excluded.last_heartbeat_at,
        "metadata": statement.excluded.metadata,
    }

    if status == "stopping":
        update_values["stopped_at"] = statement.excluded.stopped_at
    elif status == "healthy":
        update_values["stopped_at"] = None

    if successful:
        update_values["last_success_at"] = statement.excluded.last_success_at

    if error_code:
        update_values["last_error_at"] = statement.excluded.last_error_at
        update_values["last_error_code"] = statement.excluded.last_error_code

    statement = statement.on_conflict_do_update(
        constraint="uq_background_worker_heartbeat_identity",
        set_=update_values,
    )

    async with AsyncSessionLocal() as db, db.begin():
        await db.execute(statement)


async def safe_record_heartbeat(**kwargs: Any) -> bool:
    """Heartbeat failure must not terminate business processing."""

    try:
        await record_heartbeat(**kwargs)
        return True
    except Exception:
        logger.exception(
            "Unable to persist background worker heartbeat",
            extra={
                "worker_name": kwargs.get("worker_name"),
                "worker_id": kwargs.get("worker_id"),
            },
        )
        return False

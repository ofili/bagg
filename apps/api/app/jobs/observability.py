from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.documents.models import DocumentGenerationJob
from app.integrations.email_models import EmailOutbox
from app.jobs.heartbeat_models import BackgroundWorkerHeartbeat

HEARTBEAT_STALE_SECONDS = 60


def utcnow() -> datetime:
    return datetime.now(UTC)


def heartbeat_is_healthy(
    heartbeat: BackgroundWorkerHeartbeat,
    *,
    now: datetime,
) -> bool:
    if heartbeat.status != "healthy":
        return False

    last_seen = heartbeat.last_heartbeat_at

    # PostgreSQL returns timezone-aware timestamps. Normalize defensively
    # for test databases that may return naive timestamps.
    if last_seen.tzinfo is None:
        last_seen = last_seen.replace(tzinfo=UTC)

    age = (now - last_seen).total_seconds()

    return 0 <= age <= HEARTBEAT_STALE_SECONDS


def serialize_heartbeat(
    heartbeat: BackgroundWorkerHeartbeat,
    *,
    now: datetime,
) -> dict:
    last_seen = heartbeat.last_heartbeat_at

    if last_seen.tzinfo is None:
        last_seen = last_seen.replace(tzinfo=UTC)

    age = max(0, int((now - last_seen).total_seconds()))

    return {
        "worker_name": heartbeat.worker_name,
        "worker_id": heartbeat.worker_id,
        "status": heartbeat.status,
        "healthy": heartbeat_is_healthy(heartbeat, now=now),
        "started_at": heartbeat.started_at.isoformat(),
        "last_heartbeat_at": last_seen.isoformat(),
        "heartbeat_age_seconds": age,
        "last_success_at": (
            heartbeat.last_success_at.isoformat() if heartbeat.last_success_at else None
        ),
        "last_error_at": (
            heartbeat.last_error_at.isoformat() if heartbeat.last_error_at else None
        ),
        "last_error_code": heartbeat.last_error_code,
        "metadata": heartbeat.metadata_json or {},
    }


async def get_queue_diagnostics(
    db: AsyncSession,
    *,
    model,
    queue_name: str,
) -> dict:
    now = utcnow()

    result = await db.execute(
        select(
            model.status,
            func.count(model.id),
        ).group_by(model.status)
    )

    counts = {status: count for status, count in result.all()}

    oldest_result = await db.execute(
        select(func.min(model.created_at)).where(
            model.status == "pending",
        )
    )

    oldest_pending_at = oldest_result.scalar_one_or_none()

    oldest_pending_age_seconds = None

    if oldest_pending_at is not None:
        if oldest_pending_at.tzinfo is None:
            oldest_pending_at = oldest_pending_at.replace(tzinfo=UTC)

        oldest_pending_age_seconds = max(
            0,
            int((now - oldest_pending_at).total_seconds()),
        )

    return {
        "queue": queue_name,
        "pending": counts.get("pending", 0),
        "processing": counts.get("processing", 0),
        "failed": counts.get("failed", 0),
        "sent_or_succeeded": (counts.get("sent", 0) + counts.get("succeeded", 0)),
        "oldest_pending_age_seconds": oldest_pending_age_seconds,
    }


async def get_background_operations(
    db: AsyncSession,
) -> dict:
    now = utcnow()

    heartbeat_result = await db.execute(
        select(BackgroundWorkerHeartbeat).order_by(
            BackgroundWorkerHeartbeat.worker_name,
            BackgroundWorkerHeartbeat.last_heartbeat_at.desc(),
        )
    )

    heartbeats = [
        serialize_heartbeat(heartbeat, now=now)
        for heartbeat in heartbeat_result.scalars().all()
    ]

    email_queue = await get_queue_diagnostics(
        db,
        model=EmailOutbox,
        queue_name="email",
    )

    document_queue = await get_queue_diagnostics(
        db,
        model=DocumentGenerationJob,
        queue_name="document",
    )

    workers_by_name: dict[str, list[dict]] = {}

    for heartbeat in heartbeats:
        workers_by_name.setdefault(
            heartbeat["worker_name"],
            [],
        ).append(heartbeat)

    required_workers = ("scheduler", "email", "document")

    worker_health = {
        name: any(worker["healthy"] for worker in workers_by_name.get(name, []))
        for name in required_workers
    }

    return {
        "status": ("healthy" if all(worker_health.values()) else "degraded"),
        "generated_at": now.isoformat(),
        "workers": {
            "required": list(required_workers),
            "health": worker_health,
            "instances": heartbeats,
        },
        "queues": {
            "email": email_queue,
            "document": document_queue,
        },
    }

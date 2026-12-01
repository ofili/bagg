from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from app.jobs.observability import (
    HEARTBEAT_STALE_SECONDS,
    heartbeat_is_healthy,
    serialize_heartbeat,
)


def make_heartbeat(
    *,
    status="healthy",
    last_heartbeat_at=None,
):
    now = datetime.now(UTC)

    return SimpleNamespace(
        worker_name="email",
        worker_id="test-worker",
        status=status,
        started_at=now - timedelta(minutes=5),
        last_heartbeat_at=last_heartbeat_at or now,
        last_success_at=now - timedelta(minutes=1),
        last_error_at=None,
        last_error_code=None,
        metadata_json={},
    )


def test_fresh_healthy_heartbeat_is_healthy():
    now = datetime.now(UTC)
    heartbeat = make_heartbeat(last_heartbeat_at=now)

    assert heartbeat_is_healthy(heartbeat, now=now)


def test_stale_heartbeat_is_unhealthy():
    now = datetime.now(UTC)
    heartbeat = make_heartbeat(
        last_heartbeat_at=now
        - timedelta(
            seconds=HEARTBEAT_STALE_SECONDS + 1,
        ),
    )

    assert not heartbeat_is_healthy(heartbeat, now=now)


def test_stopping_worker_is_unhealthy():
    now = datetime.now(UTC)
    heartbeat = make_heartbeat(status="stopping")

    assert not heartbeat_is_healthy(heartbeat, now=now)


def test_failed_worker_is_unhealthy():
    now = datetime.now(UTC)
    heartbeat = make_heartbeat(status="failed")

    assert not heartbeat_is_healthy(heartbeat, now=now)


def test_heartbeat_serialization_includes_diagnostics():
    now = datetime.now(UTC)
    heartbeat = make_heartbeat(last_heartbeat_at=now)

    result = serialize_heartbeat(heartbeat, now=now)

    assert result["worker_name"] == "email"
    assert result["worker_id"] == "test-worker"
    assert result["healthy"] is True
    assert result["heartbeat_age_seconds"] == 0
    assert result["metadata"] == {}

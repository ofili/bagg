
import uuid

import pytest
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DBAPIError

from app.core.database import AsyncSessionLocal
from app.domains.audit.models import PlatformAuditEvent
from app.domains.audit.service import record_platform_audit_event


async def create_platform_audit_event() -> str:
    async with AsyncSessionLocal() as db:
        event = await record_platform_audit_event(
            db,
            actor_type="system",
            actor_id="audit-immutability-test",
            action="test.audit.immutability",
            target_type="test_resource",
            target_id=f"test-{uuid.uuid4().hex}",
            reason="Original audit event.",
            metadata={"test": "immutability"},
        )
        await db.commit()
        return event.id


@pytest.mark.asyncio
async def test_platform_audit_events_reject_update_and_delete():
    event_id = await create_platform_audit_event()

    async with AsyncSessionLocal() as db:
        with pytest.raises(DBAPIError, match="append-only"):
            await db.execute(
                update(PlatformAuditEvent)
                .where(PlatformAuditEvent.id == event_id)
                .values(reason="Tampered audit event.")
            )

        await db.rollback()

        with pytest.raises(DBAPIError, match="append-only"):
            await db.execute(
                delete(PlatformAuditEvent).where(
                    PlatformAuditEvent.id == event_id
                )
            )

        await db.rollback()

    async with AsyncSessionLocal() as db:
        event = (
            await db.execute(
                select(PlatformAuditEvent).where(
                    PlatformAuditEvent.id == event_id
                )
            )
        ).scalar_one()

        assert event.reason == "Original audit event."
        assert event.metadata_json == {"test": "immutability"}


@pytest.mark.asyncio
async def test_platform_audit_events_reject_truncate():
    event_id = await create_platform_audit_event()

    async with AsyncSessionLocal() as db:
        with pytest.raises(DBAPIError, match="append-only"):
            await db.execute(
                text("TRUNCATE TABLE platform_audit_events")
            )

        await db.rollback()

    async with AsyncSessionLocal() as db:
        event = (
            await db.execute(
                select(PlatformAuditEvent).where(
                    PlatformAuditEvent.id == event_id
                )
            )
        ).scalar_one()

        assert event.id == event_id
        assert event.action == "test.audit.immutability"

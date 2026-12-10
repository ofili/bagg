import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.domains.audit.models import PlatformAuditEvent
from app.domains.auth.models import User
from app.main import app
from tests.helpers import authenticate_staff, create_step_up_proof


async def _denial_events(db_session):
    result = await db_session.execute(
        select(PlatformAuditEvent).where(
            PlatformAuditEvent.action == "control_plane.authorization.denied"
        )
    )
    return list(result.scalars().all())


@pytest.mark.asyncio
async def test_denied_high_risk_operation_is_audited(db_session):
    customer = User(
        email=f"audit-denial-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Audit Denial Target",
        is_active=True,
    )
    db_session.add(customer)
    await db_session.commit()

    email = f"audit-denial-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(
            client,
            email,
            role_key=None,
        )

        response = await client.post(
            f"/control/v1/customers/{customer.id}/suspend",
            json={"reason": "Security investigation."},
        )

    assert response.status_code == 403, response.text

    events = await _denial_events(db_session)

    assert len(events) == 1
    event = events[0]

    assert event.actor_type == "admin"
    assert event.actor_id == staff.id
    assert event.action == "control_plane.authorization.denied"
    assert event.target_type == "permission"
    assert event.target_id == "customers.suspend"
    assert event.outcome == "denied"
    assert event.correlation_id
    assert event.metadata_json["http_method"] == "POST"
    assert event.metadata_json["route"] == "/control/v1/customers/{user_id}/suspend"
    assert event.metadata_json["scope_type"] == "platform"


@pytest.mark.asyncio
async def test_successful_high_risk_operation_creates_no_denial_event(
    db_session,
):
    customer = User(
        email=f"audit-success-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Audit Success Target",
        is_active=True,
    )
    db_session.add(customer)
    await db_session.commit()

    email = f"audit-success-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(client, email)

        response = await client.post(
            f"/control/v1/customers/{customer.id}/suspend",
            json={"reason": "Confirmed policy violation."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "customers.suspend",
                )
            },
        )

    assert response.status_code == 200, response.text
    assert await _denial_events(db_session) == []


@pytest.mark.asyncio
async def test_denied_low_risk_read_does_not_create_denial_event(
    db_session,
):
    email = f"audit-read-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            email,
            role_key=None,
        )

        response = await client.get("/control/v1/customers")

    assert response.status_code == 403, response.text
    assert await _denial_events(db_session) == []

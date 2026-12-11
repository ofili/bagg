import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient

from app.domains.audit.repository import AuditRepository
from app.domains.auth.models import User
from app.domains.workspaces.models import Workspace
from app.main import app
from tests.helpers import authenticate_staff, create_step_up_proof


async def create_workspace(db_session):
    suffix = uuid.uuid4().hex[:12]
    user = User(email=f"control-correlation-{suffix}@example.com")
    db_session.add(user)
    await db_session.flush()

    workspace = Workspace(
        owner_id=user.id,
        name=f"Correlation Test {suffix}",
    )
    db_session.add(workspace)
    await db_session.commit()
    await db_session.refresh(workspace)

    return workspace


@pytest.mark.asyncio
async def test_entitlement_grant_and_revoke_persist_request_correlation_ids(
    db_session,
):
    workspace = await create_workspace(db_session)
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    grant_request_id = "req_control_grant_123"
    revoke_request_id = "req_control_revoke_456"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(
            client,
            email,
            db=db_session,
        )

        grant_response = await client.post(
            f"/control/v1/workspaces/{workspace.id}/entitlement-overrides",
            headers={
                "X-Request-ID": grant_request_id,
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "entitlements.grant",
                ),
            },
            json={
                "entitlement_key": "invoices.recurring.enabled",
                "override_value": True,
                "reason": "Correlation propagation test.",
                "expires_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
            },
        )

        assert grant_response.status_code == 201, grant_response.text
        override_id = grant_response.json()["id"]

        revoke_response = await client.post(
            (
                f"/control/v1/workspaces/{workspace.id}"
                f"/entitlement-overrides/{override_id}/revoke"
            ),
            headers={
                "X-Request-ID": revoke_request_id,
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "entitlements.revoke",
                ),
            },
            json={
                "reason": "Correlation propagation test completed.",
            },
        )

        assert revoke_response.status_code == 200, revoke_response.text

    events = await AuditRepository(db_session).list_events(
        workspace_id=workspace.id,
        entity_type="entitlement_override",
        entity_id=override_id,
        limit=20,
    )

    events_by_action = {event.action: event for event in events}

    grant_event = events_by_action["entitlement_override.granted"]
    revoke_event = events_by_action["entitlement_override.revoked"]

    assert grant_event.correlation_id == grant_request_id
    assert revoke_event.correlation_id == revoke_request_id

    assert grant_event.actor_type == "admin"
    assert revoke_event.actor_type == "admin"

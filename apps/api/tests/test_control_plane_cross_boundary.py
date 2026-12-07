import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.domains.admin_auth.models import AdminUserStatus
from app.main import app
from tests.helpers import authenticate_staff


def _error_message(response) -> str | None:
    body = response.json()
    if isinstance(body.get("detail"), str):
        return body["detail"]
    error = body.get("error")
    if isinstance(error, dict):
        return error.get("message")
    return None


@pytest.mark.asyncio
async def test_staff_cookie_does_not_authenticate_customer_endpoint():
    email = f"staff-boundary-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email)

        cookie_response = await client.get("/auth/me")

        staff_token = client.cookies.get("bagg_admin_session")
        assert staff_token

        bearer_response = await client.get(
            "/auth/me",
            headers={"Authorization": f"Bearer {staff_token}"},
        )

    assert cookie_response.status_code == 401
    assert bearer_response.status_code == 401


@pytest.mark.asyncio
async def test_login_does_not_disclose_staff_identity_existence():
    inactive_email = f"inactive-{uuid.uuid4().hex[:12]}@example.com"
    unknown_email = f"unknown-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            inactive_email,
            status=AdminUserStatus.SUSPENDED,
        )
        client.cookies.delete("bagg_admin_session")

        inactive_response = await client.post(
            "/control/v1/auth/login",
            json={
                "email": inactive_email,
                "password": "Incorrect-Password-123!",
            },
        )
        unknown_response = await client.post(
            "/control/v1/auth/login",
            json={
                "email": unknown_email,
                "password": "Incorrect-Password-123!",
            },
        )

    assert inactive_response.status_code == 403
    assert unknown_response.status_code == 403
    assert _error_message(inactive_response) == (
        "Staff email must use the configured Bagg domain."
    )
    assert _error_message(unknown_response) == (
        "Staff email must use the configured Bagg domain."
    )


@pytest.mark.asyncio
async def test_staff_without_permission_cannot_grant_override_by_changing_scope(
    db_session,
):
    from app.domains.auth.models import User
    from app.domains.workspaces.models import Workspace

    owner = User(
        email=f"scope-owner-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Scope Test Owner",
        is_active=True,
    )
    db_session.add(owner)
    await db_session.flush()

    workspace = Workspace(
        owner_id=owner.id,
        name="Scope Test Workspace",
        business_name="Scope Test Studio",
    )
    db_session.add(workspace)
    await db_session.commit()

    staff_email = f"no-permission-{uuid.uuid4().hex[:12]}@example.com"

    payload = {
        "entitlement_key": "documents.send.monthly_limit",
        "override_value": 10,
        "reason": "Authorization regression test",
        "expires_at": "2099-12-31T23:59:59Z",
    }

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            staff_email,
            role_key=None,
            db=db_session,
        )

        valid_target_response = await client.post(
            f"/control/v1/workspaces/{workspace.id}/entitlement-overrides",
            json=payload,
        )

        manipulated_target_response = await client.post(
            "/control/v1/workspaces/ws_another_customer/entitlement-overrides",
            json=payload,
        )

    assert valid_target_response.status_code == 403
    assert manipulated_target_response.status_code == 403
    assert _error_message(valid_target_response) == ("Insufficient permissions.")
    assert _error_message(manipulated_target_response) == ("Insufficient permissions.")

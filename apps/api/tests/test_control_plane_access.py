import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.domains.admin_auth.models import AdminUserStatus
from app.main import app
from tests.helpers import authenticate_staff, login_code_for


async def authenticate(
    client: AsyncClient,
    email: str,
) -> None:
    request_response = await client.post(
        "/auth/magic-link",
        json={"email": email},
    )
    assert request_response.status_code == 200

    verify_response = await client.post(
        "/auth/verify",
        json={
            "email": email,
            "code": login_code_for(email),
            "intent": "signup",
            "full_name": "Control Plane Test User",
        },
    )
    assert verify_response.status_code == 200

    client.cookies.set(
        "bagg_session",
        verify_response.cookies["bagg_session"],
    )


@pytest.mark.asyncio
async def test_control_plane_requires_authentication():
    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        response = await client.get("/control/v1/me")
        legacy_response = await client.get("/control-plane/me")

    assert response.status_code == 401
    assert legacy_response.status_code == 401


@pytest.mark.asyncio
async def test_control_plane_denies_authenticated_customer():
    email = f"customer-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate(client, email)

        response = await client.get("/control/v1/me")
        legacy_response = await client.get("/control-plane/me")

    assert response.status_code == 401
    assert legacy_response.status_code == 401


@pytest.mark.asyncio
async def test_control_plane_allows_authenticated_staff():
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email)

        response = await client.get("/control/v1/me")

    assert response.status_code == 200

    body = response.json()

    assert body["authenticated"] is True
    assert body["is_control_plane_admin"] is True
    assert body["staff"]["email"] == email


@pytest.mark.asyncio
async def test_control_plane_denies_suspended_staff():
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email, status=AdminUserStatus.SUSPENDED)

        response = await client.get("/control/v1/me")

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_entitlement_override_creation_returns_404_for_missing_workspace():
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email)

        response = await client.post(
            "/control/v1/workspaces/ws_missing/entitlement-overrides",
            json={
                "entitlement_key": "documents.send.monthly_limit",
                "override_value": 10,
                "reason": "Regression test",
                "expires_at": "2099-12-31T23:59:59Z",
            },
        )

    body = response.json()

    assert response.status_code == 404
    assert body["error"]["code"] == "NOT_FOUND"
    assert body["error"]["message"] == "Workspace not found."
    assert body["error"]["details"] is None
    assert body["request_id"] == response.headers["x-request-id"]
    assert response.headers["cache-control"] == "no-store"

import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import settings
from app.core.database import get_db
from app.main import app
from tests.helpers import login_code_for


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
            "full_name": "Observability Test User",
        },
    )
    assert verify_response.status_code == 200

    client.cookies.set(
        "bagg_session",
        verify_response.cookies["bagg_session"],
    )


@pytest.fixture
def api_client():
    transport = ASGITransport(app=app)

    async def create_client():
        return AsyncClient(
            transport=transport,
            base_url="http://test",
        )

    yield create_client

    app.dependency_overrides.pop(get_db, None)


@pytest.mark.asyncio
async def test_health_live_does_not_require_database():
    async def unavailable_database():
        raise RuntimeError("Database should not be accessed.")

    app.dependency_overrides[get_db] = unavailable_database

    try:
        transport = ASGITransport(app=app)

        async with AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            response = await client.get("/health/live")

        assert response.status_code == 200
        assert response.json() == {"status": "alive"}
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.mark.asyncio
async def test_health_ready_returns_200_when_database_is_available(
    db_session,
):
    async def override_db():
        yield db_session

    app.dependency_overrides[get_db] = override_db

    try:
        transport = ASGITransport(app=app)

        async with AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            response = await client.get("/health/ready")

        assert response.status_code == 200
        assert response.json() == {
            "status": "ready",
            "database": "available",
        }
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.mark.asyncio
async def test_health_ready_returns_503_when_database_fails():
    class UnavailableDatabase:
        async def execute(self, statement):
            raise RuntimeError("Database unavailable.")

    async def override_db():
        yield UnavailableDatabase()

    app.dependency_overrides[get_db] = override_db

    try:
        transport = ASGITransport(app=app)

        async with AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            response = await client.get("/health/ready")

        assert response.status_code == 503
        assert response.json()["detail"] == "Database unavailable."
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.mark.asyncio
async def test_background_operations_requires_authentication():
    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/control-plane/operations/background",
        )

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_background_operations_denies_authenticated_customer(
    monkeypatch,
):
    monkeypatch.setattr(
        settings,
        "CONTROL_PLANE_ADMIN_EMAILS",
        "staff@example.com",
    )

    email = f"customer-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate(client, email)

        response = await client.get(
            "/control-plane/operations/background",
        )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_background_operations_returns_diagnostics_for_admin(
    monkeypatch,
    db_session,
):
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    monkeypatch.setattr(
        settings,
        "CONTROL_PLANE_ADMIN_EMAILS",
        email,
    )

    async def override_db():
        yield db_session

    app.dependency_overrides[get_db] = override_db

    try:
        transport = ASGITransport(app=app)

        async with AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            await authenticate(client, email)

            response = await client.get(
                "/control-plane/operations/background",
            )

        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"

        body = response.json()

        assert body["status"] in {"healthy", "degraded"}
        assert "generated_at" in body

        assert body["workers"]["required"] == [
            "scheduler",
            "email",
            "document",
        ]

        assert set(body["workers"]["health"]) == {
            "scheduler",
            "email",
            "document",
        }

        assert isinstance(body["workers"]["instances"], list)

        for worker_name in body["workers"]["required"]:
            assert isinstance(
                body["workers"]["health"][worker_name],
                bool,
            )

        assert set(body["queues"]) == {"email", "document"}

        for queue in body["queues"].values():
            assert isinstance(queue["pending"], int)
            assert isinstance(queue["processing"], int)
            assert isinstance(queue["failed"], int)
            assert isinstance(queue["sent_or_succeeded"], int)
            assert queue["oldest_pending_age_seconds"] is None or isinstance(
                queue["oldest_pending_age_seconds"],
                int,
            )
    finally:
        app.dependency_overrides.pop(get_db, None)

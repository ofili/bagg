import pytest
from httpx import ASGITransport, AsyncClient

from app.core.database import get_db
from app.main import app


@pytest.mark.asyncio
async def test_health_endpoint():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        response = await ac.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert data["version"] == "0.1.0"

@pytest.mark.asyncio
async def test_currencies_endpoint():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        response = await ac.get("/currencies")
    assert response.status_code == 200
    data = response.json()
    assert "currencies" in data
    codes = [c["code"] for c in data["currencies"]]
    assert "NGN" in codes
    assert "USD" in codes


@pytest.mark.asyncio
async def test_liveness_remains_available_when_database_is_unavailable():
    class UnavailableDatabase:
        async def execute(self, statement):
            raise RuntimeError("Database connection unavailable")

    async def override_get_db():
        yield UnavailableDatabase()

    app.dependency_overrides[get_db] = override_get_db

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            live_response = await client.get("/health/live")
            ready_response = await client.get("/health/ready")

        assert live_response.status_code == 200
        assert live_response.json()["status"] == "alive"

        assert ready_response.status_code == 503
        assert ready_response.json()["detail"] == "Database unavailable."

    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.mark.asyncio
async def test_readiness_succeeds_when_database_is_available():
    class AvailableDatabase:
        async def execute(self, statement):
            assert str(statement) == "SELECT 1"
            return object()

    async def override_get_db():
        yield AvailableDatabase()

    app.dependency_overrides[get_db] = override_get_db

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app),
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

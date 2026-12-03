import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from starlette.requests import Request

from app.domains.control_plane.error_responses import (
    control_plane_unhandled_exception_handler,
)
from app.main import app
from tests.helpers import authenticate_staff


def make_request(path: str, request_id: str = "req_error_test_123") -> Request:
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": path,
            "headers": [],
            "query_string": b"",
            "server": ("testserver", 80),
            "client": ("testclient", 1234),
            "scheme": "http",
        }
    )
    request.state.request_id = request_id
    return request


@pytest.mark.asyncio
async def test_control_plane_http_errors_use_standard_envelope():
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/control/v1/me",
            headers={"X-Request-ID": "req_error_auth_123"},
        )

    assert response.status_code == 401

    body = response.json()

    assert body["error"]["code"] == "UNAUTHENTICATED"
    assert body["error"]["message"]
    assert body["error"]["details"] is None
    assert body["request_id"] == "req_error_auth_123"

    assert response.headers["x-request-id"] == "req_error_auth_123"
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.asyncio
async def test_control_plane_validation_errors_are_sanitised():
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email)

        response = await client.get(
            "/control/v1/analytics/segments?limit=0",
            headers={"X-Request-ID": "req_error_validation_123"},
        )

    assert response.status_code == 422

    body = response.json()

    assert body["error"]["code"] == "VALIDATION_ERROR"
    assert body["error"]["message"] == "Request validation failed."
    assert body["request_id"] == "req_error_validation_123"

    assert body["error"]["details"]

    for detail in body["error"]["details"]:
        assert set(detail) == {"loc", "msg", "type"}
        assert "input" not in detail
        assert "ctx" not in detail

    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"] == "req_error_validation_123"


@pytest.mark.asyncio
async def test_customer_validation_errors_keep_fastapi_contract():
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/auth/magic-link",
            json={},
        )

    assert response.status_code == 422

    body = response.json()

    assert "detail" in body
    assert "error" not in body


@pytest.mark.asyncio
async def test_control_plane_unhandled_errors_are_sanitised():
    request = make_request("/control/v1/analytics/overview")

    try:
        raise RuntimeError("Sensitive internal exception detail")
    except RuntimeError as exc:
        response = await control_plane_unhandled_exception_handler(
            request,
            exc,
        )

    assert response.status_code == 500
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"] == "req_error_test_123"

    body = response.body.decode()

    assert "INTERNAL_ERROR" in body
    assert "An unexpected error occurred." in body
    assert "Sensitive internal exception detail" not in body


@pytest.mark.asyncio
async def test_non_control_plane_unhandled_errors_keep_plain_500_response():
    request = make_request("/invoices")

    try:
        raise RuntimeError("Customer API internal exception")
    except RuntimeError as exc:
        response = await control_plane_unhandled_exception_handler(
            request,
            exc,
        )

    assert response.status_code == 500
    assert response.body == b"Internal Server Error"
    assert response.headers["content-type"].startswith("text/plain")

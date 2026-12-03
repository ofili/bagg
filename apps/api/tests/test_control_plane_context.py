
import re
from types import SimpleNamespace

import pytest
from httpx import ASGITransport, AsyncClient
from starlette.requests import Request

from app.domains.control_plane.context import get_control_request_context
from app.main import app


def make_request(request_id=None):
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/control/v1/me",
        "headers": [],
        "query_string": b"",
        "server": ("testserver", 80),
        "client": ("testclient", 1234),
        "scheme": "http",
    }
    request = Request(scope)

    if request_id is not None:
        request.state.request_id = request_id

    return request


def test_context_preserves_valid_request_id():
    staff = SimpleNamespace(id="adm_test")
    request = make_request("req_control_test_123")

    context = get_control_request_context(request, staff=staff)

    assert context.staff is staff
    assert context.correlation_id == "req_control_test_123"


@pytest.mark.parametrize(
    "invalid_id",
    [
        "",
        "contains spaces",
        "x" * 121,
        "bad\nrequest",
    ],
)
def test_context_replaces_invalid_request_id(invalid_id):
    staff = SimpleNamespace(id="adm_test")
    request = make_request(invalid_id)

    context = get_control_request_context(request, staff=staff)

    assert context.staff is staff
    assert re.fullmatch(
        r"req_[a-f0-9]{16}",
        context.correlation_id,
    )
    assert request.state.request_id == context.correlation_id


@pytest.mark.asyncio
async def test_request_tracing_accepts_valid_request_id():
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/health/live",
            headers={"X-Request-ID": "req_control_test_123"},
        )

    assert response.status_code == 200
    assert response.headers["x-request-id"] == "req_control_test_123"


@pytest.mark.asyncio
async def test_request_tracing_replaces_invalid_request_id():
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/health/live",
            headers={"X-Request-ID": "invalid request id"},
        )

    assert response.status_code == 200
    assert re.fullmatch(
        r"req_[a-f0-9]{16}",
        response.headers["x-request-id"],
    )

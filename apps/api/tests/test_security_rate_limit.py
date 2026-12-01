import uuid

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.domains.security import router as security_router
from app.main import app
from tests.helpers import authenticate_test_user


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("endpoint", "payload", "blocked_action", "identity_type"),
    [
        (
            "/security/step-up/request",
            {
                "purpose": "payment_profile_create",
                "payload": {"payment_profile_id": "profile_test"},
            },
            "security:step-up:request:user",
            "user",
        ),
        (
            "/security/step-up/request",
            {
                "purpose": "payment_profile_create",
                "payload": {"payment_profile_id": "profile_test"},
            },
            "security:step-up:request:ip",
            "ip",
        ),
        (
            "/security/step-up/verify",
            {
                "challenge_id": "challenge_test",
                "code": "123456",
            },
            "security:step-up:verify:user",
            "user",
        ),
        (
            "/security/step-up/verify",
            {
                "challenge_id": "challenge_test",
                "code": "123456",
            },
            "security:step-up:verify:ip",
            "ip",
        ),
    ],
)
async def test_step_up_routes_enforce_rate_limits(
    endpoint,
    payload,
    blocked_action,
    identity_type,
    monkeypatch,
):
    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        email = f"stepup-{uuid.uuid4().hex[:8]}@studio.ng"
        auth = await authenticate_test_user(client, email)

        user_id = auth["user"]["id"]

        calls = []

        async def fake_enforce_rate_limit(**kwargs):
            calls.append(kwargs)

            if kwargs["action"] == blocked_action:
                raise HTTPException(
                    status_code=429,
                    detail="Too many attempts.",
                    headers={"Retry-After": "60"},
                )

            return 1

        monkeypatch.setattr(
            security_router,
            "enforce_rate_limit",
            fake_enforce_rate_limit,
        )

        response = await client.post(endpoint, json=payload)

        assert response.status_code == 429, response.text
        assert response.headers["Retry-After"] == "60"

        matching_calls = [call for call in calls if call["action"] == blocked_action]

        assert len(matching_calls) == 1

        if identity_type == "user":
            assert matching_calls[0]["identity"] == user_id
        else:
            assert matching_calls[0]["identity"] == "127.0.0.1"

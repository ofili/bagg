
"""Staff login, MFA challenge, replay, and recovery-code regressions."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.auth_models import (
    AdminAuthChallenge,
    AdminCredential,
    AdminMfaCredential,
    AdminRecoveryCode,
    AdminSession,
)
from app.domains.admin_auth.crypto import (
    encrypt_mfa_secret,
    hash_password,
    new_totp_secret,
    token_hash,
    totp_code,
    totp_counter,
)
from app.domains.admin_auth.dependencies import ADMIN_SESSION_COOKIE_NAME
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.security_settings import AdminSecuritySetting
from app.main import app

PASSWORD = "correct horse battery staple"


def _email() -> str:
    return f"login-{uuid.uuid4().hex[:12]}@bagg.app"


def _client() -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    )


async def _create_staff() -> tuple[str, str, bytes]:
    """Create an active staff identity with password and verified MFA."""
    async with AsyncSessionLocal() as db:
        now = datetime.now(UTC)
        email = _email()
        secret = new_totp_secret()

        admin = AdminUser(
            email=email,
            full_name="Login Regression Staff",
            status=AdminUserStatus.ACTIVE,
            activated_at=now,
        )
        db.add(admin)
        await db.flush()

        db.add(
            AdminCredential(
                admin_user_id=admin.id,
                password_hash=hash_password(PASSWORD),
            )
        )
        db.add(
            AdminMfaCredential(
                admin_user_id=admin.id,
                encrypted_secret=encrypt_mfa_secret(secret),
                verified_at=now,
            )
        )

        await db.commit()
        return admin.id, email, secret


async def _begin_login(
    client: AsyncClient,
    email: str,
) -> str:
    response = await client.post(
        "/control/v1/auth/login",
        json={"email": email, "password": PASSWORD},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["mfa_required"] is True
    assert payload["challenge_token"]

    return payload["challenge_token"]


async def _get_challenge(
    admin_id: str,
    raw_token: str,
) -> AdminAuthChallenge:
    async with AsyncSessionLocal() as db:
        challenge = await db.scalar(
            select(AdminAuthChallenge).where(
                AdminAuthChallenge.admin_user_id == admin_id,
                AdminAuthChallenge.token_hash == token_hash(raw_token),
                AdminAuthChallenge.challenge_type == "login_mfa",
            )
        )

        assert challenge is not None
        return challenge


@pytest.mark.asyncio
async def test_login_completes_mfa_and_consumes_challenge():
    admin_id, email, secret = await _create_staff()
    challenge_token = None

    async with _client() as client:
        challenge_token = await _begin_login(client, email)

        response = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": challenge_token,
                "code": totp_code(secret, totp_counter()),
            },
        )

        assert response.status_code == 200
        assert response.json()["id"] == admin_id
        assert client.cookies.get(ADMIN_SESSION_COOKIE_NAME)

        replay = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": challenge_token,
                "code": totp_code(secret, totp_counter()),
            },
        )
        assert replay.status_code == 401

    async with AsyncSessionLocal() as db:
        challenge = await db.scalar(
            select(AdminAuthChallenge).where(
                AdminAuthChallenge.token_hash == token_hash(challenge_token),
            )
        )
        assert challenge is not None
        assert challenge.consumed_at is not None

        mfa = await db.get(AdminMfaCredential, admin_id)
        assert mfa is not None
        assert int(mfa.last_counter) == int(totp_counter())

        sessions = (
            (
                await db.execute(
                    select(AdminSession).where(
                        AdminSession.admin_user_id == admin_id,
                        AdminSession.revoked_at.is_(None),
                    )
                )
            )
            .scalars()
            .all()
        )

        assert len(sessions) == 1


@pytest.mark.asyncio
async def test_login_cookie_max_age_matches_configured_session_lifetime():
    """The browser cookie must expire with the persisted staff session."""

    # Configure a 12-hour effective session lifetime.
    async with AsyncSessionLocal() as db:
        db.add(
            AdminSecuritySetting(
                key="session_hours",
                value=12,
            )
        )
        await db.commit()

    admin_id, email, secret = await _create_staff()

    async with _client() as client:
        challenge_token = await _begin_login(client, email)

        response = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": challenge_token,
                "code": totp_code(secret, totp_counter()),
            },
        )

        assert response.status_code == 200
        assert response.json()["id"] == admin_id

        set_cookie_header = response.headers.get("set-cookie")
        assert set_cookie_header is not None

        max_age_match = re.search(
            r"(?:^|;\s*)Max-Age=(\d+)",
            set_cookie_header,
            flags=re.IGNORECASE,
        )
        assert max_age_match is not None, (
            "The staff session cookie must declare a Max-Age."
        )
        cookie_max_age = int(max_age_match.group(1))

    async with AsyncSessionLocal() as db:
        session = await db.scalar(
            select(AdminSession).where(
                AdminSession.admin_user_id == admin_id,
                AdminSession.revoked_at.is_(None),
            )
        )

        assert session is not None
        assert session.mfa_verified_at is not None

        # Session expiry must be based on the effective 12-hour policy.
        assert (
            session.expires_at - session.mfa_verified_at
            == timedelta(hours=12)
        )

    # Allow a small margin for elapsed time between issuance and inspection.
    assert abs(cookie_max_age - 43_200) <= 10, (
        f"Expected cookie Max-Age to be approximately 43200 seconds; "
        f"received {cookie_max_age}."
    )


@pytest.mark.asyncio
async def test_login_mfa_rejects_invalid_code_and_counts_attempts():
    admin_id, email, _ = await _create_staff()

    async with _client() as client:
        challenge_token = await _begin_login(client, email)

        for expected_attempt in range(1, 6):
            response = await client.post(
                "/control/v1/auth/login/mfa",
                json={
                    "challenge_token": challenge_token,
                    "code": "000000",
                },
            )

            assert response.status_code == 401

            challenge = await _get_challenge(admin_id, challenge_token)
            assert challenge.attempts == expected_attempt

        assert challenge.revoked_at is not None

        exhausted = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": challenge_token,
                "code": "000000",
            },
        )
        assert exhausted.status_code == 401

    async with AsyncSessionLocal() as db:
        sessions = (
            (
                await db.execute(
                    select(AdminSession).where(
                        AdminSession.admin_user_id == admin_id,
                    )
                )
            )
            .scalars()
            .all()
        )

    assert sessions == []


@pytest.mark.asyncio
async def test_login_mfa_rejects_expired_challenge():
    admin_id, email, _ = await _create_staff()

    async with _client() as client:
        challenge_token = await _begin_login(client, email)

        async with AsyncSessionLocal() as db:
            challenge = await db.scalar(
                select(AdminAuthChallenge).where(
                    AdminAuthChallenge.admin_user_id == admin_id,
                    AdminAuthChallenge.token_hash == token_hash(challenge_token),
                )
            )
            assert challenge is not None
            challenge.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            await db.commit()

        response = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": challenge_token,
                "code": "000000",
            },
        )

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_totp_counter_cannot_be_reused_across_login_challenges():
    admin_id, email, secret = await _create_staff()
    counter = totp_counter()
    code = totp_code(secret, counter)

    async with _client() as client:
        first_challenge = await _begin_login(client, email)

        first_response = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": first_challenge,
                "code": code,
            },
        )
        assert first_response.status_code == 200

        second_challenge = await _begin_login(client, email)

        replay_response = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": second_challenge,
                "code": code,
            },
        )
        assert replay_response.status_code == 401

    async with AsyncSessionLocal() as db:
        mfa = await db.get(AdminMfaCredential, admin_id)
        assert mfa is not None
        assert mfa.last_counter == counter

        second = await db.scalar(
            select(AdminAuthChallenge).where(
                AdminAuthChallenge.token_hash == token_hash(second_challenge),
            )
        )
        assert second is not None
        assert second.attempts == 1
        assert second.consumed_at is None


@pytest.mark.asyncio
async def test_recovery_code_is_single_use_during_login():
    admin_id, email, _ = await _create_staff()
    recovery_code = f"recovery-{uuid.uuid4().hex[:20]}"

    async with AsyncSessionLocal() as db:
        db.add(
            AdminRecoveryCode(
                admin_user_id=admin_id,
                code_hash=token_hash(recovery_code),
            )
        )
        await db.commit()

    async with _client() as client:
        first_challenge = await _begin_login(client, email)

        first_response = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": first_challenge,
                "recovery_code": recovery_code,
            },
        )
        assert first_response.status_code == 200

        second_challenge = await _begin_login(client, email)

        replay_response = await client.post(
            "/control/v1/auth/login/mfa",
            json={
                "challenge_token": second_challenge,
                "recovery_code": recovery_code,
            },
        )
        assert replay_response.status_code == 401

    async with AsyncSessionLocal() as db:
        recovery = await db.scalar(
            select(AdminRecoveryCode).where(
                AdminRecoveryCode.admin_user_id == admin_id,
                AdminRecoveryCode.code_hash == token_hash(recovery_code),
            )
        )
        assert recovery is not None
        assert recovery.used_at is not None

        second = await db.scalar(
            select(AdminAuthChallenge).where(
                AdminAuthChallenge.token_hash == token_hash(second_challenge),
            )
        )
        assert second is not None
        assert second.attempts == 1


@pytest.mark.asyncio
async def test_login_failure_does_not_disclose_staff_identity_state(
    monkeypatch,
):
    from app.domains.admin_auth import auth_service as auth_service_module

    _active_id, active_email, _ = await _create_staff()

    disabled_email = _email()

    async with AsyncSessionLocal() as db:
        disabled = AdminUser(
            email=disabled_email,
            full_name="Disabled Login Regression Staff",
            status=AdminUserStatus.DISABLED,
        )
        db.add(disabled)
        await db.flush()

        db.add(
            AdminCredential(
                admin_user_id=disabled.id,
                password_hash=hash_password(PASSWORD),
            )
        )
        await db.commit()

    observed_hashes: list[str] = []
    original_verify = auth_service_module.verify_password

    def track_password_verification(
        password: str,
        encoded_hash: str,
    ) -> bool:
        observed_hashes.append(encoded_hash)
        return original_verify(password, encoded_hash)

    monkeypatch.setattr(
        auth_service_module,
        "verify_password",
        track_password_verification,
    )

    async with _client() as client:
        unknown_response = await client.post(
            "/control/v1/auth/login",
            json={
                "email": _email(),
                "password": PASSWORD,
            },
        )

        incorrect_password_response = await client.post(
            "/control/v1/auth/login",
            json={
                "email": active_email,
                "password": "incorrect password supplied",
            },
        )

        disabled_response = await client.post(
            "/control/v1/auth/login",
            json={
                "email": disabled_email,
                "password": PASSWORD,
            },
        )

    responses = (
        unknown_response,
        incorrect_password_response,
        disabled_response,
    )

    assert all(response.status_code == 401 for response in responses)

    # Control Plane uses its standard error envelope, not FastAPI's
    # default {"detail": ...} response.
    messages = {
        response.json()["error"]["message"]
        for response in responses
    }
    assert messages == {"Email or password is incorrect."}

    # Unknown and disabled identities must execute dummy scrypt verification.
    assert observed_hashes.count(
        auth_service_module._DUMMY_PASSWORD_HASH
    ) >= 2
    
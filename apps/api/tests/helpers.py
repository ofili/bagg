"""Shared test helpers for the issued/sent split.

Helpers encapsulate create -> finalize -> send so callers don't have to repeat
the three-step flow after draft-send was blocked.
"""
import hashlib
import hmac
import json
import re
from typing import Any

from httpx import AsyncClient


def sign_paystack(payload: dict[str, Any], secret: str) -> tuple[bytes, str]:
    """Serializes a webhook payload and returns its exact body and HMAC-SHA512 signature."""
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    signature = hmac.new(secret.encode("utf-8"), body, hashlib.sha512).hexdigest()
    return body, signature


_CAPTURED_LOGIN_CODES: dict[str, str] = {}

_LOGIN_CODE_IN_HTML = re.compile(
    r"letter-spacing:\s*\d+px\b[^>]*>\s*(\d{6})\s*</p>"
)


def reset_captured_login_codes() -> None:
    """Clears codes captured from previous test cases."""
    _CAPTURED_LOGIN_CODES.clear()


def install_login_code_capture(monkeypatch) -> dict[str, str]:
    """Capture OTP codes at the outbox boundary.

    Auth no longer calls the email provider directly; it encrypts the message
    into the outbox. The plaintext HTML still contains the code, so wrap the
    enqueue call and record it while delegating to the real implementation.
    """
    from app.domains.email import service as email_service

    original_enqueue = email_service.enqueue_email

    def capturing_enqueue(db, *, message_type, aggregate_id, payload):
        if message_type == "login_otp":
            match = _LOGIN_CODE_IN_HTML.search(payload.get("html", ""))
            if match:
                _CAPTURED_LOGIN_CODES[
                    payload["to_email"].lower().strip()
                ] = match.group(1)
        return original_enqueue(
            db,
            message_type=message_type,
            aggregate_id=aggregate_id,
            payload=payload,
        )

    monkeypatch.setattr(email_service, "enqueue_email", capturing_enqueue)
    return _CAPTURED_LOGIN_CODES


def capture_login_codes(monkeypatch) -> dict[str, str]:
    """Opt-in variant of the capture installed by the autouse test fixture."""
    reset_captured_login_codes()
    return install_login_code_capture(monkeypatch)


def login_code_for(email: str) -> str:
    """Returns the most recent login code delivered to an address."""
    key = email.lower().strip()
    if key not in _CAPTURED_LOGIN_CODES:
        raise AssertionError(f"No login code was captured for {email!r}")
    return _CAPTURED_LOGIN_CODES[key]


async def set_workspace_tier(workspace_id: str, tier: str = "creator_pro") -> None:
    """Sets a workspace tier directly for tests that are not about metering."""
    from sqlalchemy import update

    from app.core.database import AsyncSessionLocal
    from app.domains.workspaces.models import Workspace

    async with AsyncSessionLocal() as session:
        await session.execute(
            update(Workspace).where(Workspace.id == workspace_id).values(tier=tier)
        )
        await session.commit()


async def create_sent_invoice(client: AsyncClient, payload: dict[str, Any]) -> dict[str, Any]:
    """Create a draft invoice, finalize it, then send it. Returns the sent invoice JSON."""
    inv_res = await client.post("/invoices", json=payload)
    assert inv_res.status_code == 201, inv_res.text
    inv = inv_res.json()

    fin_res = await client.post(f"/invoices/{inv['id']}/finalize")
    assert fin_res.status_code == 200, fin_res.text

    send_res = await client.post(
        f"/invoices/{inv['id']}/send",
        json={"send_email": False},
    )
    assert send_res.status_code == 200, send_res.text
    return send_res.json()["invoice"]


async def create_sent_quote(
    client: AsyncClient,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Create, finalize, and send a quote; return its full current representation."""
    q_res = await client.post("/quotes", json=payload)
    assert q_res.status_code == 201, q_res.text
    quote = q_res.json()

    quote_id = quote["id"]

    fin_res = await client.post(f"/quotes/{quote_id}/finalize")
    assert fin_res.status_code == 200, fin_res.text

    send_res = await client.post(f"/quotes/{quote_id}/send")
    assert send_res.status_code == 200, send_res.text
    send_data = send_res.json()

    detail_res = await client.get(f"/quotes/{quote_id}")
    assert detail_res.status_code == 200, detail_res.text

    detail_data = detail_res.json()

    # share_token is transient and is not persisted on the Quote model.
    # The send response is the authoritative source of the raw token.
    detail_data["share_token"] = send_data["share_token"]
    detail_data["share_url"] = send_data["share_url"]

    return detail_data


async def authenticate_test_user(
    client: AsyncClient,
    email: str,
    full_name: str = "Bagg Test User",
) -> dict[str, Any]:
    """Register a new test user and authenticate the client."""

    request = await client.post(
        "/auth/magic-link",
        json={"email": email},
    )
    assert request.status_code == 200, request.text

    verification = await client.post(
        "/auth/verify",
        json={
            "email": email,
            "code": login_code_for(email),
            "intent": "signup",
            "full_name": full_name,
        },
    )
    assert verification.status_code == 200, verification.text

    session_token = verification.cookies.get("bagg_session")
    assert session_token, "Successful signup did not return a session cookie"

    client.cookies.set("bagg_session", session_token)

    return verification.json()


async def create_payment_profile(
    client: AsyncClient,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Complete step-up verification and create a payment profile."""

    challenge_res = await client.post(
        "/security/step-up/request",
        json={
            "purpose": "payment_profile_create",
            "resource_type": "payment_profile",
            "resource_id": None,
            "payload": payload,
        },
    )
    assert challenge_res.status_code == 202, challenge_res.text
    challenge = challenge_res.json()

    verify_res = await client.post(
        "/security/step-up/verify",
        json={
            "challenge_id": challenge["challenge_id"],
            "code": challenge["code"],
        },
    )
    assert verify_res.status_code == 200, verify_res.text

    res = await client.post(
        "/payments/profiles",
        json=payload,
        headers={"X-Security-Challenge-ID": challenge["challenge_id"]},
    )
    assert res.status_code == 201, res.text
    return res.json()


async def authenticate_staff(
    client: AsyncClient,
    email: str,
    *,
    full_name: str = "Control Plane Staff",
    status: str = "active",
    role_key: str | None = "platform_owner",
    db: Any | None = None,
) -> Any:
    """Create a staff user + session and attach the bagg_admin_session cookie."""
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import select

    from app.core.database import AsyncSessionLocal
    from app.domains.admin_auth.auth_models import AdminSession
    from app.domains.admin_auth.crypto import new_token, token_hash
    from app.domains.admin_auth.dependencies import ADMIN_SESSION_COOKIE_NAME
    from app.domains.admin_auth.models import AdminUser, AdminUserStatus
    from app.domains.control_plane.rbac.models import AdminRole, AdminRoleAssignment
    from app.domains.control_plane.rbac.service import seed_role_catalogue

    now = datetime.now(UTC)
    raw_token = new_token()

    async def _create(session):
        admin = AdminUser(
            email=email.strip().lower(),
            full_name=full_name,
            status=status,
            activated_at=now if status == AdminUserStatus.ACTIVE else None,
        )
        session.add(admin)
        await session.flush()

        if role_key is not None:
            await seed_role_catalogue(session)
            role = (
                await session.execute(
                    select(AdminRole).where(AdminRole.key == role_key)
                )
            ).scalar_one()
            session.add(
                AdminRoleAssignment(
                    admin_user_id=admin.id,
                    role_id=role.id,
                    scope_type="platform",
                    scope_id=None,
                    assigned_by_admin_id=admin.id,
                    reason="Test staff fixture",
                )
            )

        staff_session = AdminSession(
            id=token_hash(raw_token),
            admin_user_id=admin.id,
            expires_at=now + timedelta(hours=8),
            mfa_verified_at=now,
        )
        session.add(staff_session)
        await session.commit()
        return admin

    if db is not None:
        admin = await _create(db)
    else:
        async with AsyncSessionLocal() as session:
            admin = await _create(session)

    client.cookies.set(ADMIN_SESSION_COOKIE_NAME, raw_token)
    return admin


async def create_step_up_proof(
    client: AsyncClient,
    admin_user_id: str,
    purpose: str,
) -> str:
    """Return a fresh step-up proof for a protected staff command.

    ``authenticate_staff`` does not create an authenticator, so the first call
    enrols one. Tests that issue several proofs in the same 30-second window
    need the replay counter rewound; that state is test-only and never touched
    in production code.
    """
    from datetime import UTC, datetime

    from sqlalchemy import select

    from app.core.database import AsyncSessionLocal
    from app.domains.admin_auth.auth_models import AdminMfaCredential
    from app.domains.admin_auth.crypto import (
        decrypt_mfa_secret,
        encrypt_mfa_secret,
        new_totp_secret,
        totp_code,
        totp_counter,
    )

    async with AsyncSessionLocal() as session:
        credential = await session.scalar(
            select(AdminMfaCredential).where(
                AdminMfaCredential.admin_user_id == admin_user_id
            )
        )
        if credential is None or credential.verified_at is None:
            secret = new_totp_secret()
            if credential is None:
                session.add(
                    AdminMfaCredential(
                        admin_user_id=admin_user_id,
                        encrypted_secret=encrypt_mfa_secret(secret),
                        verified_at=datetime.now(UTC),
                    )
                )
            else:
                credential.encrypted_secret = encrypt_mfa_secret(secret)
                credential.verified_at = datetime.now(UTC)
                credential.last_counter = -1
        else:
            secret = decrypt_mfa_secret(credential.encrypted_secret)
            credential.last_counter = -1
        await session.commit()

    challenge = await client.post(
        "/control/v1/auth/step-up/start",
        json={"purpose": purpose},
    )
    assert challenge.status_code == 200, challenge.text

    verification = await client.post(
        "/control/v1/auth/step-up/verify",
        json={
            "purpose": purpose,
            "challenge_token": challenge.json()["challenge_token"],
            "code": totp_code(secret, totp_counter()),
        },
    )
    assert verification.status_code == 200, verification.text
    return verification.json()["proof"]

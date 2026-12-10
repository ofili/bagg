"""Staff credential recovery, session, and account-management regression tests."""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.auth_models import (
    AdminAuthChallenge,
    AdminCredential,
    AdminMfaCredential,
    AdminRecoveryCode,
    AdminSession,
)
from app.domains.admin_auth.crypto import (
    decrypt_mfa_secret,
    encrypt_mfa_secret,
    hash_password,
    new_token,
    new_totp_secret,
    token_hash,
    totp_code,
    totp_counter,
    verify_password,
)
from app.domains.admin_auth.dependencies import ADMIN_SESSION_COOKIE_NAME
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.audit.models import PlatformAuditEvent
from app.domains.control_plane.rbac.service import (
    assign_role,
    bootstrap_platform_owner,
    seed_role_catalogue,
)
from app.integrations.email_models import EmailOutbox
from app.integrations.email_outbox import decrypt_email_payload
from app.main import app
from tests.helpers import create_step_up_proof

PASSWORD = "correct horse battery staple"
NEW_PASSWORD = "a completely different strong password"
TOKEN_IN_HTML = re.compile(r"[?&]token=([A-Za-z0-9_\-]+)")


@dataclass
class StaffFixture:
    id: str
    email: str
    secret: bytes
    token: str
    owner_id: str


def _email(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}@bagg.app"


def _client(staff: StaffFixture | None = None) -> AsyncClient:
    client = AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    )

    if staff is not None:
        client.cookies.set(ADMIN_SESSION_COOKIE_NAME, staff.token)

    return client


async def _add_session(
    db,
    admin_user_id: str,
    *,
    now: datetime | None = None,
    revoked: bool = False,
) -> str:
    raw = new_token()
    db.add(
        AdminSession(
            id=token_hash(raw),
            admin_user_id=admin_user_id,
            expires_at=(now or datetime.now(UTC)) + timedelta(hours=8),
            mfa_verified_at=now or datetime.now(UTC),
            revoked_at=(now or datetime.now(UTC)) if revoked else None,
        )
    )
    return raw


async def _create_owner() -> StaffFixture:
    async with AsyncSessionLocal() as db:
        await seed_role_catalogue(db)
        now = datetime.now(UTC)
        owner = AdminUser(
            email=_email("owner"),
            full_name="Platform Owner",
            status=AdminUserStatus.ACTIVE,
            activated_at=now,
        )
        db.add(owner)
        await db.flush()
        await bootstrap_platform_owner(db, target_admin_id=owner.id)

        secret = new_totp_secret()
        db.add(
            AdminCredential(
                admin_user_id=owner.id,
                password_hash=hash_password(PASSWORD),
            )
        )
        db.add(
            AdminMfaCredential(
                admin_user_id=owner.id,
                encrypted_secret=encrypt_mfa_secret(secret),
                verified_at=now,
            )
        )
        raw = await _add_session(db, owner.id, now=now)
        await db.commit()

        return StaffFixture(
            id=owner.id,
            email=owner.email,
            secret=secret,
            token=raw,
            owner_id=owner.id,
        )


async def _create_member(
    owner_id: str,
    *,
    role_key: str = "support",
    status: str = AdminUserStatus.ACTIVE,
    with_credentials: bool = True,
    with_mfa: bool = True,
) -> StaffFixture:
    async with AsyncSessionLocal() as db:
        now = datetime.now(UTC)
        member = AdminUser(
            email=_email("member"),
            full_name="Staff Member",
            status=status,
            activated_at=now if status == AdminUserStatus.ACTIVE else None,
        )
        db.add(member)
        await db.flush()

        if role_key:
            await assign_role(
                db,
                target_admin_id=member.id,
                role_key=role_key,
                assigned_by_admin_id=owner_id,
                reason="Regression test role assignment.",
                allow_invited_target=status
                in {
                    AdminUserStatus.INVITED,
                    AdminUserStatus.PENDING_ACTIVATION,
                },
            )

        secret = new_totp_secret()

        if with_credentials:
            db.add(
                AdminCredential(
                    admin_user_id=member.id,
                    password_hash=hash_password(PASSWORD),
                )
            )

        if with_mfa:
            db.add(
                AdminMfaCredential(
                    admin_user_id=member.id,
                    encrypted_secret=encrypt_mfa_secret(secret),
                    verified_at=now
                    if status == AdminUserStatus.ACTIVE
                    else None,
                )
            )

        raw = await _add_session(
            db,
            member.id,
            now=now,
            revoked=status != AdminUserStatus.ACTIVE,
        )
        await db.commit()

        return StaffFixture(
            id=member.id,
            email=member.email,
            secret=secret,
            token=raw,
            owner_id=owner_id,
        )


async def _latest_challenge(
    admin_user_id: str,
    challenge_type: str,
) -> AdminAuthChallenge | None:
    async with AsyncSessionLocal() as db:
        result = await db.execute(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_user_id,
                AdminAuthChallenge.challenge_type == challenge_type,
            )
            .order_by(AdminAuthChallenge.created_at.desc())
            .limit(1)
        )
        return result.scalars().first()


async def _token_from_email(challenge_id: str) -> str:
    async with AsyncSessionLocal() as db:
        result = await db.execute(
            select(EmailOutbox).where(
                EmailOutbox.aggregate_id == challenge_id
            )
        )
        message = result.scalars().first()
        assert message is not None
        payload = decrypt_email_payload(
            message.id,
            message.message_type,
            message.encrypted_payload,
        )
        match = TOKEN_IN_HTML.search(payload["html"])
        assert match is not None
        return match.group(1)


async def _load_member(admin_user_id: str) -> AdminUser:
    async with AsyncSessionLocal() as db:
        member = await db.get(AdminUser, admin_user_id)
        assert member is not None
        return member


@pytest.mark.asyncio
async def test_password_reset_request_is_generic_for_unknown_email():
    async with _client() as client:
        response = await client.post(
            "/control/v1/auth/password/forgot",
            json={"email": "nobody@bagg.app"},
        )

    assert response.status_code == 202
    assert "If that email belongs" in response.json()["message"]

    async with AsyncSessionLocal() as db:
        count = await db.scalar(
            select(func.count()).select_from(EmailOutbox)
        )

    assert count == 0


@pytest.mark.asyncio
async def test_password_reset_rotates_password_and_revokes_sessions():
    owner = await _create_owner()

    async with AsyncSessionLocal() as db:
        extra_session = await _add_session(db, owner.id)
        await db.commit()

    async with _client() as client:
        response = await client.post(
            "/control/v1/auth/password/forgot",
            json={"email": owner.email},
        )
        assert response.status_code == 202

        challenge = await _latest_challenge(
            owner.id,
            "password_reset",
        )
        assert challenge is not None
        token = await _token_from_email(challenge.id)

        reset_response = await client.post(
            "/control/v1/auth/password/reset",
            json={"token": token, "password": NEW_PASSWORD},
        )

    assert reset_response.status_code == 200

    async with AsyncSessionLocal() as db:
        credential = await db.get(AdminCredential, owner.id)
        assert credential is not None
        assert verify_password(NEW_PASSWORD, credential.password_hash)
        assert not verify_password(PASSWORD, credential.password_hash)

        sessions = (
            await db.execute(
                select(AdminSession).where(
                    AdminSession.admin_user_id == owner.id
                )
            )
        ).scalars().all()
        assert all(session.revoked_at is not None for session in sessions)
        assert token_hash(extra_session) in {
            session.id for session in sessions
        }

        consumed = await db.get(AdminAuthChallenge, challenge.id)
        assert consumed is not None and consumed.consumed_at is not None

        audit_actions = (
            await db.execute(
                select(PlatformAuditEvent.action).where(
                    PlatformAuditEvent.target_id == owner.id
                )
            )
        ).scalars().all()

    assert "admin.auth.password_reset_completed" in audit_actions


@pytest.mark.asyncio
async def test_change_password_requires_code_and_keeps_current_session():
    owner = await _create_owner()

    async with AsyncSessionLocal() as db:
        other_session = await _add_session(db, owner.id)
        await db.commit()

    code = totp_code(owner.secret, totp_counter())

    async with _client(owner) as client:
        rejected = await client.post(
            "/control/v1/auth/password/change",
            json={
                "current_password": PASSWORD,
                "new_password": NEW_PASSWORD,
                "code": "000000",
            },
        )

        assert rejected.status_code == 401

        accepted = await client.post(
            "/control/v1/auth/password/change",
            json={
                "current_password": PASSWORD,
                "new_password": NEW_PASSWORD,
                "code": code,
            },
        )

    assert accepted.status_code == 200

    async with AsyncSessionLocal() as db:
        credential = await db.get(AdminCredential, owner.id)
        assert credential is not None
        assert verify_password(NEW_PASSWORD, credential.password_hash)

        current = await db.get(AdminSession, token_hash(owner.token))
        other = await db.get(AdminSession, token_hash(other_session))

        assert current is not None and current.revoked_at is None
        assert other is not None and other.revoked_at is not None


@pytest.mark.asyncio
async def test_mfa_reenrollment_replaces_secret_and_recovery_codes():
    owner = await _create_owner()

    async with AsyncSessionLocal() as db:
        other_session = await _add_session(db, owner.id)
        known_recovery_code = new_token()[:24]
        db.add(
            AdminRecoveryCode(
                admin_user_id=owner.id,
                code_hash=token_hash(known_recovery_code),
            )
        )
        await db.commit()

    code = totp_code(owner.secret, totp_counter())

    async with _client(owner) as client:
        start = await client.post(
            "/control/v1/auth/mfa/reenroll",
            json={"password": PASSWORD, "code": code},
        )

        assert start.status_code == 200
        payload = start.json()
        assert len(payload["recovery_codes"]) == 10

        async with AsyncSessionLocal() as db:
            mfa = await db.get(AdminMfaCredential, owner.id)
            assert mfa is not None
            assert decrypt_mfa_secret(mfa.encrypted_secret) != owner.secret
            # The replacement secret is usable immediately; clearing the flag
            # would lock the operator out if they closed the page mid-setup.
            assert mfa.verified_at is not None

            remaining = (
                await db.execute(
                    select(AdminRecoveryCode).where(
                        AdminRecoveryCode.admin_user_id == owner.id
                    )
                )
            ).scalars().all()
            assert len(remaining) == 10
            assert token_hash(known_recovery_code) not in {
                item.code_hash for item in remaining
            }

            other = await db.get(AdminSession, token_hash(other_session))
            current = await db.get(AdminSession, token_hash(owner.token))
            assert other is not None and other.revoked_at is not None
            assert current is not None and current.revoked_at is None

            new_secret = decrypt_mfa_secret(mfa.encrypted_secret)

        confirm = await client.post(
            "/control/v1/auth/mfa/reenroll/confirm",
            json={
                "activation_token": payload["activation_token"],
                "code": totp_code(new_secret, totp_counter()),
            },
        )

    assert confirm.status_code == 200

    async with AsyncSessionLocal() as db:
        mfa = await db.get(AdminMfaCredential, owner.id)
        assert mfa is not None and mfa.verified_at is not None


@pytest.mark.asyncio
async def test_recovery_code_regeneration_invalidates_old_codes():
    owner = await _create_owner()

    async with AsyncSessionLocal() as db:
        old_code = new_token()[:24]
        db.add(
            AdminRecoveryCode(
                admin_user_id=owner.id,
                code_hash=token_hash(old_code),
            )
        )
        await db.commit()

    async with _client(owner) as client:
        response = await client.post(
            "/control/v1/auth/recovery-codes/regenerate",
            json={"code": totp_code(owner.secret, totp_counter())},
        )

    assert response.status_code == 200
    assert len(response.json()["recovery_codes"]) == 10

    async with AsyncSessionLocal() as db:
        hashes = {
            item.code_hash
            for item in (
                await db.execute(
                    select(AdminRecoveryCode).where(
                        AdminRecoveryCode.admin_user_id == owner.id
                    )
                )
            )
            .scalars()
            .all()
        }

    assert token_hash(old_code) not in hashes
    assert len(hashes) == 10


@pytest.mark.asyncio
async def test_session_list_marks_current_and_revokes_selected_session():
    owner = await _create_owner()

    async with AsyncSessionLocal() as db:
        other_session = await _add_session(db, owner.id)
        await db.commit()

    async with _client(owner) as client:
        listing = await client.get("/control/v1/auth/sessions")

        assert listing.status_code == 200
        sessions = listing.json()["sessions"]
        assert len(sessions) == 2
        assert sum(1 for item in sessions if item["current"]) == 1

        other = next(
            item for item in sessions if not item["current"]
        )
        revoked = await client.delete(
            f"/control/v1/auth/sessions/{other['id']}"
        )

        assert revoked.status_code == 200

    async with AsyncSessionLocal() as db:
        session = await db.get(AdminSession, token_hash(other_session))
        assert session is not None and session.revoked_at is not None

    async with _client(owner) as client:
        current = (
            await client.get("/control/v1/auth/sessions")
        ).json()["sessions"]

    assert len(current) == 1
    assert current[0]["current"] is True


@pytest.mark.asyncio
async def test_staff_invitation_and_permission_boundary():
    owner = await _create_owner()

    async with _client(owner) as client:
        invited = await client.post(
            "/control/v1/staff/accounts/invite",
            json={
                "email": "new-staff@bagg.app",
                "full_name": "New Staff",
                "role_key": "support",
                "reason": "Support team expansion.",
            },
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    owner.id,
                    "staff.accounts.invite",
                )
            },
        )

        assert invited.status_code == 201
        assert invited.json()["status"] == "invited"
        assert invited.json()["roles"] == ["support"]

        async with AsyncSessionLocal() as db:
            invitation = await db.scalar(
                select(AdminAuthChallenge).where(
                    AdminAuthChallenge.challenge_type == "invitation"
                )
            )
            email = await db.scalar(
                select(EmailOutbox).where(
                    EmailOutbox.message_type == "admin_invitation"
                )
            )

        assert invitation is not None
        assert email is not None

    analyst = await _create_member(owner.id, role_key="analyst")

    async with _client(analyst) as client:
        denied = await client.get("/control/v1/staff/accounts")

    assert denied.status_code == 403


@pytest.mark.asyncio
async def test_staff_suspend_reactivate_disable_and_self_guard():
    owner = await _create_owner()
    member = await _create_member(owner.id, role_key="support")

    async with _client(owner) as client:
        suspended = await client.post(
            f"/control/v1/staff/accounts/{member.id}/suspend",
            json={"reason": "Credential exposure under review."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    owner.id,
                    "security.accounts.suspend",
                )
            },
        )
        assert suspended.status_code == 200

        async with AsyncSessionLocal() as db:
            session = await db.get(
                AdminSession, token_hash(member.token)
            )
            assert session is not None and session.revoked_at is not None

        reactivated = await client.post(
            f"/control/v1/staff/accounts/{member.id}/reactivate",
            json={"reason": "Review complete."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    owner.id,
                    "security.accounts.reinstate",
                )
            },
        )
        assert reactivated.status_code == 200

        disabled = await client.post(
            f"/control/v1/staff/accounts/{member.id}/disable",
            json={"reason": "Offboarding."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    owner.id,
                    "security.accounts.disable",
                )
            },
        )
        assert disabled.status_code == 200

        self_suspend = await client.post(
            f"/control/v1/staff/accounts/{owner.id}/suspend",
            json={"reason": "Should be blocked."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    owner.id,
                    "security.accounts.suspend",
                )
            },
        )
        assert self_suspend.status_code == 409

    assert (await _load_member(member.id)).status == AdminUserStatus.DISABLED


@pytest.mark.asyncio
async def test_final_platform_owner_cannot_be_suspended():
    owner = await _create_owner()
    admin = await _create_member(owner.id, role_key="platform_admin")

    async with _client(admin) as client:
        response = await client.post(
            f"/control/v1/staff/accounts/{owner.id}/suspend",
            json={"reason": "Hostile takeover attempt."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    admin.id,
                    "security.accounts.suspend",
                )
            },
        )

    assert response.status_code == 409

    async with AsyncSessionLocal() as db:
        owner_session = await db.get(
            AdminSession, token_hash(owner.token)
        )
        assert owner_session is not None
        assert owner_session.revoked_at is None


@pytest.mark.asyncio
async def test_resend_activation_resets_pending_activation_identity():
    owner = await _create_owner()
    member = await _create_member(
        owner.id,
        role_key="support",
        status=AdminUserStatus.PENDING_ACTIVATION,
        with_credentials=False,
        with_mfa=False,
    )

    async with AsyncSessionLocal() as db:
        db.add(
            AdminCredential(
                admin_user_id=member.id,
                password_hash=hash_password(PASSWORD),
            )
        )
        await db.commit()

    async with _client(owner) as client:
        response = await client.post(
            f"/control/v1/staff/accounts/{member.id}/invitation/resend",
            json={"reason": "Activation window expired."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    owner.id,
                    "staff.accounts.invitation.resend",
                )
            },
        )

    assert response.status_code == 200
    assert (await _load_member(member.id)).status == AdminUserStatus.INVITED

    async with AsyncSessionLocal() as db:
        credential = await db.get(AdminCredential, member.id)
        assert credential is None

        challenge = await db.scalar(
            select(AdminAuthChallenge).where(
                AdminAuthChallenge.admin_user_id == member.id,
                AdminAuthChallenge.challenge_type == "invitation",
                AdminAuthChallenge.consumed_at.is_(None),
                AdminAuthChallenge.revoked_at.is_(None),
            )
        )
        assert challenge is not None

        email = await db.scalar(
            select(EmailOutbox).where(
                EmailOutbox.aggregate_id == challenge.id,
                EmailOutbox.message_type == "admin_invitation",
            )
        )
        assert email is not None

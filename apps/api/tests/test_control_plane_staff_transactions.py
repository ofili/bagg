
"""Transaction-boundary regressions for protected staff account commands."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth import staff_router
from app.domains.admin_auth.auth_models import (
    AdminAuthChallenge,
    AdminMfaCredential,
)
from app.domains.admin_auth.crypto import (
    encrypt_mfa_secret,
    new_totp_secret,
    totp_code,
    totp_counter,
)
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.audit.models import PlatformAuditEvent
from app.integrations.email_models import EmailOutbox
from app.main import app
from tests.helpers import authenticate_staff


async def _verify_mfa(admin_id: str) -> bytes:
    secret = new_totp_secret()
    async with AsyncSessionLocal() as db:
        db.add(
            AdminMfaCredential(
                admin_user_id=admin_id,
                encrypted_secret=encrypt_mfa_secret(secret),
                verified_at=datetime.now(UTC),
            )
        )
        await db.commit()
    return secret


async def _step_up_proof(
    client: AsyncClient,
    secret: bytes,
    purpose: str,
) -> str:
    start = await client.post(
        "/control/v1/auth/step-up/start",
        json={"purpose": purpose},
    )
    assert start.status_code == 200, start.text

    verify = await client.post(
        "/control/v1/auth/step-up/verify",
        json={
            "purpose": purpose,
            "challenge_token": start.json()["challenge_token"],
            "code": totp_code(secret, totp_counter()),
        },
    )
    assert verify.status_code == 200, verify.text
    return verify.json()["proof"]


def _failing_audit(*args, **kwargs):
    raise RuntimeError("audit storage unavailable")


@pytest.mark.asyncio
async def test_failed_audit_write_rolls_back_suspension_and_restores_proof():
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        target = await authenticate_staff(
            client,
            f"target-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="support",
        )
        actor = await authenticate_staff(
            client,
            f"actor-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
        )
        secret = await _verify_mfa(actor.id)
        proof = await _step_up_proof(
            client,
            secret,
            "security.accounts.suspend",
        )

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(staff_router, "record_admin_auth_event", _failing_audit)
            failed = await client.post(
                f"/control/v1/staff/accounts/{target.id}/suspend",
                json={"reason": "Suspension with a failing audit sink."},
                headers={"X-Admin-Step-Up-Proof": proof},
            )

        assert failed.status_code == 500, failed.text

        async with AsyncSessionLocal() as db:
            target_row = await db.get(AdminUser, target.id)
            assert target_row is not None
            assert target_row.status == AdminUserStatus.ACTIVE

            audit_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.suspended",
                    PlatformAuditEvent.target_id == target.id,
                )
            )
            assert audit_count == 0

        # The rollback must leave the proof available for a legitimate retry.
        retry = await client.post(
            f"/control/v1/staff/accounts/{target.id}/suspend",
            json={"reason": "Retry after the audit sink recovered."},
            headers={"X-Admin-Step-Up-Proof": proof},
        )
        assert retry.status_code == 200, retry.text

        async with AsyncSessionLocal() as db:
            target_row = await db.get(AdminUser, target.id)
            assert target_row is not None
            assert target_row.status == AdminUserStatus.SUSPENDED

            audit_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.suspended",
                    PlatformAuditEvent.target_id == target.id,
                )
            )
            assert audit_count == 1


@pytest.mark.asyncio
async def test_failed_invite_audit_write_leaves_no_partial_staff_identity():
    invited_email = f"invitee-{uuid.uuid4().hex[:12]}@bagg.app"

    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        actor = await authenticate_staff(
            client,
            f"inviter-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
        )
        secret = await _verify_mfa(actor.id)
        proof = await _step_up_proof(
            client,
            secret,
            "staff.accounts.invite",
        )

        payload = {
            "email": invited_email,
            "full_name": "Invited Staff",
            "role_key": "support",
            "reason": "Invitation used to test atomic rollback.",
        }

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(staff_router, "record_admin_auth_event", _failing_audit)
            failed = await client.post(
                "/control/v1/staff/accounts/invite",
                json=payload,
                headers={"X-Admin-Step-Up-Proof": proof},
            )

        assert failed.status_code == 500, failed.text

        # Provisioning, role assignment, the invitation challenge, the outbox
        # row, and both audit events must roll back with the failed route
        # audit event. The outbox is checked by message type because its
        # aggregate_id is not a foreign key to the invitation challenge.
        async with AsyncSessionLocal() as db:
            identity_count = await db.scalar(
                select(func.count(AdminUser.id)).where(
                    AdminUser.email == invited_email
                )
            )
            assert identity_count == 0

            issued_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invitation_issued"
                )
            )
            assert issued_count == 0

            invited_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invited"
                )
            )
            assert invited_count == 0

            challenge_count = await db.scalar(
                select(func.count(AdminAuthChallenge.id)).where(
                    AdminAuthChallenge.challenge_type == "invitation"
                )
            )
            assert challenge_count == 0

            outbox_count = await db.scalar(
                select(func.count(EmailOutbox.id)).where(
                    EmailOutbox.message_type == "admin_invitation"
                )
            )
            assert outbox_count == 0

        retry = await client.post(
            "/control/v1/staff/accounts/invite",
            json=payload,
            headers={"X-Admin-Step-Up-Proof": proof},
        )
        assert retry.status_code == 201, retry.text
        assert retry.json()["email"] == invited_email

        async with AsyncSessionLocal() as db:
            invited_admin_id = retry.json()["id"]

            identity_count = await db.scalar(
                select(func.count(AdminUser.id)).where(
                    AdminUser.id == invited_admin_id
                )
            )
            assert identity_count == 1

            issued_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invitation_issued",
                    PlatformAuditEvent.target_id == invited_admin_id,
                )
            )
            assert issued_count == 1

            invited_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invited",
                    PlatformAuditEvent.target_id == invited_admin_id,
                )
            )
            assert invited_count == 1

            challenge = await db.scalar(
                select(AdminAuthChallenge).where(
                    AdminAuthChallenge.admin_user_id == invited_admin_id,
                    AdminAuthChallenge.challenge_type == "invitation",
                )
            )
            assert challenge is not None

            outbox_count = await db.scalar(
                select(func.count(EmailOutbox.id)).where(
                    EmailOutbox.message_type == "admin_invitation",
                    EmailOutbox.aggregate_id == challenge.id,
                )
            )
            assert outbox_count == 1

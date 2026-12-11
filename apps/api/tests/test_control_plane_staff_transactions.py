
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
from app.domains.admin_auth.auth_service import AdminAuthenticationService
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
                    PlatformAuditEvent.actor_id == actor.id,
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
                    PlatformAuditEvent.actor_id == actor.id,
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

        # Capture the exact identity and invitation challenge created by this
        # invocation. This avoids relying on global table counts, which are
        # affected by unrelated fixtures and parallel test execution.
        invitation_artifacts: list[tuple[str, str]] = []
        original_issue_invitation = AdminAuthenticationService.issue_invitation

        async def capture_issue_invitation(
            service: AdminAuthenticationService,
            admin_user: AdminUser,
            *,
            actor_id: str | None = None,
            reissued: bool = False,
            commit: bool = True,
        ) -> None:
            await original_issue_invitation(
                service,
                admin_user,
                actor_id=actor_id,
                reissued=reissued,
                commit=commit,
            )

            challenge = await service.db.scalar(
                select(AdminAuthChallenge).where(
                    AdminAuthChallenge.admin_user_id == admin_user.id,
                    AdminAuthChallenge.challenge_type == "invitation",
                )
            )
            assert challenge is not None
            invitation_artifacts.append((admin_user.id, challenge.id))

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(
                staff_router,
                "record_admin_auth_event",
                _failing_audit,
            )
            patch.setattr(
                AdminAuthenticationService,
                "issue_invitation",
                capture_issue_invitation,
            )

            failed = await client.post(
                "/control/v1/staff/accounts/invite",
                json=payload,
                headers={"X-Admin-Step-Up-Proof": proof},
            )

        assert failed.status_code == 500, failed.text

        # Exactly one invitation operation should have reached challenge
        # creation before the route-level audit failure.
        assert len(invitation_artifacts) == 1
        invited_admin_id, invitation_challenge_id = invitation_artifacts[0]

        async with AsyncSessionLocal() as db:
            # The exact provisioned identity must have rolled back.
            identity_count = await db.scalar(
                select(func.count(AdminUser.id)).where(
                    AdminUser.id == invited_admin_id,
                    AdminUser.email == invited_email,
                )
            )
            assert identity_count == 0

            # The service-level invitation-issued audit must have rolled back.
            issued_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invitation_issued",
                    PlatformAuditEvent.target_id == invited_admin_id,
                    PlatformAuditEvent.actor_id == actor.id,
                )
            )
            assert issued_count == 0

            # The route-level invitation audit must have rolled back.
            invited_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invited",
                    PlatformAuditEvent.target_id == invited_admin_id,
                    PlatformAuditEvent.actor_id == actor.id,
                )
            )
            assert invited_count == 0

            # Only the challenge created by this invocation is relevant.
            challenge_count = await db.scalar(
                select(func.count(AdminAuthChallenge.id)).where(
                    AdminAuthChallenge.id == invitation_challenge_id,
                    AdminAuthChallenge.admin_user_id == invited_admin_id,
                    AdminAuthChallenge.challenge_type == "invitation",
                )
            )
            assert challenge_count == 0

            # The outbox row uses the invitation challenge ID as aggregate_id.
            outbox_count = await db.scalar(
                select(func.count(EmailOutbox.id)).where(
                    EmailOutbox.message_type == "admin_invitation",
                    EmailOutbox.aggregate_id == invitation_challenge_id,
                )
            )
            assert outbox_count == 0

        # The failed transaction must also have restored the step-up proof.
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
                    AdminUser.id == invited_admin_id,
                    AdminUser.email == invited_email,
                )
            )
            assert identity_count == 1

            issued_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invitation_issued",
                    PlatformAuditEvent.target_id == invited_admin_id,
                    PlatformAuditEvent.actor_id == actor.id,
                )
            )
            assert issued_count == 1

            invited_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.staff.invited",
                    PlatformAuditEvent.target_id == invited_admin_id,
                    PlatformAuditEvent.actor_id == actor.id,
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

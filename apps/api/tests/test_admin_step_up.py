"""Purpose-bound Staff IAM step-up challenge and proof regressions."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.auth_models import (
    AdminAuthChallenge,
    AdminCredential,
    AdminMfaCredential,
    AdminSession,
)
from app.domains.admin_auth.crypto import (
    encrypt_mfa_secret,
    hash_password,
    new_token,
    new_totp_secret,
    token_hash,
    totp_code,
    totp_counter,
)
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.service import AdminAuthError
from app.domains.admin_auth.step_up import (
    STEP_UP_CHALLENGE_TYPE,
    STEP_UP_PROOF_TYPE,
    AdminStepUpService,
)


async def _staff_with_session() -> tuple[str, str, bytes]:
    async with AsyncSessionLocal() as db:
        now = datetime.now(UTC)
        secret = new_totp_secret()
        raw_session = new_token()
        admin = AdminUser(
            email=f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            full_name="Step-up Regression Staff",
            status=AdminUserStatus.ACTIVE,
            activated_at=now,
        )
        db.add(admin)
        await db.flush()
        db.add(
            AdminCredential(
                admin_user_id=admin.id,
                password_hash=hash_password("correct horse battery staple"),
            )
        )
        db.add(
            AdminMfaCredential(
                admin_user_id=admin.id,
                encrypted_secret=encrypt_mfa_secret(secret),
                verified_at=now,
                last_counter=totp_counter(),
            )
        )
        db.add(
            AdminSession(
                id=token_hash(raw_session),
                admin_user_id=admin.id,
                expires_at=now + timedelta(hours=8),
                mfa_verified_at=now,
            )
        )
        await db.commit()
        return admin.id, raw_session, secret


async def _admin(db, admin_id: str) -> AdminUser:
    admin = await db.get(AdminUser, admin_id)
    assert admin is not None
    return admin


@pytest.mark.asyncio
async def test_step_up_issues_and_consumes_purpose_bound_proof_once():
    admin_id, raw_session, secret = await _staff_with_session()
    session_id = token_hash(raw_session)
    counter = totp_counter() + 1

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)
        challenge = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )
        proof = await service.verify_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
            challenge_token=challenge,
            code=totp_code(secret, counter),
        )
        await service.consume_proof(
            admin_user_id=admin_id,
            session_id=session_id,
            purpose="customers.suspend",
            proof_token=proof,
        )
        await db.commit()

        with pytest.raises(AdminAuthError):
            await service.consume_proof(
                admin_user_id=admin_id,
                session_id=session_id,
                purpose="customers.suspend",
                proof_token=proof,
            )


@pytest.mark.asyncio
async def test_step_up_challenge_cannot_be_verified_for_another_purpose():
    admin_id, raw_session, secret = await _staff_with_session()
    session_id = token_hash(raw_session)

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)
        challenge = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )
        with pytest.raises(AdminAuthError):
            await service.verify_challenge(
                admin_user=admin,
                session_id=session_id,
                purpose="billing.credits.adjust",
                challenge_token=challenge,
                code=totp_code(secret, totp_counter() + 1),
            )

        proof = await service.verify_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
            challenge_token=challenge,
            code=totp_code(secret, totp_counter() + 1),
        )
        assert proof


@pytest.mark.asyncio
async def test_step_up_proof_is_bound_to_the_issuing_staff_session():
    admin_id, raw_session, secret = await _staff_with_session()
    first_session_id = token_hash(raw_session)
    second_raw_session = new_token()
    second_session_id = token_hash(second_raw_session)

    async with AsyncSessionLocal() as db:
        db.add(
            AdminSession(
                id=second_session_id,
                admin_user_id=admin_id,
                expires_at=datetime.now(UTC) + timedelta(hours=8),
                mfa_verified_at=datetime.now(UTC),
            )
        )
        await db.commit()

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)
        challenge = await service.start_challenge(
            admin_user=admin,
            session_id=first_session_id,
            purpose="security.sessions.revoke",
        )
        proof = await service.verify_challenge(
            admin_user=admin,
            session_id=first_session_id,
            purpose="security.sessions.revoke",
            challenge_token=challenge,
            code=totp_code(secret, totp_counter() + 1),
        )
        with pytest.raises(AdminAuthError):
            await service.consume_proof(
                admin_user_id=admin_id,
                session_id=second_session_id,
                purpose="security.sessions.revoke",
                proof_token=proof,
            )


@pytest.mark.asyncio
async def test_login_mfa_timestamp_alone_does_not_authorise_step_up():
    admin_id, raw_session, _ = await _staff_with_session()
    async with AsyncSessionLocal() as db:
        service = AdminStepUpService(db)
        with pytest.raises(AdminAuthError):
            await service.consume_proof(
                admin_user_id=admin_id,
                session_id=token_hash(raw_session),
                purpose="customers.suspend",
                proof_token=new_token(),
            )


@pytest.mark.asyncio
async def test_step_up_rejects_totp_counter_replay_across_challenges():
    admin_id, raw_session, secret = await _staff_with_session()
    session_id = token_hash(raw_session)
    counter = totp_counter() + 1
    code = totp_code(secret, counter)

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)
        first = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )
        await service.verify_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
            challenge_token=first,
            code=code,
        )
        second = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )
        with pytest.raises(AdminAuthError):
            await service.verify_challenge(
                admin_user=admin,
                session_id=session_id,
                purpose="customers.suspend",
                challenge_token=second,
                code=code,
            )

    async with AsyncSessionLocal() as db:
        challenge = await db.scalar(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.challenge_type == STEP_UP_CHALLENGE_TYPE,
                AdminAuthChallenge.admin_user_id == admin_id,
            )
            .order_by(AdminAuthChallenge.created_at.desc())
        )
        assert challenge is not None
        assert challenge.attempts == 1
        assert challenge.consumed_at is None
        assert (
            await db.scalar(
                select(AdminAuthChallenge.id).where(
                    AdminAuthChallenge.admin_user_id == admin_id,
                    AdminAuthChallenge.challenge_type == STEP_UP_PROOF_TYPE,
                )
            )
            is not None
        )


@pytest.mark.asyncio
async def test_step_up_recovery_code_cannot_be_used_as_authenticator_proof():
    admin_id, raw_session, _ = await _staff_with_session()
    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)
        challenge = await service.start_challenge(
            admin_user=admin,
            session_id=token_hash(raw_session),
            purpose="customers.suspend",
        )
        with pytest.raises(AdminAuthError):
            await service.verify_challenge(
                admin_user=admin,
                session_id=token_hash(raw_session),
                purpose="customers.suspend",
                challenge_token=challenge,
                code="recovery-code-value",
            )


@pytest.mark.asyncio
async def test_step_up_challenge_expiry_is_enforced():
    admin_id, raw_session, secret = await _staff_with_session()
    session_id = token_hash(raw_session)

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)

        challenge_token = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )

        challenge = await db.scalar(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_id,
                AdminAuthChallenge.challenge_type == STEP_UP_CHALLENGE_TYPE,
            )
            .order_by(AdminAuthChallenge.created_at.desc())
        )
        assert challenge is not None
        challenge.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await db.commit()

        with pytest.raises(AdminAuthError):
            await service.verify_challenge(
                admin_user=admin,
                session_id=session_id,
                purpose="customers.suspend",
                challenge_token=challenge_token,
                code=totp_code(secret, totp_counter() + 1),
            )


@pytest.mark.asyncio
async def test_step_up_challenge_attempt_limit_revokes_challenge():
    admin_id, raw_session, _ = await _staff_with_session()
    session_id = token_hash(raw_session)

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)

        challenge_token = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )

        for _ in range(5):
            with pytest.raises(AdminAuthError):
                await service.verify_challenge(
                    admin_user=admin,
                    session_id=session_id,
                    purpose="customers.suspend",
                    challenge_token=challenge_token,
                    code="x",
                )

        challenge = await db.scalar(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_id,
                AdminAuthChallenge.challenge_type == STEP_UP_CHALLENGE_TYPE,
            )
            .order_by(AdminAuthChallenge.created_at.desc())
        )
        assert challenge is not None
        assert challenge.attempts == 5
        assert challenge.revoked_at is not None


@pytest.mark.asyncio
async def test_step_up_proof_expiry_is_enforced():
    admin_id, raw_session, secret = await _staff_with_session()
    session_id = token_hash(raw_session)

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)

        challenge_token = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )
        proof = await service.verify_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
            challenge_token=challenge_token,
            code=totp_code(secret, totp_counter() + 1),
        )

        proof_row = await db.scalar(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_id,
                AdminAuthChallenge.challenge_type == STEP_UP_PROOF_TYPE,
            )
            .order_by(AdminAuthChallenge.created_at.desc())
        )
        assert proof_row is not None
        proof_row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await db.commit()

        with pytest.raises(AdminAuthError):
            await service.consume_proof(
                admin_user_id=admin_id,
                session_id=session_id,
                purpose="customers.suspend",
                proof_token=proof,
            )


@pytest.mark.asyncio
async def test_step_up_proof_consumption_rolls_back_with_failed_command():
    admin_id, raw_session, secret = await _staff_with_session()
    session_id = token_hash(raw_session)

    async with AsyncSessionLocal() as db:
        admin = await _admin(db, admin_id)
        service = AdminStepUpService(db)

        challenge_token = await service.start_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
        )
        proof = await service.verify_challenge(
            admin_user=admin,
            session_id=session_id,
            purpose="customers.suspend",
            challenge_token=challenge_token,
            code=totp_code(secret, totp_counter() + 1),
        )

        await service.consume_proof(
            admin_user_id=admin_id,
            session_id=session_id,
            purpose="customers.suspend",
            proof_token=proof,
        )

        # Simulate a protected command failing before its transaction commits.
        await db.rollback()

    async with AsyncSessionLocal() as db:
        service = AdminStepUpService(db)

        # The rollback must leave the proof available for a legitimate retry.
        await service.consume_proof(
            admin_user_id=admin_id,
            session_id=session_id,
            purpose="customers.suspend",
            proof_token=proof,
        )
        await db.commit()

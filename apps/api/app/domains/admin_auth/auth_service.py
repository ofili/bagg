from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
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
    provisioning_uri,
    token_hash,
    verify_password,
    verify_totp,
)
from app.domains.admin_auth.email import enqueue_admin_invitation
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.service import AdminAuthError, AdminUserService


class AdminAuthenticationService:
    INVITATION_HOURS = 24
    ACTIVATION_MINUTES = 30
    LOGIN_MFA_MINUTES = 5
    SESSION_HOURS = 8
    MAX_PASSWORD_FAILURES = 5
    PASSWORD_LOCK_MINUTES = 15

    def __init__(self, db: AsyncSession):
        self.db = db

    async def issue_invitation(self, admin_user: AdminUser) -> None:
        locked_result = await self.db.execute(
            select(AdminUser).where(AdminUser.id == admin_user.id).with_for_update()
        )
        locked_admin = locked_result.scalar_one_or_none()
        if locked_admin is None or locked_admin.status != AdminUserStatus.INVITED:
            raise AdminAuthError("Only invited staff identities can receive an activation link.", 409)
        admin_user = locked_admin
        raw_token = new_token()
        challenge = AdminAuthChallenge(
            admin_user_id=admin_user.id,
            challenge_type="invitation",
            token_hash=token_hash(raw_token),
            expires_at=datetime.now(UTC) + timedelta(hours=self.INVITATION_HOURS),
        )
        # Re-issuing an invitation invalidates older unconsumed links first.
        await self.db.execute(
            update(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_user.id,
                AdminAuthChallenge.challenge_type == "invitation",
                AdminAuthChallenge.consumed_at.is_(None),
                AdminAuthChallenge.revoked_at.is_(None),
            )
            .values(revoked_at=datetime.now(UTC))
        )
        self.db.add(challenge)
        await self.db.flush()
        activation_url = f"{settings.WEB_BASE_URL.rstrip('/')}/control-plane/activate?token={raw_token}"
        enqueue_admin_invitation(
            self.db,
            invitation_id=challenge.id,
            recipient=admin_user.email,
            full_name=admin_user.full_name,
            activation_url=activation_url,
            expires_in_hours=self.INVITATION_HOURS,
        )
        await self.db.commit()

    async def accept_invitation(self, *, token: str, password: str) -> tuple[str, str, str, list[str]]:
        now = datetime.now(UTC)
        result = await self.db.execute(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.token_hash == token_hash(token),
                AdminAuthChallenge.challenge_type == "invitation",
                AdminAuthChallenge.consumed_at.is_(None),
                AdminAuthChallenge.revoked_at.is_(None),
                AdminAuthChallenge.expires_at > now,
            )
            .with_for_update()
        )
        challenge = result.scalar_one_or_none()
        if challenge is None:
            raise AdminAuthError("This invitation is invalid or has expired.", 400)

        admin_result = await self.db.execute(
            select(AdminUser).where(AdminUser.id == challenge.admin_user_id).with_for_update()
        )
        admin = admin_result.scalar_one_or_none()
        if admin is None or admin.status != AdminUserStatus.INVITED:
            raise AdminAuthError("This staff invitation is no longer available.", 409)

        try:
            password_hash = hash_password(password)
        except ValueError as exc:
            raise AdminAuthError(str(exc), 400) from exc

        secret = new_totp_secret()
        self.db.add(AdminCredential(admin_user_id=admin.id, password_hash=password_hash))
        self.db.add(
            AdminMfaCredential(
                admin_user_id=admin.id,
                encrypted_secret=encrypt_mfa_secret(secret),
            )
        )
        recovery_codes: list[str] = []
        for _ in range(10):
            recovery_code = secrets.token_urlsafe(12)
            recovery_codes.append(recovery_code)
            self.db.add(
                AdminRecoveryCode(
                    admin_user_id=admin.id,
                    code_hash=token_hash(recovery_code),
                )
            )
        challenge.consumed_at = now
        admin.status = AdminUserStatus.PENDING_ACTIVATION

        activation_token = new_token()
        activation_challenge = AdminAuthChallenge(
            admin_user_id=admin.id,
            challenge_type="activation_mfa",
            token_hash=token_hash(activation_token),
            expires_at=now + timedelta(minutes=self.ACTIVATION_MINUTES),
        )
        self.db.add(activation_challenge)
        await self.db.commit()
        return activation_token, provisioning_uri(secret, admin.email), admin.email, recovery_codes

    async def confirm_activation(
        self, *, activation_token: str, code: str, ip_address: str | None, user_agent: str | None
    ) -> tuple[str, AdminUser]:
        now = datetime.now(UTC)
        challenge = await self._lock_challenge(activation_token, "activation_mfa", now)
        admin = await self._lock_admin(challenge.admin_user_id)
        mfa = await self._get_mfa(admin.id, for_update=True)
        if admin.status != AdminUserStatus.PENDING_ACTIVATION or mfa is None:
            raise AdminAuthError("Staff activation cannot be completed.", 409)

        counter = verify_totp(
            decrypt_mfa_secret(mfa.encrypted_secret), code, mfa.last_counter, now
        )
        if counter is None:
            challenge.attempts += 1
            if challenge.attempts >= challenge.max_attempts:
                challenge.revoked_at = now
            await self.db.commit()
            raise AdminAuthError("The authenticator code is invalid or already used.", 401)

        challenge.consumed_at = now
        mfa.last_counter = counter
        mfa.verified_at = now
        admin.status = AdminUserStatus.ACTIVE
        admin.activated_at = now
        raw_session = self._create_session(admin.id, now, ip_address, user_agent)
        await self.db.commit()
        return raw_session, admin

    async def begin_login(self, *, email: str, password: str) -> str:
        clean_email = AdminUserService.normalize_control_plane_email(email)
        result = await self.db.execute(
            select(AdminUser).where(AdminUser.email == clean_email).with_for_update()
        )
        admin = result.scalar_one_or_none()
        # Same external response for unknown, disabled, suspended and incorrect credentials.
        if admin is None or admin.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError("Email or password is incorrect.", 401)

        credential_result = await self.db.execute(
            select(AdminCredential).where(AdminCredential.admin_user_id == admin.id).with_for_update()
        )
        credential = credential_result.scalar_one_or_none()
        now = datetime.now(UTC)
        if credential is None or (credential.locked_until and credential.locked_until > now):
            raise AdminAuthError("Email or password is incorrect.", 401)

        if not verify_password(password, credential.password_hash):
            credential.failed_attempts += 1
            if credential.failed_attempts >= self.MAX_PASSWORD_FAILURES:
                credential.locked_until = now + timedelta(minutes=self.PASSWORD_LOCK_MINUTES)
                credential.failed_attempts = 0
            await self.db.commit()
            raise AdminAuthError("Email or password is incorrect.", 401)

        credential.failed_attempts = 0
        credential.locked_until = None
        challenge_token = new_token()
        self.db.add(
            AdminAuthChallenge(
                admin_user_id=admin.id,
                challenge_type="login_mfa",
                token_hash=token_hash(challenge_token),
                expires_at=now + timedelta(minutes=self.LOGIN_MFA_MINUTES),
            )
        )
        await self.db.commit()
        return challenge_token

    async def complete_login(
        self, *, challenge_token: str, code: str | None, recovery_code: str | None,
        ip_address: str | None, user_agent: str | None
    ) -> tuple[str, AdminUser]:
        now = datetime.now(UTC)
        challenge = await self._lock_challenge(challenge_token, "login_mfa", now)
        admin = await self._lock_admin(challenge.admin_user_id)
        mfa = await self._get_mfa(admin.id, for_update=True)
        if admin.status != AdminUserStatus.ACTIVE or mfa is None or mfa.verified_at is None:
            raise AdminAuthError("Staff authentication is unavailable.", 401)

        counter = None
        if code is not None:
            counter = verify_totp(decrypt_mfa_secret(mfa.encrypted_secret), code, mfa.last_counter, now)
            valid = counter is not None
        else:
            recovery_result = await self.db.execute(
                select(AdminRecoveryCode)
                .where(
                    AdminRecoveryCode.admin_user_id == admin.id,
                    AdminRecoveryCode.code_hash == token_hash(recovery_code or ""),
                    AdminRecoveryCode.used_at.is_(None),
                )
                .with_for_update()
            )
            recovery = recovery_result.scalar_one_or_none()
            valid = recovery is not None
            if recovery is not None:
                recovery.used_at = now

        if not valid:
            challenge.attempts += 1
            if challenge.attempts >= challenge.max_attempts:
                challenge.revoked_at = now
            await self.db.commit()
            raise AdminAuthError("The authenticator or recovery code is invalid or already used.", 401)

        challenge.consumed_at = now
        if counter is not None:
            mfa.last_counter = counter
        raw_session = self._create_session(admin.id, now, ip_address, user_agent)
        await self.db.commit()
        return raw_session, admin

    async def get_admin_from_session(self, raw_token: str) -> AdminUser | None:
        if not raw_token:
            return None
        now = datetime.now(UTC)
        result = await self.db.execute(
            select(AdminSession).where(
                AdminSession.id == token_hash(raw_token),
                AdminSession.expires_at > now,
                AdminSession.revoked_at.is_(None),
            )
        )
        session = result.scalar_one_or_none()
        if session is None:
            return None
        admin_result = await self.db.execute(
            select(AdminUser).where(
                AdminUser.id == session.admin_user_id,
                AdminUser.status == AdminUserStatus.ACTIVE,
            )
        )
        admin = admin_result.scalar_one_or_none()
        if admin is None:
            return None
        session.last_seen_at = now
        await self.db.commit()
        return admin

    async def revoke_session(self, raw_token: str) -> None:
        if not raw_token:
            return
        result = await self.db.execute(
            select(AdminSession).where(AdminSession.id == token_hash(raw_token)).with_for_update()
        )
        session = result.scalar_one_or_none()
        if session and session.revoked_at is None:
            session.revoked_at = datetime.now(UTC)
            await self.db.commit()

    def _create_session(
        self, admin_user_id: str, now: datetime, ip_address: str | None, user_agent: str | None
    ) -> str:
        raw_token = new_token()
        self.db.add(
            AdminSession(
                id=token_hash(raw_token),
                admin_user_id=admin_user_id,
                expires_at=now + timedelta(hours=self.SESSION_HOURS),
                mfa_verified_at=now,
                ip_address=ip_address[:64] if ip_address else None,
                user_agent=user_agent[:500] if user_agent else None,
            )
        )
        return raw_token

    async def _lock_challenge(self, raw_token: str, challenge_type: str, now: datetime) -> AdminAuthChallenge:
        result = await self.db.execute(
            select(AdminAuthChallenge).where(
                and_(
                    AdminAuthChallenge.token_hash == token_hash(raw_token),
                    AdminAuthChallenge.challenge_type == challenge_type,
                    AdminAuthChallenge.consumed_at.is_(None),
                    AdminAuthChallenge.revoked_at.is_(None),
                    AdminAuthChallenge.expires_at > now,
                )
            ).with_for_update()
        )
        challenge = result.scalar_one_or_none()
        if challenge is None or challenge.attempts >= challenge.max_attempts:
            raise AdminAuthError("The authentication challenge is invalid or has expired.", 401)
        return challenge

    async def _lock_admin(self, admin_user_id: str) -> AdminUser:
        result = await self.db.execute(select(AdminUser).where(AdminUser.id == admin_user_id).with_for_update())
        admin = result.scalar_one_or_none()
        if admin is None:
            raise AdminAuthError("Staff identity not found.", 401)
        return admin

    async def _get_mfa(self, admin_user_id: str, *, for_update: bool = False) -> AdminMfaCredential | None:
        statement = select(AdminMfaCredential).where(AdminMfaCredential.admin_user_id == admin_user_id)
        if for_update:
            statement = statement.with_for_update()
        result = await self.db.execute(statement)
        return result.scalar_one_or_none()

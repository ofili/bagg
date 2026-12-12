from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.domains.admin_auth.audit import record_admin_auth_event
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
from app.domains.admin_auth.email import (
    enqueue_admin_invitation,
    enqueue_admin_password_reset,
)
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.security_settings import (
    DEFAULT_SECURITY_SETTINGS,
    get_effective_security_settings,
)
from app.domains.admin_auth.service import AdminAuthError, AdminUserService

# Fixed dummy scrypt hash used to perform equivalent password-hashing work
# when an identity is unknown, inactive, or has no usable credential.
# It is not associated with any staff account and cannot authenticate anyone.
_DUMMY_PASSWORD_HASH = (
    "scrypt$32768$8$1$"
    "YmFnZ2MwbnRyb2xwbGFuZQ==$"
    "beQ9SmtQKWNvdfZm92gQlXiq1-JOQL5EkocGTiaLTG6hLioe6Os3GNGK-cx-rPfm8dnvuFfB8jmHt5FjYD5eRQ=="
)


def _verify_login_password(
    password: str,
    encoded_hash: str | None = None,
) -> bool:
    """Always perform the configured scrypt verification work."""
    return verify_password(
        password,
        encoded_hash or _DUMMY_PASSWORD_HASH,
    )


class AdminAuthenticationService:
    INVITATION_HOURS = 24
    ACTIVATION_MINUTES = 30
    LOGIN_MFA_MINUTES = 5
    PASSWORD_RESET_MINUTES = DEFAULT_SECURITY_SETTINGS["password_reset_minutes"]
    MFA_REENROLL_MINUTES = 30
    SESSION_HOURS = DEFAULT_SECURITY_SETTINGS["session_hours"]
    MAX_PASSWORD_FAILURES = DEFAULT_SECURITY_SETTINGS["max_password_failures"]
    PASSWORD_LOCK_MINUTES = DEFAULT_SECURITY_SETTINGS["password_lock_minutes"]
    RECOVERY_CODE_COUNT = 10

    def __init__(self, db: AsyncSession):
        self.db = db

    async def issue_invitation(
        self,
        admin_user: AdminUser,
        *,
        actor_id: str | None = None,
        reissued: bool = False,
        commit: bool = True,
    ) -> None:
        """Issue an invitation challenge and queue its email.

        Protected routes pass ``commit=False`` so identity provisioning, role
        assignment, the invitation challenge, step-up proof consumption, and
        the route audit event share one transaction.
        """
        locked_result = await self.db.execute(
            select(AdminUser).where(AdminUser.id == admin_user.id).with_for_update()
        )
        locked_admin = locked_result.scalar_one_or_none()
        if locked_admin is None or locked_admin.status != AdminUserStatus.INVITED:
            raise AdminAuthError("Only invited staff identities can receive an activation link.", 409)
        admin_user = locked_admin
        now = datetime.now(UTC)
        raw_token = new_token()
        challenge = AdminAuthChallenge(
            admin_user_id=admin_user.id,
            challenge_type="invitation",
            token_hash=token_hash(raw_token),
            expires_at=now + timedelta(hours=self.INVITATION_HOURS),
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
            .values(revoked_at=now)
        )
        self.db.add(challenge)
        await self.db.flush()
        activation_url = f"{settings.WEB_BASE_URL.rstrip('/')}/control/activate?token={raw_token}"
        enqueue_admin_invitation(
            self.db,
            invitation_id=challenge.id,
            recipient=admin_user.email,
            full_name=admin_user.full_name,
            activation_url=activation_url,
            expires_in_hours=self.INVITATION_HOURS,
            reissued=reissued,
        )
        await record_admin_auth_event(
            self.db,
            action="admin.staff.invitation_issued",
            target_id=admin_user.id,
            actor_id=actor_id,
            actor_type="admin" if actor_id else "system",
            metadata={"email": admin_user.email, "reissued": reissued},
        )
        if commit:
            await self.db.commit()
        else:
            await self.db.flush()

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
        recovery_codes = self._add_recovery_codes(admin.id)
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
        await record_admin_auth_event(
            self.db,
            action="admin.auth.invitation_accepted",
            target_id=admin.id,
            actor_type="system",
            metadata={"email": admin.email},
        )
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
            await record_admin_auth_event(
                self.db,
                action="admin.auth.activation_failed",
                target_id=admin.id,
                outcome="failure",
                actor_type="system",
                reason="invalid_authenticator_code",
                metadata={"ip_address": ip_address},
            )
            await self.db.commit()
            raise AdminAuthError("The authenticator code is invalid or already used.", 401)

        challenge.consumed_at = now
        mfa.last_counter = counter
        mfa.verified_at = now
        admin.status = AdminUserStatus.ACTIVE
        admin.activated_at = now
        raw_session = await self._create_session(
            admin.id, now, ip_address, user_agent
        )
        await record_admin_auth_event(
            self.db,
            action="admin.auth.activation_completed",
            target_id=admin.id,
            actor_id=admin.id,
            metadata={"ip_address": ip_address},
        )
        await self.db.commit()
        return raw_session, admin

    async def begin_login(
        self,
        *,
        email: str,
        password: str,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> str:
        clean_email = AdminUserService.normalize_control_plane_email(email)
    
        result = await self.db.execute(
            select(AdminUser)
            .where(AdminUser.email == clean_email)
            .with_for_update()
        )
        admin = result.scalar_one_or_none()
    
        if admin is None:
            _verify_login_password(password)
    
            await self._record_login_failure(
                target_id=clean_email[:160],
                target_type="staff_identity",
                reason="unknown_identity",
                ip_address=ip_address,
                user_agent=user_agent,
            )
            raise AdminAuthError("Email or password is incorrect.", 401)
    
        if admin.status != AdminUserStatus.ACTIVE:
            _verify_login_password(password)
    
            await self._record_login_failure(
                target_id=admin.id,
                reason="inactive_identity",
                ip_address=ip_address,
                user_agent=user_agent,
            )
            raise AdminAuthError("Email or password is incorrect.", 401)
    
        credential_result = await self.db.execute(
            select(AdminCredential)
            .where(AdminCredential.admin_user_id == admin.id)
            .with_for_update()
        )
        credential = credential_result.scalar_one_or_none()
    
        now = datetime.now(UTC)
    
        if credential is None:
            _verify_login_password(password)
    
            await self._record_login_failure(
                target_id=admin.id,
                reason="locked_or_missing_credential",
                ip_address=ip_address,
                user_agent=user_agent,
            )
            raise AdminAuthError("Email or password is incorrect.", 401)
    
        if credential.locked_until and credential.locked_until > now:
            _verify_login_password(password, credential.password_hash)
    
            await self._record_login_failure(
                target_id=admin.id,
                reason="locked_or_missing_credential",
                ip_address=ip_address,
                user_agent=user_agent,
            )
            raise AdminAuthError("Email or password is incorrect.", 401)
    
        security_settings = await get_effective_security_settings(self.db)
    
        if not _verify_login_password(password, credential.password_hash):
            credential.failed_attempts += 1
    
            if (
                credential.failed_attempts
                >= security_settings["max_password_failures"]
            ):
                credential.locked_until = now + timedelta(
                    minutes=security_settings["password_lock_minutes"]
                )
                credential.failed_attempts = 0
    
            await self._record_login_failure(
                target_id=admin.id,
                reason="invalid_password",
                ip_address=ip_address,
                user_agent=user_agent,
            )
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
    
        await record_admin_auth_event(
            self.db,
            action="admin.auth.mfa_challenge_issued",
            target_id=admin.id,
            actor_type="system",
            metadata={
                "ip_address": ip_address,
                "user_agent": user_agent,
            },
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
            await record_admin_auth_event(
                self.db,
                action="admin.auth.login_failed",
                target_id=admin.id,
                outcome="failure",
                actor_type="system",
                reason="identity_unavailable",
                metadata={"ip_address": ip_address},
            )
            await self.db.commit()
            raise AdminAuthError("Staff authentication is unavailable.", 401)

        counter, valid = await self._consume_mfa_or_recovery(
            admin=admin,
            mfa=mfa,
            code=code,
            recovery_code=recovery_code,
            now=now,
        )

        if not valid:
            challenge.attempts += 1
            if challenge.attempts >= challenge.max_attempts:
                challenge.revoked_at = now
            await record_admin_auth_event(
                self.db,
                action="admin.auth.login_failed",
                target_id=admin.id,
                outcome="failure",
                actor_type="system",
                reason="invalid_authenticator_or_recovery_code",
                metadata={"ip_address": ip_address},
            )
            await self.db.commit()
            raise AdminAuthError("The authenticator or recovery code is invalid or already used.", 401)

        challenge.consumed_at = now
        if counter is not None:
            mfa.last_counter = counter
        raw_session = await self._create_session(
            admin.id, now, ip_address, user_agent
        )
        await record_admin_auth_event(
            self.db,
            action="admin.auth.login_succeeded",
            target_id=admin.id,
            actor_id=admin.id,
            metadata={"ip_address": ip_address, "user_agent": user_agent},
        )
        await self.db.commit()
        return raw_session, admin

    async def request_password_reset(self, *, email: str) -> None:
        """Send a reset link for an active staff identity.

        The caller always receives a generic response so the endpoint cannot
        be used to enumerate staff email addresses.
        """

        try:
            clean_email = AdminUserService.normalize_email(email)
        except AdminAuthError:
            return

        result = await self.db.execute(
            select(AdminUser).where(AdminUser.email == clean_email)
        )
        admin = result.scalar_one_or_none()
        if admin is None or admin.status != AdminUserStatus.ACTIVE:
            return

        await self._issue_password_reset(admin, actor_id=None, actor_type="system")

    async def send_password_reset(
        self,
        *,
        admin_user_id: str,
        actor_id: str,
        reason: str | None = None,
        correlation_id: str | None = None,
    ) -> None:
        result = await self.db.execute(
            select(AdminUser).where(AdminUser.id == admin_user_id).with_for_update()
        )
        admin = result.scalar_one_or_none()
        if admin is None:
            raise AdminAuthError("Staff identity not found.", 404)
        if admin.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError(
                "Only active staff identities can receive a password reset.",
                409,
            )

        await self._issue_password_reset(
            admin,
            actor_id=actor_id,
            actor_type="admin",
            reason=reason,
            correlation_id=correlation_id,
        )

    async def _issue_password_reset(
        self,
        admin: AdminUser,
        *,
        actor_id: str | None,
        actor_type: str,
        reason: str | None = None,
        correlation_id: str | None = None,
    ) -> None:
        now = datetime.now(UTC)
        raw_token = new_token()
        security_settings = await get_effective_security_settings(self.db)

        await self.db.execute(
            update(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin.id,
                AdminAuthChallenge.challenge_type == "password_reset",
                AdminAuthChallenge.consumed_at.is_(None),
                AdminAuthChallenge.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )

        challenge = AdminAuthChallenge(
            admin_user_id=admin.id,
            challenge_type="password_reset",
            token_hash=token_hash(raw_token),
            expires_at=now + timedelta(
                minutes=security_settings["password_reset_minutes"]
            ),
        )
        self.db.add(challenge)
        await self.db.flush()

        reset_url = (
            f"{settings.WEB_BASE_URL.rstrip('/')}/control/reset-password"
            f"?token={raw_token}"
        )
        enqueue_admin_password_reset(
            self.db,
            challenge_id=challenge.id,
            recipient=admin.email,
            full_name=admin.full_name,
            reset_url=reset_url,
            expires_in_minutes=security_settings["password_reset_minutes"],
        )
        await record_admin_auth_event(
            self.db,
            action="admin.auth.password_reset_requested",
            target_id=admin.id,
            actor_id=actor_id,
            actor_type=actor_type,
            reason=reason,
            metadata={"email": admin.email},
            correlation_id=correlation_id,
        )
        await self.db.commit()

    async def reset_password(self, *, token: str, password: str) -> AdminUser:
        now = datetime.now(UTC)
        challenge = await self._lock_challenge(
            token,
            "password_reset",
            now,
            error_message="This password reset link is invalid or has expired.",
            status_code=400,
        )
        admin = await self._lock_admin(challenge.admin_user_id)
        if admin.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError(
                "This password reset link is invalid or has expired.",
                400,
            )

        credential_result = await self.db.execute(
            select(AdminCredential)
            .where(AdminCredential.admin_user_id == admin.id)
            .with_for_update()
        )
        credential = credential_result.scalar_one_or_none()
        if credential is None:
            raise AdminAuthError(
                "This password reset link is invalid or has expired.",
                400,
            )

        try:
            password_hash = hash_password(password)
        except ValueError as exc:
            raise AdminAuthError(str(exc), 400) from exc

        credential.password_hash = password_hash
        credential.password_changed_at = now
        credential.failed_attempts = 0
        credential.locked_until = None
        challenge.consumed_at = now

        revoked_count = await self._revoke_sessions(admin.id, now)
        await record_admin_auth_event(
            self.db,
            action="admin.auth.password_reset_completed",
            target_id=admin.id,
            actor_type="system",
            metadata={"revoked_count": revoked_count},
        )
        await self.db.commit()
        return admin

    async def change_password(
        self,
        *,
        admin_user_id: str,
        current_session_token: str,
        current_password: str,
        new_password: str,
        code: str,
    ) -> None:
        now = datetime.now(UTC)
        admin = await self._lock_admin(admin_user_id)
        if admin.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError("Staff authentication is unavailable.", 409)

        credential = await self._lock_credential(admin.id)
        security_settings = await get_effective_security_settings(self.db)
        if not verify_password(current_password, credential.password_hash):
            credential.failed_attempts += 1
            if credential.failed_attempts >= security_settings["max_password_failures"]:
                credential.locked_until = now + timedelta(
                    minutes=security_settings["password_lock_minutes"]
                )
                credential.failed_attempts = 0
            await record_admin_auth_event(
                self.db,
                action="admin.auth.password_change_failed",
                target_id=admin.id,
                outcome="failure",
                actor_id=admin.id,
                reason="invalid_current_password",
            )
            await self.db.commit()
            raise AdminAuthError("The current password is incorrect.", 401)

        mfa = await self._get_mfa(admin.id, for_update=True)
        if mfa is None or mfa.verified_at is None:
            raise AdminAuthError("Staff MFA is not available.", 409)

        counter = verify_totp(
            decrypt_mfa_secret(mfa.encrypted_secret),
            code,
            mfa.last_counter,
            now,
        )
        if counter is None:
            await record_admin_auth_event(
                self.db,
                action="admin.auth.password_change_failed",
                target_id=admin.id,
                outcome="failure",
                actor_id=admin.id,
                reason="invalid_authenticator_code",
            )
            await self.db.commit()
            raise AdminAuthError("The authenticator code is invalid or already used.", 401)

        try:
            password_hash = hash_password(new_password)
        except ValueError as exc:
            raise AdminAuthError(str(exc), 400) from exc

        credential.password_hash = password_hash
        credential.password_changed_at = now
        credential.failed_attempts = 0
        credential.locked_until = None
        mfa.last_counter = counter

        revoked_count = await self._revoke_sessions(
            admin.id,
            now,
            keep_session_id=token_hash(current_session_token),
        )
        await record_admin_auth_event(
            self.db,
            action="admin.auth.password_changed",
            target_id=admin.id,
            actor_id=admin.id,
            metadata={"revoked_count": revoked_count},
        )
        await self.db.commit()

    async def start_mfa_reenrollment(
        self,
        *,
        admin_user_id: str,
        current_session_token: str,
        password: str,
        code: str | None,
        recovery_code: str | None,
    ) -> tuple[str, str, list[str]]:
        now = datetime.now(UTC)
        admin = await self._lock_admin(admin_user_id)
        if admin.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError("Staff authentication is unavailable.", 409)

        credential = await self._lock_credential(admin.id)
        security_settings = await get_effective_security_settings(self.db)
        if not verify_password(password, credential.password_hash):
            credential.failed_attempts += 1
            if credential.failed_attempts >= security_settings["max_password_failures"]:
                credential.locked_until = now + timedelta(
                    minutes=security_settings["password_lock_minutes"]
                )
                credential.failed_attempts = 0
            await record_admin_auth_event(
                self.db,
                action="admin.auth.mfa_reenrollment_failed",
                target_id=admin.id,
                outcome="failure",
                actor_id=admin.id,
                reason="invalid_password",
            )
            await self.db.commit()
            raise AdminAuthError("The password is incorrect.", 401)

        mfa = await self._get_mfa(admin.id, for_update=True)
        if mfa is None:
            raise AdminAuthError("Staff MFA is not available.", 409)

        # The old authenticator counter is discarded: the secret is replaced
        # below, so only the validity of the presented factor matters here.
        _, valid = await self._consume_mfa_or_recovery(
            admin=admin,
            mfa=mfa,
            code=code,
            recovery_code=recovery_code,
            now=now,
        )
        if not valid:
            await record_admin_auth_event(
                self.db,
                action="admin.auth.mfa_reenrollment_failed",
                target_id=admin.id,
                outcome="failure",
                actor_id=admin.id,
                reason="invalid_authenticator_or_recovery_code",
            )
            await self.db.commit()
            raise AdminAuthError(
                "The authenticator or recovery code is invalid or already used.",
                401,
            )

        secret = new_totp_secret()
        mfa.encrypted_secret = encrypt_mfa_secret(secret)
        mfa.last_counter = -1

        await self.db.execute(
            delete(AdminRecoveryCode).where(
                AdminRecoveryCode.admin_user_id == admin.id,
                AdminRecoveryCode.used_at.is_(None),
            )
        )
        recovery_codes = self._add_recovery_codes(admin.id)

        revoked_count = await self._revoke_sessions(
            admin.id,
            now,
            keep_session_id=token_hash(current_session_token),
        )

        activation_token = new_token()
        self.db.add(
            AdminAuthChallenge(
                admin_user_id=admin.id,
                challenge_type="mfa_reenroll",
                token_hash=token_hash(activation_token),
                expires_at=now + timedelta(minutes=self.MFA_REENROLL_MINUTES),
            )
        )
        await record_admin_auth_event(
            self.db,
            action="admin.auth.mfa_reenrollment_started",
            target_id=admin.id,
            actor_id=admin.id,
            metadata={"revoked_count": revoked_count},
        )
        await self.db.commit()
        return activation_token, provisioning_uri(secret, admin.email), recovery_codes

    async def confirm_mfa_reenrollment(
        self,
        *,
        admin_user_id: str,
        activation_token: str,
        code: str,
    ) -> None:
        now = datetime.now(UTC)
        challenge = await self._lock_challenge(
            activation_token,
            "mfa_reenroll",
            now,
            error_message="This authenticator setup link is invalid or has expired.",
            status_code=400,
        )
        if challenge.admin_user_id != admin_user_id:
            raise AdminAuthError(
                "This authenticator setup link is invalid or has expired.",
                400,
            )

        admin = await self._lock_admin(admin_user_id)
        if admin.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError("Staff authentication is unavailable.", 409)

        mfa = await self._get_mfa(admin.id, for_update=True)
        if mfa is None:
            raise AdminAuthError("Staff MFA is not available.", 409)

        counter = verify_totp(
            decrypt_mfa_secret(mfa.encrypted_secret),
            code,
            mfa.last_counter,
            now,
        )
        if counter is None:
            challenge.attempts += 1
            if challenge.attempts >= challenge.max_attempts:
                challenge.revoked_at = now
            await record_admin_auth_event(
                self.db,
                action="admin.auth.mfa_reenrollment_failed",
                target_id=admin.id,
                outcome="failure",
                actor_id=admin.id,
                reason="invalid_authenticator_code",
            )
            await self.db.commit()
            raise AdminAuthError("The authenticator code is invalid or already used.", 401)

        challenge.consumed_at = now
        mfa.verified_at = now
        mfa.last_counter = counter
        await record_admin_auth_event(
            self.db,
            action="admin.auth.mfa_reenrollment_completed",
            target_id=admin.id,
            actor_id=admin.id,
        )
        await self.db.commit()

    async def regenerate_recovery_codes(
        self,
        *,
        admin_user_id: str,
        code: str,
    ) -> list[str]:
        now = datetime.now(UTC)
        admin = await self._lock_admin(admin_user_id)
        if admin.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError("Staff authentication is unavailable.", 409)

        mfa = await self._get_mfa(admin.id, for_update=True)
        if mfa is None or mfa.verified_at is None:
            raise AdminAuthError("Staff MFA is not available.", 409)

        counter = verify_totp(
            decrypt_mfa_secret(mfa.encrypted_secret),
            code,
            mfa.last_counter,
            now,
        )
        if counter is None:
            await record_admin_auth_event(
                self.db,
                action="admin.auth.recovery_codes_regeneration_failed",
                target_id=admin.id,
                outcome="failure",
                actor_id=admin.id,
                reason="invalid_authenticator_code",
            )
            await self.db.commit()
            raise AdminAuthError("The authenticator code is invalid or already used.", 401)

        mfa.last_counter = counter
        await self.db.execute(
            delete(AdminRecoveryCode).where(
                AdminRecoveryCode.admin_user_id == admin.id,
                AdminRecoveryCode.used_at.is_(None),
            )
        )
        recovery_codes = self._add_recovery_codes(admin.id)
        await record_admin_auth_event(
            self.db,
            action="admin.auth.recovery_codes_regenerated",
            target_id=admin.id,
            actor_id=admin.id,
        )
        await self.db.commit()
        return recovery_codes

    async def list_sessions(self, *, admin_user_id: str) -> list[AdminSession]:
        now = datetime.now(UTC)
        result = await self.db.execute(
            select(AdminSession)
            .where(
                AdminSession.admin_user_id == admin_user_id,
                AdminSession.expires_at > now,
                AdminSession.revoked_at.is_(None),
            )
            .order_by(AdminSession.created_at.desc(), AdminSession.id.desc())
            .limit(100)
        )
        return list(result.scalars().all())

    async def revoke_admin_session(
        self,
        *,
        admin_user_id: str,
        session_id: str,
        current_session_token: str,
    ) -> bool:
        now = datetime.now(UTC)
        result = await self.db.execute(
            select(AdminSession)
            .where(
                AdminSession.id == session_id,
                AdminSession.admin_user_id == admin_user_id,
            )
            .with_for_update()
        )
        session = result.scalar_one_or_none()
        if session is None:
            raise AdminAuthError("Staff session not found.", 404)

        is_current = session.id == token_hash(current_session_token)
        if session.revoked_at is None:
            session.revoked_at = now
            await record_admin_auth_event(
                self.db,
                action="admin.auth.session_revoked",
                target_id=admin_user_id,
                actor_id=admin_user_id,
                metadata={"current": is_current},
            )
            await self.db.commit()
        return is_current

    async def revoke_other_sessions(
        self,
        *,
        admin_user_id: str,
        current_session_token: str,
    ) -> int:
        now = datetime.now(UTC)
        result = await self.db.execute(
            update(AdminSession)
            .where(
                AdminSession.admin_user_id == admin_user_id,
                AdminSession.revoked_at.is_(None),
                AdminSession.id != token_hash(current_session_token),
            )
            .values(revoked_at=now)
        )
        revoked_count = int(result.rowcount or 0)
        await record_admin_auth_event(
            self.db,
            action="admin.auth.sessions_revoked",
            target_id=admin_user_id,
            actor_id=admin_user_id,
            metadata={"revoked_count": revoked_count},
        )
        await self.db.commit()
        return revoked_count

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
            await record_admin_auth_event(
                self.db,
                action="admin.auth.logout",
                target_id=session.admin_user_id,
                actor_id=session.admin_user_id,
            )
            await self.db.commit()

    async def _create_session(
        self, admin_user_id: str, now: datetime, ip_address: str | None, user_agent: str | None
    ) -> str:
        security_settings = await get_effective_security_settings(self.db)
        raw_token = new_token()
        self.db.add(
            AdminSession(
                id=token_hash(raw_token),
                admin_user_id=admin_user_id,
                expires_at=now + timedelta(
                    hours=security_settings["session_hours"]
                ),
                mfa_verified_at=now,
                ip_address=ip_address[:64] if ip_address else None,
                user_agent=user_agent[:500] if user_agent else None,
            )
        )
        return raw_token

    def _add_recovery_codes(self, admin_user_id: str) -> list[str]:
        recovery_codes: list[str] = []
        for _ in range(self.RECOVERY_CODE_COUNT):
            recovery_code = secrets.token_urlsafe(12)
            recovery_codes.append(recovery_code)
            self.db.add(
                AdminRecoveryCode(
                    admin_user_id=admin_user_id,
                    code_hash=token_hash(recovery_code),
                )
            )
        return recovery_codes

    async def _revoke_sessions(
        self,
        admin_user_id: str,
        now: datetime,
        *,
        keep_session_id: str | None = None,
    ) -> int:
        statement = update(AdminSession).where(
            AdminSession.admin_user_id == admin_user_id,
            AdminSession.revoked_at.is_(None),
        )
        if keep_session_id is not None:
            statement = statement.where(AdminSession.id != keep_session_id)

        result = await self.db.execute(statement.values(revoked_at=now))
        return int(result.rowcount or 0)

    async def _consume_mfa_or_recovery(
        self,
        *,
        admin: AdminUser,
        mfa: AdminMfaCredential,
        code: str | None,
        recovery_code: str | None,
        now: datetime,
    ) -> tuple[int | None, bool]:
        if code is not None:
            counter = verify_totp(
                decrypt_mfa_secret(mfa.encrypted_secret),
                code,
                mfa.last_counter,
                now,
            )
            return counter, counter is not None

        if not recovery_code:
            return None, False

        recovery_result = await self.db.execute(
            select(AdminRecoveryCode)
            .where(
                AdminRecoveryCode.admin_user_id == admin.id,
                AdminRecoveryCode.code_hash == token_hash(recovery_code),
                AdminRecoveryCode.used_at.is_(None),
            )
            .with_for_update()
        )
        recovery = recovery_result.scalar_one_or_none()
        if recovery is None:
            return None, False

        recovery.used_at = now
        return None, True

    async def _lock_credential(self, admin_user_id: str) -> AdminCredential:
        result = await self.db.execute(
            select(AdminCredential)
            .where(AdminCredential.admin_user_id == admin_user_id)
            .with_for_update()
        )
        credential = result.scalar_one_or_none()
        if credential is None:
            raise AdminAuthError("Staff credentials are unavailable.", 409)
        return credential

    async def _record_login_failure(
        self,
        *,
        target_id: str,
        reason: str,
        ip_address: str | None,
        user_agent: str | None,
        target_type: str = "admin_user",
    ) -> None:
        await record_admin_auth_event(
            self.db,
            action="admin.auth.login_failed",
            target_id=target_id,
            outcome="failure",
            actor_type="system",
            target_type=target_type,
            reason=reason,
            metadata={"ip_address": ip_address, "user_agent": user_agent},
        )
        await self.db.commit()

    async def _lock_challenge(
        self,
        raw_token: str,
        challenge_type: str,
        now: datetime,
        *,
        error_message: str = "The authentication challenge is invalid or has expired.",
        status_code: int = 401,
    ) -> AdminAuthChallenge:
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
            raise AdminAuthError(error_message, status_code)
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

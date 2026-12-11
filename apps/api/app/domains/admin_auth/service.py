from __future__ import annotations

from datetime import UTC, datetime

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.domains.admin_auth.auth_models import (
    AdminAuthChallenge,
    AdminCredential,
    AdminMfaCredential,
    AdminRecoveryCode,
    AdminSession,
)
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.repository import AdminUserRepository

_email_adapter = TypeAdapter(EmailStr)


class AdminAuthError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        self.message = message
        self.status_code = status_code
        super().__init__(message)


class AdminUserService:
    """Staff identity lifecycle, separate from customer authentication."""

    def __init__(self, db: AsyncSession):
        self.db = db
        self.repository = AdminUserRepository(db)

    @staticmethod
    def normalize_email(email: str) -> str:
        if not isinstance(email, str) or not email.strip():
            raise AdminAuthError("A valid staff email address is required.")
        try:
            return str(_email_adapter.validate_python(email.strip().casefold())).casefold()
        except ValidationError as exc:
            raise AdminAuthError("A valid staff email address is required.") from exc

    @staticmethod
    def normalize_control_plane_email(email: str) -> str:
        """Normalize a staff email and restrict it to the configured Bagg domain."""
        clean_email = AdminUserService.normalize_email(email)
        domain = clean_email.rsplit("@", maxsplit=1)[1]
        if domain != settings.control_plane_admin_email_domain:
            raise AdminAuthError(
                "Staff email must use the configured Bagg domain.",
                403,
            )
        return clean_email

    @staticmethod
    def _normalize_name(full_name: str) -> str:
        if not isinstance(full_name, str) or not full_name.strip():
            raise AdminAuthError("Staff full name is required.")
        value = full_name.strip()
        if len(value) > 120:
            raise AdminAuthError("Staff full name must be 120 characters or fewer.")
        return value

    async def provision_staff_user(
        self,
        *,
        email: str,
        full_name: str,
        invited_by_admin_id: str | None,
        commit: bool = True,
    ) -> AdminUser:
        """Provision an invitation; public self-registration is not supported.

        The only inviter-less provisioning is the explicit first-staff bootstrap.
        Subsequent invitations must be issued by an active staff principal.

        Protected routes pass ``commit=False`` so provisioning, role
        assignment, the invitation challenge, step-up proof consumption, and
        the route audit event share one transaction.
        """
        clean_email = self.normalize_control_plane_email(email)
        clean_name = self._normalize_name(full_name)

        try:
            if invited_by_admin_id is None:
                # The count check alone is racy: two bootstrap processes could
                # both observe zero staff. Serialize them at the database level.
                await self.repository.lock_first_staff_bootstrap()
                if await self.repository.count() != 0:
                    raise AdminAuthError(
                        "Bootstrap provisioning is disabled after the first staff identity.",
                        403,
                    )
            else:
                inviter = await self.repository.get_active(invited_by_admin_id)
                if inviter is None:
                    raise AdminAuthError(
                        "Only an active staff member can invite another staff member.",
                        403,
                    )

            if await self.repository.get_by_email(clean_email) is not None:
                raise AdminAuthError(
                    "A staff identity already exists for this email address.",
                    409,
                )

            admin_user = AdminUser(
                email=clean_email,
                full_name=clean_name,
                status=AdminUserStatus.INVITED,
                invited_by_admin_id=invited_by_admin_id,
            )
            await self.repository.add(admin_user)
            return await self._persist(admin_user, commit=commit)

        except IntegrityError as exc:
            await self.db.rollback()
            raise AdminAuthError(
                "A staff identity already exists for this email address.",
                409,
            ) from exc
        except Exception:
            await self.db.rollback()
            raise

    async def begin_activation(self, admin_user_id: str) -> AdminUser:
        """Called only after CTRL-AUTH-001 verifies the staff invitation."""
        admin_user = await self._get_locked_admin(admin_user_id)
        if admin_user.status != AdminUserStatus.INVITED:
            raise AdminAuthError("Only invited staff identities can begin activation.", 409)
        admin_user.status = AdminUserStatus.PENDING_ACTIVATION
        await self.db.commit()
        await self.db.refresh(admin_user)
        return admin_user

    async def activate_staff_user(self, admin_user_id: str) -> AdminUser:
        """Called only after staff credentials and required MFA are established."""
        admin_user = await self._get_locked_admin(admin_user_id)
        if admin_user.status != AdminUserStatus.PENDING_ACTIVATION:
            raise AdminAuthError(
                "Only staff identities pending activation can be activated.",
                409,
            )
        mfa_result = await self.db.execute(
            select(AdminMfaCredential).where(
                AdminMfaCredential.admin_user_id == admin_user_id,
                AdminMfaCredential.verified_at.is_not(None),
            )
        )
        if mfa_result.scalar_one_or_none() is None:
            raise AdminAuthError("Staff MFA must be verified before activation.", 409)
        admin_user.status = AdminUserStatus.ACTIVE
        admin_user.activated_at = datetime.now(UTC)
        await self.db.commit()
        await self.db.refresh(admin_user)
        return admin_user

    async def suspend_staff_user(
        self,
        admin_user_id: str,
        *,
        commit: bool = True,
    ) -> AdminUser:
        admin_user = await self._get_locked_admin(admin_user_id)
        if admin_user.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError("Only active staff identities can be suspended.", 409)
        now = datetime.now(UTC)
        admin_user.status = AdminUserStatus.SUSPENDED
        admin_user.suspended_at = now
        await self.db.execute(
            update(AdminSession)
            .where(AdminSession.admin_user_id == admin_user_id, AdminSession.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        return await self._persist(admin_user, commit=commit)

    async def reactivate_staff_user(
        self,
        admin_user_id: str,
        *,
        commit: bool = True,
    ) -> AdminUser:
        admin_user = await self._get_locked_admin(admin_user_id)
        if admin_user.status != AdminUserStatus.SUSPENDED:
            raise AdminAuthError("Only suspended staff identities can be reactivated.", 409)
        admin_user.status = AdminUserStatus.ACTIVE
        return await self._persist(admin_user, commit=commit)

    async def disable_staff_user(
        self,
        admin_user_id: str,
        *,
        commit: bool = True,
    ) -> AdminUser:
        admin_user = await self._get_locked_admin(admin_user_id)
        if admin_user.status == AdminUserStatus.DISABLED:
            raise AdminAuthError("Staff identity is already disabled.", 409)
        now = datetime.now(UTC)
        admin_user.status = AdminUserStatus.DISABLED
        admin_user.disabled_at = now
        await self.db.execute(
            update(AdminSession)
            .where(AdminSession.admin_user_id == admin_user_id, AdminSession.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        return await self._persist(admin_user, commit=commit)

    async def unlock_staff_user(
        self,
        admin_user_id: str,
        *,
        commit: bool = True,
    ) -> AdminUser:
        """Clear a temporary password lock without changing the password."""

        admin_user = await self._get_locked_admin(admin_user_id)
        if admin_user.status not in {AdminUserStatus.ACTIVE, AdminUserStatus.SUSPENDED}:
            raise AdminAuthError("Only an active or suspended staff identity can be unlocked.", 409)

        credential_result = await self.db.execute(
            select(AdminCredential)
            .where(AdminCredential.admin_user_id == admin_user_id)
            .with_for_update()
        )
        credential = credential_result.scalar_one_or_none()
        if credential is None:
            raise AdminAuthError("This staff identity has no password credential yet.", 409)

        credential.failed_attempts = 0
        credential.locked_until = None
        return await self._persist(admin_user, commit=commit)

    async def reset_staff_account(
        self,
        admin_user_id: str,
        *,
        commit: bool = True,
    ) -> AdminUser:
        """Return a staff identity to the invitation state, discarding credentials.

        This is the controlled recovery path for a lost authenticator, lost
        recovery codes, a forgotten password, or an activation window that
        expired while the identity was pending activation.
        """

        admin_user = await self._get_locked_admin(admin_user_id)
        if admin_user.status == AdminUserStatus.DISABLED:
            raise AdminAuthError(
                "Disabled staff identities cannot be reset.",
                409,
            )

        now = datetime.now(UTC)

        await self.db.execute(
            delete(AdminCredential).where(AdminCredential.admin_user_id == admin_user_id)
        )
        await self.db.execute(
            delete(AdminMfaCredential).where(AdminMfaCredential.admin_user_id == admin_user_id)
        )
        await self.db.execute(
            delete(AdminRecoveryCode).where(AdminRecoveryCode.admin_user_id == admin_user_id)
        )
        await self.db.execute(
            update(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_user_id,
                AdminAuthChallenge.consumed_at.is_(None),
                AdminAuthChallenge.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )
        await self.db.execute(
            update(AdminSession)
            .where(
                AdminSession.admin_user_id == admin_user_id,
                AdminSession.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )

        if admin_user.status != AdminUserStatus.INVITED:
            admin_user.status = AdminUserStatus.INVITED

        admin_user.activated_at = None
        admin_user.suspended_at = None
        admin_user.disabled_at = None

        return await self._persist(admin_user, commit=commit)

    async def list_staff(
        self,
        *,
        limit: int = 100,
        offset: int = 0,
        status: str | None = None,
    ) -> list[AdminUser]:
        return await self.repository.list_staff(
            limit=limit,
            offset=offset,
            status=status,
        )

    async def get_active_principal(self, admin_user_id: str) -> AdminUser:
        admin_user = await self.repository.get_active(admin_user_id)
        if admin_user is None:
            raise AdminAuthError("Active staff identity not found.", 401)
        return admin_user

    async def _persist(
        self,
        admin_user: AdminUser,
        *,
        commit: bool,
    ) -> AdminUser:
        """Commit or flush a staff mutation under the caller's transaction.

        Protected routes pass ``commit=False`` so the account change, step-up
        proof consumption, and the route-level audit event commit together.
        """
        if commit:
            await self.db.commit()
        else:
            await self.db.flush()
        await self.db.refresh(admin_user)
        return admin_user

    async def _get_locked_admin(self, admin_user_id: str) -> AdminUser:
        admin_user = await self.repository.get_by_id(admin_user_id, for_update=True)
        if admin_user is None:
            raise AdminAuthError("Staff identity not found.", 404)
        return admin_user

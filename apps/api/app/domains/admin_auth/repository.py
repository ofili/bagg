from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.admin_auth.models import AdminUser, AdminUserStatus

# A fixed PostgreSQL advisory-lock key reserved for first-staff bootstrap.
# Transaction-scoped: released automatically on commit or rollback.
_FIRST_STAFF_BOOTSTRAP_LOCK_KEY = 0x4241474749414D


class AdminUserRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def lock_first_staff_bootstrap(self) -> None:
        """Serialize all inviter-less provisioning attempts across API processes."""
        await self.db.execute(
            text("SELECT pg_advisory_xact_lock(:lock_key)"),
            {"lock_key": _FIRST_STAFF_BOOTSTRAP_LOCK_KEY},
        )

    async def get_by_id(
        self,
        admin_user_id: str,
        *,
        for_update: bool = False,
    ) -> AdminUser | None:
        statement = select(AdminUser).where(AdminUser.id == admin_user_id)
        if for_update:
            statement = statement.with_for_update()
        result = await self.db.execute(statement)
        return result.scalars().first()

    async def get_by_email(
        self,
        email: str,
        *,
        for_update: bool = False,
    ) -> AdminUser | None:
        statement = select(AdminUser).where(AdminUser.email == email)
        if for_update:
            statement = statement.with_for_update()
        result = await self.db.execute(statement)
        return result.scalars().first()

    async def get_active(self, admin_user_id: str) -> AdminUser | None:
        result = await self.db.execute(
            select(AdminUser).where(
                AdminUser.id == admin_user_id,
                AdminUser.status == AdminUserStatus.ACTIVE,
            )
        )
        return result.scalars().first()

    async def count(self) -> int:
        result = await self.db.execute(select(func.count()).select_from(AdminUser))
        return int(result.scalar_one())

    async def list_staff(
        self,
        *,
        limit: int = 100,
        offset: int = 0,
        status: str | None = None,
    ) -> list[AdminUser]:
        statement = select(AdminUser).order_by(
            AdminUser.created_at.desc(),
            AdminUser.id.desc(),
        )

        if status:
            statement = statement.where(AdminUser.status == status)

        statement = statement.limit(limit).offset(offset)
        result = await self.db.execute(statement)
        return list(result.scalars().all())

    async def add(self, admin_user: AdminUser) -> AdminUser:
        self.db.add(admin_user)
        await self.db.flush()
        return admin_user

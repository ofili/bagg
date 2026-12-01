from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.admin_auth.models import AdminUser, AdminUserStatus


class AdminUserRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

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

    async def add(self, admin_user: AdminUser) -> AdminUser:
        self.db.add(admin_user)
        await self.db.flush()
        return admin_user

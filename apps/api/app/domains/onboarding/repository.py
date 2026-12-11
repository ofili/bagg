
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.onboarding.models import OnboardingProgress
from app.domains.workspaces.models import Workspace

BASE_COMPLETED_STEPS = [
    "account_created",
    "workspace_created",
]


class OnboardingRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_by_workspace(
        self,
        workspace_id: str,
    ) -> OnboardingProgress | None:
        result = await self.db.execute(
            select(OnboardingProgress).where(
                OnboardingProgress.workspace_id == workspace_id
            )
        )
        return result.scalars().first()

    async def get_or_create(
        self,
        workspace: Workspace,
    ) -> OnboardingProgress:
        # Lock and refresh the entity itself. The caller may have loaded
        # this Workspace before a concurrent onboarding reset committed.
        locked_workspace = (
            await self.db.execute(
                select(Workspace)
                .where(Workspace.id == workspace.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one()

        progress = await self.get_by_workspace(locked_workspace.id)
        if progress:
            return progress

        now = datetime.now(UTC)
        is_completed = bool(locked_workspace.onboarding_completed)

        completed_steps = list(BASE_COMPLETED_STEPS)
        if is_completed:
            completed_steps.append("business_profile")

        progress = OnboardingProgress(
            workspace_id=locked_workspace.id,
            schema_version=1,
            status="completed" if is_completed else "not_started",
            current_step=None if is_completed else "business_profile",
            completed_steps=completed_steps,
            skipped_steps=[],
            started_at=(
                locked_workspace.created_at or now
                if is_completed
                else None
            ),
            completed_at=(
                locked_workspace.updated_at or now
                if is_completed
                else None
            ),
            last_activity_at=locked_workspace.updated_at or now,
        )

        self.db.add(progress)
        await self.db.flush()
        return progress

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.onboarding.schemas import (
    BusinessProfileUpdate,
    OnboardingProgressResponse,
)
from app.domains.onboarding.service import OnboardingService
from app.domains.workspaces.dependencies import resolve_active_workspace
from app.domains.workspaces.models import Workspace

router = APIRouter(
    prefix="/onboarding",
    tags=["Onboarding"],
)


@router.get(
    "",
    response_model=OnboardingProgressResponse,
)
async def get_onboarding_progress(
    response: Response,
    workspace: Workspace = Depends(resolve_active_workspace),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"

    return await OnboardingService(db).get_progress(workspace)


@router.post(
    "/resume",
    response_model=OnboardingProgressResponse,
)
async def resume_onboarding(
    response: Response,
    workspace: Workspace = Depends(resolve_active_workspace),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"

    return await OnboardingService(db).resume(workspace)


@router.patch(
    "/business-profile",
    response_model=OnboardingProgressResponse,
)
async def complete_business_profile(
    payload: BusinessProfileUpdate,
    response: Response,
    workspace: Workspace = Depends(resolve_active_workspace),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        return await OnboardingService(db).complete_business_profile(
            workspace=workspace,
            payload=payload,
        )

    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
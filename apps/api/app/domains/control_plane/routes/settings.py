from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.domains.admin_auth.security_settings import (
    SecuritySettingsError,
    get_effective_security_settings,
    update_security_settings,
)
from app.domains.admin_auth.step_up import require_step_up
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    platform_settings_manage,
)

router = APIRouter()


def _serialize_control_plane_settings(effective: dict[str, int]) -> dict:
    return {
        "environment": settings.ENVIRONMENT,
        "admin_email_domain": settings.control_plane_admin_email_domain,
        "session_hours": effective["session_hours"],
        "max_password_failures": effective["max_password_failures"],
        "password_lock_minutes": effective["password_lock_minutes"],
        "password_reset_minutes": effective["password_reset_minutes"],
        "owner_recovery_configured": bool(settings.CONTROL_PLANE_OWNER_RECOVERY_TOKEN),
    }


@router.get("/settings")
async def get_control_plane_settings(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(platform_settings_manage),
):
    response.headers["Cache-Control"] = "no-store"
    return _serialize_control_plane_settings(await get_effective_security_settings(db))


class SecuritySettingsUpdateRequest(BaseModel):
    session_hours: int | None = Field(default=None, ge=1, le=168)
    max_password_failures: int | None = Field(default=None, ge=3, le=20)
    password_lock_minutes: int | None = Field(default=None, ge=1, le=1440)
    password_reset_minutes: int | None = Field(default=None, ge=5, le=1440)
    reason: str = Field(min_length=5, max_length=500)

    @model_validator(mode="after")
    def validate_reason(self):
        self.reason = self.reason.strip()
        if len(self.reason) < 5:
            raise ValueError("A meaningful reason is required.")
        return self


@router.patch("/settings")
async def update_control_plane_settings(
    payload: SecuritySettingsUpdateRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(platform_settings_manage),
    step_up: None = Depends(require_step_up("platform.settings.manage"))
):
    response.headers["Cache-Control"] = "no-store"

    changes = payload.model_dump(
        exclude={"reason"},
        exclude_none=True,
    )
    if not changes:
        raise HTTPException(
            status_code=422,
            detail="At least one setting must be provided.",
        )

    try:
        effective = await update_security_settings(
            db,
            changes=changes,
            reason=payload.reason,
            actor_id=context.staff.id,
            correlation_id=context.correlation_id,
        )
        await db.commit()
    except SecuritySettingsError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc
    except Exception:
        await db.rollback()
        raise

    return _serialize_control_plane_settings(effective)

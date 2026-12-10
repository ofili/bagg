from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.control_plane.context import (
    ControlRequestContext,
    get_control_request_context,
)
from app.domains.control_plane.rbac.service import get_staff_access

router = APIRouter()


@router.get("/me")
async def get_control_plane_identity(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(get_control_request_context),
):
    response.headers["Cache-Control"] = "no-store"

    staff = context.staff
    access = await get_staff_access(db, staff.id)

    return {
        "authenticated": True,
        "is_control_plane_admin": True,
        "staff": {
            "id": staff.id,
            "email": staff.email,
            "full_name": staff.full_name,
            "status": staff.status,
        },
        "access": access,
    }
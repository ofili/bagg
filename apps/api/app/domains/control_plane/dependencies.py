"""Control Plane compatibility exports and non-permission dependencies."""

from datetime import date

from fastapi import HTTPException

from app.domains.admin_auth.dependencies import (
    ADMIN_SESSION_COOKIE_NAME,
    get_admin_session_token,
    get_current_admin,
)

# Preserve the independent staff identity compatibility interface.
require_control_plane_admin = get_current_admin


def analytics_filters(
    from_date: date | None,
    to_date: date | None,
    country: str | None,
    plan_code: str | None,
    acquisition_source: str | None,
) -> dict:
    if from_date and to_date and from_date > to_date:
        raise HTTPException(
            status_code=422,
            detail="from_date cannot be later than to_date.",
        )

    return {
        "from_date": from_date,
        "to_date": to_date,
        "country": country,
        "plan_code": plan_code,
        "acquisition_source": acquisition_source,
    }


__all__ = [
    "ADMIN_SESSION_COOKIE_NAME",
    "get_admin_session_token",
    "get_current_admin",
    "require_control_plane_admin",
    "analytics_filters",
]

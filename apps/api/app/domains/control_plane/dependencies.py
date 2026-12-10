"""Non-permission Control Plane dependencies.

Permission dependencies live in ``routes.permission_dependencies`` so each
one is constructed once and shared by every route module.
"""

from datetime import date

from fastapi import HTTPException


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


__all__ = ["analytics_filters"]

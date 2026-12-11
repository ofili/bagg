
from datetime import UTC, datetime

from fastapi import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.domains.admin_auth.auth_models import AdminSession
from app.domains.admin_auth.crypto import token_hash
from app.domains.admin_auth.dependencies import ADMIN_SESSION_COOKIE_NAME


async def set_admin_session_cookie(
    response: Response,
    db: AsyncSession,
    raw_token: str,
) -> None:
    """Set the staff session cookie to expire with its persisted session."""

    session = await db.scalar(
        select(AdminSession).where(
            AdminSession.id == token_hash(raw_token),
            AdminSession.revoked_at.is_(None),
        )
    )

    if session is None:
        raise RuntimeError(
            "Cannot issue a cookie for a missing or revoked staff session."
        )

    remaining_seconds = int(
        (session.expires_at - datetime.now(UTC)).total_seconds()
    )
    max_age = max(0, remaining_seconds)

    response.set_cookie(
        key=ADMIN_SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        secure=settings.is_production,
        samesite="strict",
        max_age=max_age,
        path="/",
    )

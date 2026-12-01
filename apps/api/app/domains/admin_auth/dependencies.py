from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.auth_service import AdminAuthenticationService

ADMIN_SESSION_COOKIE_NAME = "bagg_admin_session"


def get_admin_session_token(request: Request) -> str | None:
    # Deliberately do not accept the customer Bearer token or bagg_session cookie.
    return request.cookies.get(ADMIN_SESSION_COOKIE_NAME)


async def get_current_admin(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    token = get_admin_session_token(request)
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Staff authentication required.")
    admin = await AdminAuthenticationService(db).get_admin_from_session(token)
    if admin is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Staff session is invalid or expired.")
    return admin

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.proxy import get_client_ip
from app.core.rate_limit import enforce_rate_limit
from app.domains.admin_auth.auth_service import AdminAuthenticationService
from app.domains.admin_auth.dependencies import (
    ADMIN_SESSION_COOKIE_NAME,
    get_admin_session_token,
    get_current_admin,
)
from app.domains.admin_auth.schemas import (
    ActivationConfirmRequest,
    AdminActivationStartResponse,
    AdminAuthMessage,
    AdminLoginChallengeResponse,
    AdminLoginMfaRequest,
    AdminLoginRequest,
    AdminPrincipalResponse,
    InvitationAcceptRequest,
)
from app.domains.admin_auth.service import AdminAuthError

router = APIRouter(prefix="/control/v1/auth", tags=["Control Plane Auth"])
COOKIE_SECURE = settings.is_production
COOKIE_MAX_AGE = 8 * 60 * 60


def _raise_auth_error(exc: AdminAuthError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


def _principal(admin) -> AdminPrincipalResponse:
    return AdminPrincipalResponse(id=admin.id, email=admin.email, full_name=admin.full_name, status=admin.status)


@router.post("/invitation/accept", response_model=AdminActivationStartResponse)
async def accept_invitation(
    payload: InvitationAcceptRequest, request: Request, response: Response,
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(action="admin-invitation-accept-ip", identity=get_client_ip(request), limit=10, window_seconds=900)
    try:
        token, uri, email, recovery_codes = await AdminAuthenticationService(db).accept_invitation(token=payload.token, password=payload.password)
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    return AdminActivationStartResponse(activation_token=token, otpauth_uri=uri, email=email, recovery_codes=recovery_codes)


@router.post("/activation/confirm", response_model=AdminPrincipalResponse)
async def confirm_activation(
    payload: ActivationConfirmRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    ip = get_client_ip(request)
    await enforce_rate_limit(action="admin-activation-ip", identity=ip, limit=10, window_seconds=900)
    try:
        token, admin = await AdminAuthenticationService(db).confirm_activation(
            activation_token=payload.activation_token,
            code=payload.code,
            ip_address=ip,
            user_agent=request.headers.get("user-agent"),
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    response.set_cookie(
        key=ADMIN_SESSION_COOKIE_NAME, value=token, httponly=True, secure=COOKIE_SECURE,
        samesite="strict", max_age=COOKIE_MAX_AGE, path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return _principal(admin)


@router.post("/login", response_model=AdminLoginChallengeResponse)
async def login(
    payload: AdminLoginRequest, request: Request, response: Response,
    db: AsyncSession = Depends(get_db),
):
    ip = get_client_ip(request)
    email = str(payload.email).strip().casefold()
    await enforce_rate_limit(action="admin-login-email", identity=email, limit=8, window_seconds=900)
    await enforce_rate_limit(action="admin-login-ip", identity=ip, limit=20, window_seconds=900)
    try:
        challenge = await AdminAuthenticationService(db).begin_login(email=email, password=payload.password)
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    return AdminLoginChallengeResponse(mfa_required=True, challenge_token=challenge)


@router.post("/login/mfa", response_model=AdminPrincipalResponse)
async def login_mfa(
    payload: AdminLoginMfaRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    ip = get_client_ip(request)
    await enforce_rate_limit(action="admin-login-mfa-ip", identity=ip, limit=20, window_seconds=900)
    try:
        token, admin = await AdminAuthenticationService(db).complete_login(
            challenge_token=payload.challenge_token,
            code=payload.code,
            recovery_code=payload.recovery_code,
            ip_address=ip,
            user_agent=request.headers.get("user-agent"),
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    response.set_cookie(
        key=ADMIN_SESSION_COOKIE_NAME, value=token, httponly=True, secure=COOKIE_SECURE,
        samesite="strict", max_age=COOKIE_MAX_AGE, path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return _principal(admin)


@router.get("/me", response_model=AdminPrincipalResponse)
async def me(response: Response, admin=Depends(get_current_admin)):
    response.headers["Cache-Control"] = "no-store"
    return _principal(admin)


@router.post("/logout", response_model=AdminAuthMessage)
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    token = get_admin_session_token(request)
    if token:
        await AdminAuthenticationService(db).revoke_session(token)
    response.delete_cookie(
        key=ADMIN_SESSION_COOKIE_NAME, path="/", httponly=True, secure=COOKIE_SECURE, samesite="strict"
    )
    response.headers["Cache-Control"] = "no-store"
    return AdminAuthMessage(message="Staff session ended.")

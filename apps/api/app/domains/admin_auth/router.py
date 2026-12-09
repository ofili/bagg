from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.proxy import get_client_ip
from app.core.rate_limit import enforce_rate_limit
from app.domains.admin_auth.auth_service import AdminAuthenticationService
from app.domains.admin_auth.crypto import token_hash
from app.domains.admin_auth.dependencies import (
    ADMIN_SESSION_COOKIE_NAME,
    get_admin_session_token,
    get_current_admin,
)
from app.domains.admin_auth.schemas import (
    ActivationConfirmRequest,
    AdminActivationStartResponse,
    AdminAuthMessage,
    AdminForgotPasswordRequest,
    AdminLoginChallengeResponse,
    AdminLoginMfaRequest,
    AdminLoginRequest,
    AdminMfaReenrollConfirmRequest,
    AdminMfaReenrollRequest,
    AdminMfaReenrollStartResponse,
    AdminPasswordChangeRequest,
    AdminPasswordResetRequest,
    AdminPrincipalResponse,
    AdminRecoveryCodesRequest,
    AdminRecoveryCodesResponse,
    AdminSessionListResponse,
    AdminSessionResponse,
    InvitationAcceptRequest,
)
from app.domains.admin_auth.service import AdminAuthError
from app.domains.admin_auth.step_up import router as step_up_router

router = APIRouter(prefix="/control/v1/auth", tags=["Control Plane Auth"])
router.include_router(step_up_router)
COOKIE_SECURE = settings.is_production
COOKIE_MAX_AGE = 8 * 60 * 60


def _raise_auth_error(exc: AdminAuthError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


def _principal(admin) -> AdminPrincipalResponse:
    return AdminPrincipalResponse(id=admin.id, email=admin.email, full_name=admin.full_name, status=admin.status)


def _current_session_token(request: Request) -> str:
    if token := get_admin_session_token(request):
        return token
    else:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Staff authentication required.",
        )


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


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
    _no_store(response)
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
    _no_store(response)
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
        challenge = await AdminAuthenticationService(db).begin_login(
            email=email,
            password=payload.password,
            ip_address=ip,
            user_agent=request.headers.get("user-agent"),
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    _no_store(response)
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
    _no_store(response)
    return _principal(admin)


@router.post(
    "/password/forgot",
    response_model=AdminAuthMessage,
    status_code=status.HTTP_202_ACCEPTED,
)
async def forgot_password(
    payload: AdminForgotPasswordRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    ip = get_client_ip(request)
    email = str(payload.email).strip().casefold()
    await enforce_rate_limit(action="admin-password-forgot-ip", identity=ip, limit=5, window_seconds=900)
    await enforce_rate_limit(action="admin-password-forgot-email", identity=email, limit=3, window_seconds=900)
    await AdminAuthenticationService(db).request_password_reset(email=email)
    _no_store(response)
    return AdminAuthMessage(
        message="If that email belongs to an active staff member, a reset link is on its way."
    )


@router.post("/password/reset", response_model=AdminAuthMessage)
async def reset_password(
    payload: AdminPasswordResetRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(
        action="admin-password-reset-ip",
        identity=get_client_ip(request),
        limit=10,
        window_seconds=900,
    )
    try:
        await AdminAuthenticationService(db).reset_password(
            token=payload.token,
            password=payload.password,
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    _no_store(response)
    return AdminAuthMessage(
        message="Your password has been reset. Sign in with your new password."
    )


@router.post("/password/change", response_model=AdminAuthMessage)
async def change_password(
    payload: AdminPasswordChangeRequest,
    request: Request,
    response: Response,
    admin=Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(
        action="admin-password-change-ip",
        identity=get_client_ip(request),
        limit=10,
        window_seconds=900,
    )
    try:
        await AdminAuthenticationService(db).change_password(
            admin_user_id=admin.id,
            current_session_token=_current_session_token(request),
            current_password=payload.current_password,
            new_password=payload.new_password,
            code=payload.code,
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    _no_store(response)
    return AdminAuthMessage(
        message="Your password has been changed. Other staff sessions were signed out."
    )


@router.post("/mfa/reenroll", response_model=AdminMfaReenrollStartResponse)
async def start_mfa_reenrollment(
    payload: AdminMfaReenrollRequest,
    request: Request,
    response: Response,
    admin=Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(
        action="admin-mfa-reenroll-ip",
        identity=get_client_ip(request),
        limit=10,
        window_seconds=900,
    )
    try:
        token, uri, recovery_codes = await AdminAuthenticationService(db).start_mfa_reenrollment(
            admin_user_id=admin.id,
            current_session_token=_current_session_token(request),
            password=payload.password,
            code=payload.code,
            recovery_code=payload.recovery_code,
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    _no_store(response)
    return AdminMfaReenrollStartResponse(
        activation_token=token,
        otpauth_uri=uri,
        recovery_codes=recovery_codes,
    )


@router.post("/mfa/reenroll/confirm", response_model=AdminAuthMessage)
async def confirm_mfa_reenrollment(
    payload: AdminMfaReenrollConfirmRequest,
    request: Request,
    response: Response,
    admin=Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(
        action="admin-mfa-reenroll-confirm-ip",
        identity=get_client_ip(request),
        limit=10,
        window_seconds=900,
    )
    try:
        await AdminAuthenticationService(db).confirm_mfa_reenrollment(
            admin_user_id=admin.id,
            activation_token=payload.activation_token,
            code=payload.code,
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    _no_store(response)
    return AdminAuthMessage(
        message="Your authenticator has been replaced. Store the new recovery codes securely."
    )


@router.post("/recovery-codes/regenerate", response_model=AdminRecoveryCodesResponse)
async def regenerate_recovery_codes(
    payload: AdminRecoveryCodesRequest,
    request: Request,
    response: Response,
    admin=Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(
        action="admin-recovery-codes-ip",
        identity=get_client_ip(request),
        limit=10,
        window_seconds=900,
    )
    try:
        recovery_codes = await AdminAuthenticationService(db).regenerate_recovery_codes(
            admin_user_id=admin.id,
            code=payload.code,
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)
    _no_store(response)
    return AdminRecoveryCodesResponse(recovery_codes=recovery_codes)


@router.get("/sessions", response_model=AdminSessionListResponse)
async def list_sessions(
    request: Request,
    response: Response,
    admin=Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    current_token = _current_session_token(request)
    sessions = await AdminAuthenticationService(db).list_sessions(admin_user_id=admin.id)
    _no_store(response)
    return AdminSessionListResponse(
        sessions=[
            AdminSessionResponse(
                id=session.id,
                created_at=session.created_at,
                expires_at=session.expires_at,
                last_seen_at=session.last_seen_at,
                ip_address=session.ip_address,
                user_agent=session.user_agent,
                current=session.id == token_hash(current_token),
            )
            for session in sessions
        ]
    )


@router.delete("/sessions/{session_id}", response_model=AdminAuthMessage)
async def revoke_session(
    session_id: str,
    request: Request,
    response: Response,
    admin=Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    try:
        was_current = await AdminAuthenticationService(db).revoke_admin_session(
            admin_user_id=admin.id,
            session_id=session_id,
            current_session_token=_current_session_token(request),
        )
    except AdminAuthError as exc:
        _raise_auth_error(exc)

    if was_current:
        response.delete_cookie(
            key=ADMIN_SESSION_COOKIE_NAME,
            path="/",
            httponly=True,
            secure=COOKIE_SECURE,
            samesite="strict",
        )
    _no_store(response)
    return AdminAuthMessage(
        message="That staff session has been signed out."
        if not was_current
        else "Your current staff session has been signed out."
    )


@router.post("/sessions/revoke-others", response_model=AdminAuthMessage)
async def revoke_other_sessions(
    request: Request,
    response: Response,
    admin=Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    count = await AdminAuthenticationService(db).revoke_other_sessions(
        admin_user_id=admin.id,
        current_session_token=_current_session_token(request),
    )
    _no_store(response)
    return AdminAuthMessage(
        message=(
            "No other staff sessions were active."
            if count == 0
            else f"Signed out {count} other staff session{'s' if count != 1 else ''}."
        )
    )


@router.get("/me", response_model=AdminPrincipalResponse)
async def me(response: Response, admin=Depends(get_current_admin)):
    _no_store(response)
    return _principal(admin)


@router.post("/logout", response_model=AdminAuthMessage)
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    token = get_admin_session_token(request)
    if token:
        await AdminAuthenticationService(db).revoke_session(token)
    response.delete_cookie(
        key=ADMIN_SESSION_COOKIE_NAME, path="/", httponly=True, secure=COOKIE_SECURE, samesite="strict"
    )
    _no_store(response)
    return AdminAuthMessage(message="Staff session ended.")

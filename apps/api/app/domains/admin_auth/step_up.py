from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.proxy import get_client_ip
from app.core.rate_limit import enforce_rate_limit
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.admin_auth.auth_models import (
    AdminAuthChallenge,
    AdminMfaCredential,
    AdminSession,
)
from app.domains.admin_auth.crypto import (
    decrypt_mfa_secret,
    new_token,
    token_hash,
    verify_totp,
)
from app.domains.admin_auth.dependencies import (
    get_admin_session_token,
    get_current_admin,
)
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.service import AdminAuthError
from app.domains.control_plane.context import (
    ControlRequestContext,
    get_control_request_context,
)

STEP_UP_CHALLENGE_TYPE = "step_up_challenge"
STEP_UP_PROOF_TYPE = "step_up_proof"
STEP_UP_CHALLENGE_MINUTES = 5
STEP_UP_PROOF_MINUTES = 3
STEP_UP_MAX_ATTEMPTS = 5

# Server-owned allowlist. A client cannot define a new proof purpose.
STEP_UP_PURPOSES = frozenset(
    {
        "staff.roles.manage",
        "customers.suspend",
        "customers.reinstate",
        "billing.credits.adjust",
        "platform.settings.manage",
        "security.sessions.revoke",
        "security.accounts.suspend",
        "attachments.content.access",
        "attachments.quarantine",
        "attachments.release",
        "attachments.policy.manage",
        "entitlements.grant",
        "entitlements.revoke",
        "workspaces.ownership.transfer",
        "integrations.credentials.rotate",
        "security.accounts.reinstate",
        "security.accounts.disable",
        "staff.accounts.invite",
        "staff.accounts.invitation.resend",
        "staff.accounts.reset",
        "staff.credentials.reset",
        "staff.credentials.unlock",
    }
)

router = APIRouter(prefix="/step-up", tags=["Control Plane Step-up"])


class StepUpStartRequest(BaseModel):
    purpose: str = Field(min_length=1, max_length=120)


class StepUpVerifyRequest(BaseModel):
    purpose: str = Field(min_length=1, max_length=120)
    challenge_token: str = Field(min_length=32, max_length=256)
    code: str = Field(pattern=r"^[0-9]{6}$")


class StepUpChallengeResponse(BaseModel):
    challenge_token: str
    expires_in_seconds: int


class StepUpProofResponse(BaseModel):
    proof: str
    purpose: str
    expires_in_seconds: int


def _purpose(value: str) -> str:
    clean = value.strip() if isinstance(value, str) else ""
    if clean not in STEP_UP_PURPOSES:
        raise AdminAuthError("The requested step-up purpose is not supported.", 400)
    return clean


def _bound_token_hash(raw_token: str, *, session_id: str, purpose: str) -> str:
    # Purpose and session are cryptographically bound without storing either
    # alongside the bearer secret. NUL delimiters prevent ambiguous encoding.
    return token_hash(f"{purpose}\x00{session_id}\x00{raw_token}")


class AdminStepUpService:
    """Purpose- and session-bound staff step-up challenge/proof lifecycle.

    consume_proof deliberately does not commit. A protected command must
    commit proof consumption in the same transaction as its mutation and
    platform audit event.
    """

    def __init__(self, db: AsyncSession):
        self.db = db

    async def _active_session(
        self, *, admin_user_id: str, session_id: str, now: datetime
    ) -> AdminSession:
        """Validate the session without holding its row lock.

        Proof consumption locks the proof row separately. Holding the actor's
        session row until the protected mutation commits can deadlock when
        two staff operators revoke or suspend one another's sessions.

        A session revoked after this validation may allow an already-running
        request to finish, but subsequent requests and proof consumptions will
        fail the active-session check.
        """
        result = await self.db.execute(
            select(AdminSession).where(
                AdminSession.id == session_id,
                AdminSession.admin_user_id == admin_user_id,
                AdminSession.expires_at > now,
                AdminSession.revoked_at.is_(None),
            )
        )
        session = result.scalar_one_or_none()
        if session is None:
            raise AdminAuthError("The staff session is invalid or expired.", 401)
        return session

    async def start_challenge(
        self, *, admin_user: AdminUser, session_id: str, purpose: str
    ) -> str:
        purpose = _purpose(purpose)
        now = datetime.now(UTC)
        await self._active_session(
            admin_user_id=admin_user.id, session_id=session_id, now=now
        )
        if admin_user.status != AdminUserStatus.ACTIVE:
            raise AdminAuthError("Staff authentication is unavailable.", 401)

        mfa = await self.db.scalar(
            select(AdminMfaCredential)
            .where(AdminMfaCredential.admin_user_id == admin_user.id)
            .with_for_update()
        )
        if mfa is None or mfa.verified_at is None:
            raise AdminAuthError("Verified staff MFA is required.", 403)

        raw_challenge = new_token()
        self.db.add(
            AdminAuthChallenge(
                admin_user_id=admin_user.id,
                challenge_type=STEP_UP_CHALLENGE_TYPE,
                token_hash=_bound_token_hash(
                    raw_challenge, session_id=session_id, purpose=purpose
                ),
                max_attempts=STEP_UP_MAX_ATTEMPTS,
                expires_at=now + timedelta(minutes=STEP_UP_CHALLENGE_MINUTES),
            )
        )
        await record_admin_auth_event(
            self.db,
            action="admin.auth.step_up.challenge_issued",
            target_id=admin_user.id,
            actor_id=admin_user.id,
            metadata={"purpose": purpose},
        )
        await self.db.commit()
        return raw_challenge

    async def verify_challenge(
        self,
        *,
        admin_user: AdminUser,
        session_id: str,
        purpose: str,
        challenge_token: str,
        code: str,
    ) -> str:
        purpose = _purpose(purpose)
        now = datetime.now(UTC)
        await self._active_session(
            admin_user_id=admin_user.id, session_id=session_id, now=now
        )

        challenge = await self.db.scalar(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_user.id,
                AdminAuthChallenge.challenge_type == STEP_UP_CHALLENGE_TYPE,
                AdminAuthChallenge.token_hash
                == _bound_token_hash(
                    challenge_token, session_id=session_id, purpose=purpose
                ),
                AdminAuthChallenge.consumed_at.is_(None),
                AdminAuthChallenge.revoked_at.is_(None),
                AdminAuthChallenge.expires_at > now,
            )
            .with_for_update()
        )
        if challenge is None or challenge.attempts >= challenge.max_attempts:
            raise AdminAuthError("The step-up challenge is invalid or expired.", 401)

        mfa = await self.db.scalar(
            select(AdminMfaCredential)
            .where(AdminMfaCredential.admin_user_id == admin_user.id)
            .with_for_update()
        )
        if mfa is None or mfa.verified_at is None:
            raise AdminAuthError("Verified staff MFA is required.", 403)

        counter = verify_totp(
            decrypt_mfa_secret(mfa.encrypted_secret), code, mfa.last_counter, now
        )
        if counter is None:
            challenge.attempts += 1
            if challenge.attempts >= challenge.max_attempts:
                challenge.revoked_at = now
            await record_admin_auth_event(
                self.db,
                action="admin.auth.step_up.failed",
                target_id=admin_user.id,
                actor_id=admin_user.id,
                outcome="failure",
                reason="invalid_or_replayed_authenticator_code",
                metadata={"purpose": purpose},
            )
            await self.db.commit()
            raise AdminAuthError("The authenticator code is invalid or already used.", 401)

        challenge.consumed_at = now
        mfa.last_counter = counter
        raw_proof = new_token()
        self.db.add(
            AdminAuthChallenge(
                admin_user_id=admin_user.id,
                challenge_type=STEP_UP_PROOF_TYPE,
                token_hash=_bound_token_hash(
                    raw_proof, session_id=session_id, purpose=purpose
                ),
                max_attempts=1,
                expires_at=now + timedelta(minutes=STEP_UP_PROOF_MINUTES),
            )
        )
        await record_admin_auth_event(
            self.db,
            action="admin.auth.step_up.verified",
            target_id=admin_user.id,
            actor_id=admin_user.id,
            metadata={"purpose": purpose},
        )
        await self.db.commit()
        return raw_proof

    async def consume_proof(
        self,
        *,
        admin_user_id: str,
        session_id: str,
        purpose: str,
        proof_token: str,
    ) -> None:
        purpose = _purpose(purpose)
        now = datetime.now(UTC)
        await self._active_session(
            admin_user_id=admin_user_id, session_id=session_id, now=now
        )
        proof = await self.db.scalar(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == admin_user_id,
                AdminAuthChallenge.challenge_type == STEP_UP_PROOF_TYPE,
                AdminAuthChallenge.token_hash
                == _bound_token_hash(
                    proof_token, session_id=session_id, purpose=purpose
                ),
                AdminAuthChallenge.consumed_at.is_(None),
                AdminAuthChallenge.revoked_at.is_(None),
                AdminAuthChallenge.expires_at > now,
            )
            .with_for_update()
        )
        if proof is None:
            raise AdminAuthError(
                "A fresh step-up proof for this action is required.", 403
            )

        proof.consumed_at = now
        await record_admin_auth_event(
            self.db,
            action="admin.auth.step_up.proof_consumed",
            target_id=admin_user_id,
            actor_id=admin_user_id,
            metadata={"purpose": purpose},
        )
        await self.db.flush()


def require_step_up(purpose: str) -> Callable:
    """Consume one proof in the same DB transaction as the protected command.

    Use alongside require_permission(...), never as a replacement for RBAC.
    The protected endpoint must not commit before its domain mutation/audit is
    complete; transaction rollback must restore the unconsumed proof.
    """
    clean_purpose = _purpose(purpose)

    async def dependency(
        request: Request,
        db: AsyncSession = Depends(get_db),
        context: ControlRequestContext = Depends(get_control_request_context),
    ) -> ControlRequestContext:
        proof = request.headers.get("X-Admin-Step-Up-Proof")
        session_token = get_admin_session_token(request)
        if not proof or not session_token:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="A fresh step-up proof for this action is required.",
            )
        try:
            await AdminStepUpService(db).consume_proof(
                admin_user_id=context.staff.id,
                session_id=token_hash(session_token),
                purpose=clean_purpose,
                proof_token=proof,
            )
        except AdminAuthError as exc:
            raise HTTPException(
                status_code=exc.status_code, detail=exc.message
            ) from exc
        return context

    return dependency


def _session_id(request: Request) -> str:
    token = get_admin_session_token(request)
    if not token:
        raise HTTPException(status_code=401, detail="Staff authentication required.")
    return token_hash(token)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


@router.post("/start", response_model=StepUpChallengeResponse)
async def start_step_up(
    payload: StepUpStartRequest,
    request: Request,
    response: Response,
    admin: AdminUser = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(
        action="admin-step-up-start-ip",
        identity=get_client_ip(request),
        limit=10,
        window_seconds=900,
    )
    try:
        challenge = await AdminStepUpService(db).start_challenge(
            admin_user=admin,
            session_id=_session_id(request),
            purpose=payload.purpose,
        )
    except AdminAuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    _no_store(response)
    return StepUpChallengeResponse(
        challenge_token=challenge,
        expires_in_seconds=STEP_UP_CHALLENGE_MINUTES * 60,
    )


@router.post("/verify", response_model=StepUpProofResponse)
async def verify_step_up(
    payload: StepUpVerifyRequest,
    request: Request,
    response: Response,
    admin: AdminUser = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    await enforce_rate_limit(
        action="admin-step-up-verify-ip",
        identity=get_client_ip(request),
        limit=10,
        window_seconds=900,
    )
    try:
        proof = await AdminStepUpService(db).verify_challenge(
            admin_user=admin,
            session_id=_session_id(request),
            purpose=payload.purpose,
            challenge_token=payload.challenge_token,
            code=payload.code,
        )
    except AdminAuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    _no_store(response)
    return StepUpProofResponse(
        proof=proof,
        purpose=payload.purpose,
        expires_in_seconds=STEP_UP_PROOF_MINUTES * 60,
    )

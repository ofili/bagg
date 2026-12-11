
import re

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.admin_auth.step_up import require_step_up
from app.domains.billing.models import (
    BillingCheckout,
    CreditLedgerEntry,
    Subscription,
    WebhookEvent,
)
from app.domains.billing.repository import BillingRepository
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    billing_subscriptions_read,
    workspace_billing_adjust,
    workspace_billing_read,
)
from app.domains.control_plane.routes.permission_dependencies import (
    workspace_billing_adjust,
    workspace_billing_adjust_step_up,
)
from app.domains.workspaces.models import Workspace

router = APIRouter(tags=["Control Plane Billing"])


class CreditAdjustmentRequest(BaseModel):
    delta: int = Field(ge=-10000, le=10000)
    reason: str = Field(min_length=5, max_length=500)


_IDEMPOTENCY_KEY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$")


def _normalize_idempotency_key(value: str | None) -> str | None:
    if value is None:
        return None

    clean = value.strip()
    if not _IDEMPOTENCY_KEY_PATTERN.fullmatch(clean):
        raise HTTPException(
            status_code=422,
            detail=(
                "Idempotency-Key must be 8-128 characters and contain only "
                "letters, digits, dot, underscore, colon, or hyphen."
            ),
        )

    return clean


def _credit_adjustment_response(entry: CreditLedgerEntry) -> dict:
    return {
        "workspace_id": entry.workspace_id,
        "entry_id": entry.id,
        "delta": entry.amount,
        "balance_after": entry.balance_after,
    }


@router.get("/billing/overview")
async def get_control_plane_billing_overview(
    response: Response,
    q: str | None = Query(default=None, max_length=120),
    subscription_status: str | None = Query(
        default=None,
        pattern="^(active|past_due|canceled|downgraded)$",
    ),
    checkout_status: str | None = Query(default=None, max_length=24),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(billing_subscriptions_read),
):
    response.headers["Cache-Control"] = "no-store"

    sub_stmt = (
        select(Subscription, Workspace)
        .join(Workspace, Workspace.id == Subscription.workspace_id)
        .order_by(Subscription.updated_at.desc())
        .limit(limit)
    )

    if subscription_status:
        sub_stmt = sub_stmt.where(Subscription.status == subscription_status)

    if q and q.strip():
        pattern = f"%{q.strip()}%"
        sub_stmt = sub_stmt.where(
            or_(
                Workspace.id.ilike(pattern),
                Workspace.business_name.ilike(pattern),
                Subscription.processor_subscription_code.ilike(pattern),
            )
        )

    subscriptions = (await db.execute(sub_stmt)).all()

    co_stmt = (
        select(BillingCheckout, Workspace)
        .join(Workspace, Workspace.id == BillingCheckout.workspace_id)
        .order_by(BillingCheckout.created_at.desc())
        .limit(limit)
    )

    if checkout_status and checkout_status.strip():
        co_stmt = co_stmt.where(
            BillingCheckout.status == checkout_status.strip()
        )

    if q and q.strip():
        pattern = f"%{q.strip()}%"
        co_stmt = co_stmt.where(
            or_(
                Workspace.id.ilike(pattern),
                Workspace.business_name.ilike(pattern),
                BillingCheckout.provider_reference.ilike(pattern),
                BillingCheckout.provider_transaction_id.ilike(pattern),
            )
        )

    checkouts = (await db.execute(co_stmt)).all()

    webhooks = (
        await db.execute(
            select(WebhookEvent)
            .where(
                or_(
                    WebhookEvent.processed.is_(False),
                    WebhookEvent.error_message.is_not(None),
                )
            )
            .order_by(WebhookEvent.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    return {
        "subscriptions": [
            {
                "id": sub.id,
                "workspace_id": sub.workspace_id,
                "business_name": workspace.business_name,
                "tier": sub.tier,
                "status": sub.status,
                "plan_code": sub.plan_code,
                "currency": sub.currency,
                "amount_minor": sub.amount_minor,
                "billing_interval": sub.billing_interval,
                "processor": sub.processor,
                "processor_subscription_code": sub.processor_subscription_code,
                "current_period_end": sub.current_period_end,
                "cancel_at_period_end": sub.cancel_at_period_end,
                "dunning_attempts": sub.dunning_attempts,
                "updated_at": sub.updated_at,
            }
            for sub, workspace in subscriptions
        ],
        "checkouts": [
            {
                "id": checkout.id,
                "workspace_id": checkout.workspace_id,
                "business_name": workspace.business_name,
                "provider": checkout.provider,
                "provider_reference": checkout.provider_reference,
                "provider_transaction_id": checkout.provider_transaction_id,
                "purchase_type": checkout.purchase_type,
                "plan_code": checkout.plan_code,
                "pack_code": checkout.pack_code,
                "currency": checkout.currency,
                "amount_minor": checkout.amount_minor,
                "status": checkout.status,
                "failure_reason": checkout.failure_reason,
                "paid_at": checkout.paid_at,
                "created_at": checkout.created_at,
            }
            for checkout, workspace in checkouts
        ],
        "webhook_issues": [
            {
                "id": webhook.id,
                "processor": webhook.processor,
                "event_type": webhook.event_type,
                "processed": webhook.processed,
                "error_message": webhook.error_message,
                "created_at": webhook.created_at,
            }
            for webhook in webhooks
        ],
    }


@router.get("/workspaces/{workspace_id}/billing")
async def get_workspace_billing(
    workspace_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(workspace_billing_read),
):
    response.headers["Cache-Control"] = "no-store"

    workspace = (
        await db.execute(
            select(Workspace).where(Workspace.id == workspace_id)
        )
    ).scalar_one_or_none()

    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    repo = BillingRepository(db)
    subscription = await repo.get_subscription(workspace_id)
    credit_balance = await repo.get_credit_balance(workspace_id)
    ledger = await repo.list_credit_history(workspace_id, limit=25)

    checkouts = (
        await db.execute(
            select(BillingCheckout)
            .where(BillingCheckout.workspace_id == workspace_id)
            .order_by(BillingCheckout.created_at.desc())
            .limit(25)
        )
    ).scalars().all()

    return {
        "workspace_id": workspace_id,
        "subscription": (
            {
                "id": subscription.id,
                "tier": subscription.tier,
                "status": subscription.status,
                "plan_code": subscription.plan_code,
                "currency": subscription.currency,
                "amount_minor": subscription.amount_minor,
                "billing_interval": subscription.billing_interval,
                "processor": subscription.processor,
                "processor_subscription_code": (
                    subscription.processor_subscription_code
                ),
                "current_period_end": subscription.current_period_end,
                "cancel_at_period_end": subscription.cancel_at_period_end,
                "dunning_attempts": subscription.dunning_attempts,
            }
            if subscription
            else None
        ),
        "credit_balance": credit_balance,
        "credit_ledger": [
            {
                "id": entry.id,
                "amount": entry.amount,
                "balance_after": entry.balance_after,
                "reason": entry.reason,
                "description": entry.description,
                "reference": entry.reference,
                "created_at": entry.created_at,
            }
            for entry in ledger
        ],
        "checkouts": [
            {
                "id": checkout.id,
                "provider": checkout.provider,
                "provider_reference": checkout.provider_reference,
                "provider_transaction_id": checkout.provider_transaction_id,
                "purchase_type": checkout.purchase_type,
                "plan_code": checkout.plan_code,
                "pack_code": checkout.pack_code,
                "currency": checkout.currency,
                "amount_minor": checkout.amount_minor,
                "status": checkout.status,
                "failure_reason": checkout.failure_reason,
                "paid_at": checkout.paid_at,
                "created_at": checkout.created_at,
            }
            for checkout in checkouts
        ],
    }


@router.post(
    "/workspaces/{workspace_id}/credits/adjust",
    dependencies=[
        Depends(require_step_up("billing.credits.adjust")),
    ],
)
@router.post("/workspaces/{workspace_id}/credits/adjust")
async def adjust_workspace_credits(
    workspace_id: str,
    payload: CreditAdjustmentRequest,
    response: Response,
    idempotency_key: str | None = Header(
        default=None,
        alias="Idempotency-Key",
    ),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(workspace_billing_adjust),
    step_up: ControlRequestContext = Depends(
        workspace_billing_adjust_step_up
    ),
):
    response.headers["Cache-Control"] = "no-store"

    if payload.delta == 0:
        raise HTTPException(
            status_code=422,
            detail="Credit adjustment delta cannot be zero.",
        )

    reason_text = payload.reason.strip()
    if len(reason_text) < 5:
        raise HTTPException(
            status_code=422,
            detail="A meaningful reason is required.",
        )

    clean_idempotency_key = _normalize_idempotency_key(idempotency_key)

    repo = BillingRepository(db)
    workspace = await repo.lock_workspace(workspace_id)

    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    def matching_entry(existing: CreditLedgerEntry) -> bool:
        return (
            existing.amount == payload.delta
            and existing.description == reason_text
            and existing.reference == f"adm:{context.staff.id}"
        )

    # Fast path: the idempotent operation has already completed.
    if clean_idempotency_key:
        existing = (
            await db.execute(
                select(CreditLedgerEntry)
                .where(
                    CreditLedgerEntry.workspace_id == workspace_id,
                    CreditLedgerEntry.idempotency_key == clean_idempotency_key,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()

        if existing is not None:
            if not matching_entry(existing):
                raise HTTPException(
                    status_code=409,
                    detail=(
                        "Idempotency-Key was already used with a different "
                        "credit adjustment."
                    ),
                )

            # The step-up dependency has consumed the proof in this session.
            # Commit that consumption before returning a successful replay.
            await db.commit()

            response.headers["Idempotent-Replayed"] = "true"
            return _credit_adjustment_response(existing)

    current_balance = await repo.get_credit_balance(workspace_id)
    new_balance = current_balance + payload.delta

    if new_balance < 0:
        raise HTTPException(
            status_code=409,
            detail="Credit balance cannot drop below zero.",
        )

    entry = CreditLedgerEntry(
        workspace_id=workspace_id,
        amount=payload.delta,
        balance_after=new_balance,
        reason="admin_adjustment",
        description=reason_text,
        reference=f"adm:{context.staff.id}",
        idempotency_key=clean_idempotency_key,
    )

    # Isolate the potentially conflicting ledger insert in a savepoint.
    # If the unique idempotency constraint loses a race, only this savepoint
    # is rolled back. The outer transaction still contains the consumed
    # step-up proof and its audit event.
    try:
        async with db.begin_nested():
            db.add(entry)
            await db.flush()
    except IntegrityError:
        if not clean_idempotency_key:
            raise

        existing = (
            await db.execute(
                select(CreditLedgerEntry).where(
                    CreditLedgerEntry.workspace_id == workspace_id,
                    CreditLedgerEntry.idempotency_key == clean_idempotency_key,
                )
            )
        ).scalar_one_or_none()

        if existing is None or not matching_entry(existing):
            # Do not commit the proof for a failed or conflicting command.
            raise

        # The competing transaction has successfully created the matching
        # ledger entry. Commit this request's proof consumption as well.
        await db.commit()

        response.headers["Idempotent-Replayed"] = "true"
        return _credit_adjustment_response(existing)

    await record_admin_auth_event(
        db,
        action="admin.billing.credits_adjusted",
        target_type="workspace",
        target_id=workspace_id,
        actor_id=context.staff.id,
        reason=reason_text,
        metadata={
            "delta": payload.delta,
            "balance_after": new_balance,
            "entry_id": entry.id,
            "idempotency_key": clean_idempotency_key,
        },
        correlation_id=context.correlation_id,
    )

    # The ledger entry, step-up proof consumption, and audit event commit
    # atomically.
    await db.commit()

    return _credit_adjustment_response(entry)

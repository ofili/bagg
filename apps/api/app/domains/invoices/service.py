from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.dates import business_today
from app.core.deposits import resolve_deposit_configuration
from app.core.errors import BadRequestException, NotFoundException
from app.core.money import calculate_invoice_totals
from app.core.security import generate_share_token, hash_token
from app.domains.sharing.secrets import (
    resolve_share_token,
    store_share_token,
)
from app.domains.activation.service import (
    record_invoice_created,
    record_document_dispatched,
)
from app.domains.audit.service import record_audit_event
from app.domains.billing.service import (
    check_delivery_quota,
    consume_delivery_send,
)
from app.domains.clients.models import Client
from app.domains.documents.delivery import DocumentDeliveryStatus
from app.domains.documents.builders.invoices import build_invoice_document
from app.domains.documents.generation import enqueue_document_generation
from app.domains.invoices.models import Invoice, InvoiceLineItem, InvoiceRevision
from app.domains.invoices.repository import InvoiceRepository
from app.domains.invoices.recall_service import InvoiceRecallService
from app.domains.invoices.schemas import (
    InvoiceCreate,
    InvoiceReviseRequest,
    InvoiceUpdate,
)
from app.domains.lifecycle.service import (
    list_status_events,
    record_document_first_view,
    transition_document,
    transition_payment_claim,
)
from app.domains.payments.models import PaymentClaim
from app.domains.quotes.models import Quote
from app.domains.receipts.service import confirm_payment
from app.domains.reminders.service import (
    resume_invoice_reminders,
    schedule_invoice_reminders,
)
from app.domains.workspaces.models import Workspace
from app.integrations.email import build_invoice_email_payload
from app.integrations.email_outbox import (
    enqueue_email,
    get_active_document_email,
    get_active_document_share_url,
    should_meter_document_send,
    supersede_active_document_emails,
)

def _invoice_audit_snapshot(invoice: Invoice) -> dict:
    """Return an allowlisted snapshot of invoice commercial state."""
    return {
        "status": invoice.status,
        "invoice_number": invoice.invoice_number,
        "version": invoice.version,
        "issuance_generation": invoice.issuance_generation,
        "client_id": invoice.client_id,
        "currency": invoice.currency,
        "issue_date": (invoice.issue_date.isoformat() if invoice.issue_date else None),
        "due_date": (invoice.due_date.isoformat() if invoice.due_date else None),
        "subtotal_minor": invoice.subtotal_minor,
        "discount_minor": invoice.discount_minor,
        "tax_minor": invoice.tax_minor,
        "total_minor": invoice.total_minor,
        "net_payable_minor": invoice.net_payable_minor,
        "amount_paid_minor": invoice.amount_paid_minor,
        "wht_credit_note_number": invoice.wht_credit_note_number,
    }

@dataclass
class SendInvoiceOutcome:
    invoice: Invoice
    client: Client
    email_sent: bool
    email_queued: bool
    recipient_email: Optional[str]
    share_url: str


async def _get_invoice_or_404(
    db: AsyncSession, workspace: Workspace, invoice_id: str
) -> Invoice:
    invoice = await InvoiceRepository(db).get(workspace.id, invoice_id)
    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")
    return invoice


async def _get_claim_or_404(
    db: AsyncSession, invoice: Invoice, claim_id: str
) -> PaymentClaim:
    claim = await InvoiceRepository(db).get_claim(invoice.id, claim_id)
    if claim is None:
        raise NotFoundException(f"Payment claim '{claim_id}' not found")
    return claim


async def _ensure_share_token(
    db: AsyncSession,
    invoice: Invoice,
) -> str:
    if invoice.share_token:
        if not invoice.share_token_hash:
            raise BadRequestException(
                "Invoice share token is missing its authoritative hash."
            )

        await store_share_token(
            db,
            document_type="invoice",
            document_id=invoice.id,
            token=invoice.share_token,
            expected_hash=invoice.share_token_hash,
        )
        return invoice.share_token

    if invoice.share_token_hash:
        token = await resolve_share_token(
            db,
            document_type="invoice",
            document_id=invoice.id,
            expected_hash=invoice.share_token_hash,
        )

        if token is None:
            raise BadRequestException(
                "This invoice has an existing share-token hash but no "
                "recoverable encrypted secret. Explicitly regenerate its "
                "share link before sending or finalizing it."
            )

        invoice.share_token = token
        return token

    raw_token, token_hash = generate_share_token()
    invoice.share_token = raw_token
    invoice.share_token_hash = token_hash

    await store_share_token(
        db,
        document_type="invoice",
        document_id=invoice.id,
        token=raw_token,
        expected_hash=token_hash,
    )

    return raw_token


def _apply_totals(
    invoice: Invoice,
    totals: dict,
    *,
    discount,
    tax_rate,
    wht_rate,
    deposit_pct,
    deposit_config: dict | None = None,
) -> None:
    invoice.subtotal_minor = totals["subtotal_minor"]
    invoice.discount_minor = discount
    invoice.tax_rate_percent = tax_rate
    invoice.tax_minor = totals["tax_minor"]
    invoice.total_minor = totals["total_minor"]
    invoice.wht_rate_percent = wht_rate
    invoice.wht_minor = totals["wht_minor"]
    invoice.net_payable_minor = totals["net_payable_minor"]

    if deposit_config is not None:
        invoice.deposit_mode = deposit_config["deposit_mode"]
        invoice.deposit_percentage = deposit_config["deposit_percentage"]
        invoice.deposit_amount_minor = deposit_config["deposit_amount_minor"]
    else:
        invoice.deposit_percentage = deposit_pct
        invoice.deposit_amount_minor = totals["deposit_amount_minor"]


async def _replace_items(db: AsyncSession, invoice: Invoice, items) -> None:
    repository = InvoiceRepository(db)
    await repository.delete_items(invoice.id)
    repository.add_all(
        [
            InvoiceLineItem(
                invoice_id=invoice.id,
                position=position,
                description=item.description,
                quantity=item.quantity,
                unit_price_minor=item.unit_price_minor,
                total_minor=item.quantity * item.unit_price_minor,
            )
            for position, item in enumerate(items)
        ]
    )


async def list_invoices(
    db: AsyncSession,
    workspace: Workspace,
    *,
    client_id: Optional[str] = None,
    status_filter: Optional[str] = None,
    currency: Optional[str] = None,
    search: Optional[str] = None,
    sort_by: str = "sequence_number",
    sort_order: str = "desc",
    page: int = 1,
    per_page: int = 20,
) -> tuple[list[Invoice], int]:
    return await InvoiceRepository(db).list_page(
        workspace.id,
        client_id=client_id,
        status_filter=status_filter,
        currency=currency,
        search=search,
        sort_by=sort_by,
        sort_order=sort_order,
        page=page,
        per_page=per_page,
    )


async def get_invoice(
    db: AsyncSession, workspace: Workspace, invoice_id: str
) -> Invoice:
    return await _get_invoice_or_404(db, workspace, invoice_id)


async def get_currency_metrics(db: AsyncSession, workspace: Workspace) -> list[dict]:
    repository = InvoiceRepository(db)
    invoices = await repository.list_for_metrics(workspace.id)

    today = business_today(workspace.timezone)
    first_of_month = date(today.year, today.month, 1)
    metrics_by_currency: dict[str, dict] = {}

    outstanding_statuses = {
        "issued",
        "sent",
        "viewed",
        "payment_claimed",
        "partially_paid",
    }

    def empty_metrics(currency: str) -> dict:
        return {
            "currency": currency,
            "outstanding_minor": 0,
            "overdue_minor": 0,
            "paid_this_month_minor": 0,
            "invoices_count": 0,
            "draft_count": 0,
            "issued_count": 0,
            "sent_count": 0,
            "viewed_count": 0,
            "claimed_count": 0,
            "partially_paid_count": 0,
            "paid_count": 0,
            "overdue_count": 0,
            "cancelled_count": 0,
        }

    for inv in invoices:
        metrics_by_currency.setdefault(
            inv.currency,
            empty_metrics(inv.currency),
        )
        metrics = metrics_by_currency[inv.currency]

        metrics["invoices_count"] += 1

        target_payable = (
            inv.net_payable_minor
            if inv.net_payable_minor and inv.net_payable_minor > 0
            else inv.total_minor
        )

        unpaid_balance = max(
            0,
            target_payable - (inv.amount_paid_minor or 0),
        )

        status_count_key = {
            "draft": "draft_count",
            "issued": "issued_count",
            "sent": "sent_count",
            "viewed": "viewed_count",
            "payment_claimed": "claimed_count",
            "partially_paid": "partially_paid_count",
            "paid": "paid_count",
            "cancelled": "cancelled_count",
        }.get(inv.status)

        if status_count_key:
            metrics[status_count_key] += 1

        if inv.status in outstanding_statuses:
            metrics["outstanding_minor"] += unpaid_balance

        is_overdue = (
            inv.status in outstanding_statuses
            and inv.due_date is not None
            and inv.due_date < today
            and unpaid_balance > 0
        )

        if is_overdue:
            metrics["overdue_minor"] += unpaid_balance
            metrics["overdue_count"] += 1

    paid_totals = await repository.get_paid_totals_by_currency_since(
        workspace.id,
        first_of_month,
    )

    for currency, amount_minor in paid_totals.items():
        metrics_by_currency.setdefault(
            currency,
            empty_metrics(currency),
        )
        metrics_by_currency[currency]["paid_this_month_minor"] = amount_minor

    profile_currencies = await repository.list_profile_currencies(workspace.id)

    for currency in profile_currencies:
        metrics_by_currency.setdefault(
            currency,
            empty_metrics(currency),
        )

    if not metrics_by_currency:
        metrics_by_currency["NGN"] = empty_metrics("NGN")

    return list(metrics_by_currency.values())


def _shift_month(value: date, offset: int) -> date:
    month_index = value.year * 12 + value.month - 1 + offset
    return date(month_index // 12, month_index % 12 + 1, 1)


async def get_currency_metrics_history(
    db: AsyncSession,
    workspace: Workspace,
    months: int = 6,
) -> list[dict]:
    repository = InvoiceRepository(db)

    today = business_today(workspace.timezone)
    current_month = date(today.year, today.month, 1)
    start_month = _shift_month(current_month, -(months - 1))
    end_month = _shift_month(current_month, 1)

    collected = await repository.get_collected_totals_by_month(
        workspace.id,
        start_month,
        end_month,
    )
    invoiced = await repository.get_invoiced_totals_by_month(
        workspace.id,
        start_month,
        end_month,
    )
    workspace_currencies = await repository.list_workspace_currencies(workspace.id)
    profile_currencies = await repository.list_profile_currencies(workspace.id)

    currencies = sorted(
        {currency for currency, _ in collected}
        | {currency for currency, _ in invoiced}
        | set(workspace_currencies)
        | set(profile_currencies)
    )
    month_keys = [
        _shift_month(start_month, offset).strftime("%Y-%m") for offset in range(months)
    ]

    return [
        {
            "currency": currency,
            "month": month,
            "invoiced_minor": invoiced.get((currency, month), 0),
            "collected_minor": collected.get((currency, month), 0),
        }
        for currency in currencies
        for month in month_keys
    ]


async def create_invoice(
    db: AsyncSession,
    workspace: Workspace,
    payload: InvoiceCreate,
) -> Invoice:
    repository = InvoiceRepository(db)
    client = await repository.get_client(workspace.id, payload.client_id)

    if not client:
        raise NotFoundException(
            f"Client '{payload.client_id}' not found in this workspace"
        )

    if payload.payment_profile_id:
        profile = await repository.get_payment_profile(
            workspace.id, payload.payment_profile_id
        )
        if profile is None:
            raise NotFoundException("Payment profile not found in this workspace")
        if profile.currency.upper() != payload.currency.upper():
            raise BadRequestException(
                "Payment profile currency must match the invoice currency."
            )

    issue_date = payload.issue_date or business_today(workspace.timezone)
    due_date = payload.due_date

    if not due_date:
        terms_days = client.default_payment_terms_days or 14
        due_date = issue_date + timedelta(days=terms_days)
    if due_date < issue_date:
        raise BadRequestException(
            "Invoice due date cannot be earlier than its issue date."
        )

    totals = calculate_invoice_totals(
        items=[
            {
                "quantity": item.quantity,
                "unit_price_minor": item.unit_price_minor,
            }
            for item in payload.items
        ],
        discount_minor=payload.discount_minor,
        tax_percent=payload.tax_rate_percent,
        wht_percent=payload.wht_rate_percent,
        deposit_percent=0.0,
        deposit_amount_minor=None,
    )

    try:
        deposit_config = resolve_deposit_configuration(
            net_payable_minor=totals["net_payable_minor"],
            supplied_fields=payload.model_fields_set,
            deposit_mode=payload.deposit_mode,
            deposit_percentage=payload.deposit_percentage,
            deposit_amount_minor=payload.deposit_amount_minor,
            is_create=True,
        )
    except ValueError as exc:
        raise BadRequestException(str(exc)) from exc

    raw_token, token_hash = generate_share_token()

    invoice = Invoice(
        workspace_id=workspace.id,
        client_id=client.id,
        # Invoice numbers are allocated only when the invoice is issued.
        invoice_number=None,
        sequence_number=None,
        currency=payload.currency,
        status="draft",
        issue_date=issue_date,
        due_date=due_date,
        subtotal_minor=totals["subtotal_minor"],
        discount_minor=payload.discount_minor,
        tax_rate_percent=payload.tax_rate_percent,
        tax_minor=totals["tax_minor"],
        total_minor=totals["total_minor"],
        wht_rate_percent=payload.wht_rate_percent,
        wht_minor=totals["wht_minor"],
        net_payable_minor=totals["net_payable_minor"],
        deposit_mode=deposit_config["deposit_mode"],
        deposit_percentage=deposit_config["deposit_percentage"],
        deposit_amount_minor=deposit_config["deposit_amount_minor"],
        deposit_due_date=payload.deposit_due_date,
        # Direct invoice checkout remains disabled until freelancer settlement
        # is implemented and independently verified.
        direct_checkout_enabled=False,
        amount_paid_minor=0,
        payment_profile_id=payload.payment_profile_id,
        notes=payload.notes,
        share_token=raw_token,
        share_token_hash=token_hash,
        version=1,
    )

    repository.add(invoice)
    await repository.flush()

    await store_share_token(
        db,
        document_type="invoice",
        document_id=invoice.id,
        token=raw_token,
        expected_hash=token_hash,
    )

    repository.add_all(
        [
            InvoiceLineItem(
                invoice_id=invoice.id,
                position=position,
                description=item.description,
                quantity=item.quantity,
                unit_price_minor=item.unit_price_minor,
                total_minor=item.quantity * item.unit_price_minor,
            )
            for position, item in enumerate(payload.items)
        ]
    )

    await record_invoice_created(
        db,
        workspace,
        invoice,
    )

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=workspace.owner_id,
        action="invoice.created",
        entity_type="invoice",
        entity_id=invoice.id,
        after_state=_invoice_audit_snapshot(invoice),
    )

    await db.commit()
    await repository.refresh(invoice)

    return invoice


async def update_draft_invoice(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
    payload: InvoiceUpdate,
) -> Invoice:
    invoice = await InvoiceRepository(db).get_for_update(workspace.id, invoice_id)
    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")
    if invoice.status != "draft":
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number}' is '{invoice.status}' and cannot be directly modified. "
            "Sent invoices are immutable. Create a revision."
        )

    audit_before = _invoice_audit_snapshot(invoice)

    deposit_fields_supplied = bool(
        payload.model_fields_set
        & {"deposit_mode", "deposit_percentage", "deposit_amount_minor"}
    )

    recalc = (
        payload.items is not None
        or payload.discount_minor is not None
        or payload.tax_rate_percent is not None
        or payload.wht_rate_percent is not None
        or deposit_fields_supplied
    )

    discount = (
        payload.discount_minor
        if payload.discount_minor is not None
        else invoice.discount_minor
    )
    tax_rate = (
        payload.tax_rate_percent
        if payload.tax_rate_percent is not None
        else invoice.tax_rate_percent
    )
    wht_rate = (
        payload.wht_rate_percent
        if payload.wht_rate_percent is not None
        else (invoice.wht_rate_percent or 0.0)
    )

    if payload.items is not None:
        await _replace_items(db, invoice, payload.items)

    if recalc:
        items = payload.items if payload.items is not None else (invoice.items or [])

        totals = calculate_invoice_totals(
            items=[
                {"quantity": it.quantity, "unit_price_minor": it.unit_price_minor}
                for it in items
            ],
            discount_minor=discount,
            tax_percent=tax_rate,
            wht_percent=wht_rate,
            deposit_percent=0.0,
            deposit_amount_minor=None,
        )

        try:
            deposit_config = resolve_deposit_configuration(
                net_payable_minor=totals["net_payable_minor"],
                supplied_fields=payload.model_fields_set,
                deposit_mode=payload.deposit_mode,
                deposit_percentage=payload.deposit_percentage,
                deposit_amount_minor=payload.deposit_amount_minor,
                existing_mode=invoice.deposit_mode,
                existing_percentage=invoice.deposit_percentage,
                existing_amount_minor=invoice.deposit_amount_minor,
            )
        except ValueError as exc:
            raise BadRequestException(str(exc)) from exc

        _apply_totals(
            invoice,
            totals,
            discount=discount,
            tax_rate=tax_rate,
            wht_rate=wht_rate,
            deposit_pct=deposit_config["deposit_percentage"],
            deposit_config=deposit_config,
        )

    if payload.deposit_due_date is not None:
        invoice.deposit_due_date = payload.deposit_due_date

    repository = InvoiceRepository(db)
    if payload.client_id:
        client = await repository.get_client(workspace.id, payload.client_id)
        if client is None:
            raise NotFoundException(
                f"Client '{payload.client_id}' not found in this workspace"
            )
        invoice.client_id = client.id

    effective_issue_date = payload.issue_date or invoice.issue_date
    effective_due_date = payload.due_date or invoice.due_date
    if (
        effective_issue_date
        and effective_due_date
        and effective_due_date < effective_issue_date
    ):
        raise BadRequestException(
            "Invoice due date cannot be earlier than its issue date."
        )

    if payload.issue_date:
        invoice.issue_date = payload.issue_date
    if payload.due_date:
        invoice.due_date = payload.due_date
    if payload.notes is not None:
        invoice.notes = payload.notes

    if "payment_profile_id" in payload.model_fields_set:
        if payload.payment_profile_id is None:
            invoice.payment_profile_id = None
        else:
            profile = await repository.get_payment_profile(
                workspace.id, payload.payment_profile_id
            )
            if profile is None:
                raise NotFoundException("Payment profile not found in this workspace")
            if profile.currency.upper() != invoice.currency.upper():
                raise BadRequestException(
                    "Payment profile currency must match the invoice currency."
                )
            invoice.payment_profile_id = profile.id

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=workspace.owner_id,
        action="invoice.updated",
        entity_type="invoice",
        entity_id=invoice.id,
        before_state=audit_before,
        after_state=_invoice_audit_snapshot(invoice),
    )

    await db.commit()
    await InvoiceRepository(db).refresh(invoice)
    return invoice


async def finalize_invoice(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
) -> tuple[Invoice, Client]:
    invoice = await InvoiceRepository(db).get_for_update(workspace.id, invoice_id)
    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")

    if invoice.status != "draft":
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number or invoice_id}' "
            f"is '{invoice.status}' and cannot be finalized."
        )

    audit_before = _invoice_audit_snapshot(invoice)

    repository = InvoiceRepository(db)
    client = await repository.get_client(workspace.id, invoice.client_id)

    if not client:
        raise NotFoundException(
            f"Client '{invoice.client_id}' not found in this workspace"
        )

    items = await repository.list_items(invoice.id)

    if not items:
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number or invoice_id}' "
            "must have at least one line item."
        )

    if sum(item.total_minor for item in items) <= 0:
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number or invoice_id}' "
            "total must be greater than zero."
        )

    # Serialize invoice-number allocation across all issue operations
    # within this workspace.
    locked_workspace = await repository.get_workspace_for_update(workspace.id)

    if not locked_workspace:
        raise NotFoundException("Workspace not found")

    # Capture payment instructions only once.
    # Reissue must not replace the original instructions.
    if invoice.payment_profile_snapshot is None:
        if invoice.payment_profile_id:
            profile = await repository.get_payment_profile_for_snapshot(
                workspace.id,
                invoice.payment_profile_id,
            )

            if profile is None:
                raise BadRequestException(
                    "The selected payment profile is no longer available. "
                    "Select another payment profile before issuing this invoice."
                )
        else:
            profile = await repository.get_default_payment_profile_for_snapshot(
                workspace.id,
                invoice.currency,
            )

        if profile is not None:
            if profile.currency.upper() != invoice.currency.upper():
                raise BadRequestException(
                    "Payment profile currency must match the invoice currency."
                )

            invoice.payment_profile_snapshot = _build_payment_profile_snapshot(profile)

    # Recheck after acquiring the workspace lock. This protects against
    # duplicate finalization attempts and stale invoice state.
    await InvoiceRepository(db).refresh(invoice)

    if invoice.status != "draft":
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number or invoice_id}' "
            f"is '{invoice.status}' and cannot be finalized."
        )

    issue_date = invoice.issue_date or business_today(workspace.timezone)

    if not invoice.due_date:
        terms_days = client.default_payment_terms_days or 14
        invoice.due_date = issue_date + timedelta(days=terms_days)

    invoice.issue_date = issue_date

    if invoice.invoice_number and invoice.sequence_number is not None:
        # Recall/reissue retains the original permanent document number.
        invoice_number = invoice.invoice_number
        sequence_number = invoice.sequence_number
    else:
        sequence_number = locked_workspace.next_invoice_number
        invoice_number = f"{locked_workspace.invoice_prefix}{sequence_number:04d}"
        locked_workspace.next_invoice_number = sequence_number + 1

    transition_document(
        db,
        document=invoice,
        document_type="invoice",
        to_status="issued",
        actor_type="issuer",
        actor_id=locked_workspace.owner_id,
        source="issuer_finalize",
    )

    invoice.invoice_number = invoice_number
    invoice.sequence_number = sequence_number

    # A finalize is a new issuance boundary. Recall returns the invoice to
    # draft, so re-finalising advances the generation and gives the reminder
    # cadence a fresh idempotency namespace.
    invoice.issuance_generation = (invoice.issuance_generation or 0) + 1

    await _ensure_share_token(db, invoice)

    if invoice.quote_id:
        quote_obj = await repository.get_quote(locked_workspace.id, invoice.quote_id)

        if quote_obj and quote_obj.status == "accepted":
            quote_audit_before = {
                "status": quote_obj.status,
                "invoice_id": quote_obj.invoice_id,
            }

            transition_document(
                db,
                document=quote_obj,
                document_type="quote",
                to_status="converted",
                actor_type="issuer",
                actor_id=locked_workspace.owner_id,
                source="issuer_convert",
                metadata={
                    "invoice_id": invoice.id,
                    "invoice_number": invoice.invoice_number,
                },
            )

            await record_audit_event(
                db,
                workspace_id=workspace.id,
                actor_type="user",
                actor_id=locked_workspace.owner_id,
                action="quote.converted",
                entity_type="quote",
                entity_id=quote_obj.id,
                before_state=quote_audit_before,
                after_state={
                    "status": quote_obj.status,
                    "invoice_id": quote_obj.invoice_id,
                },
                metadata={
                    "invoice_id": invoice.id,
                    "invoice_number": invoice.invoice_number,
                },
            )

    document = build_invoice_document(
        invoice,
        business_name=locked_workspace.business_name,
        business_address=locked_workspace.address,
        business_tax_id=locked_workspace.tax_id,
        business_logo_url=locked_workspace.logo_url,
        client_name=client.name,
        client_email=client.email,
        client_address=client.address,
        client_tax_id=client.tax_id,
    )

    await enqueue_document_generation(
        db,
        document,
        issuance_generation=invoice.issuance_generation,
    )

    await InvoiceRecallService.create_issued_snapshot(db, invoice)

    from app.domains.expenses.repository import ExpenseRepository

    await ExpenseRepository(db).mark_invoiced_by_invoice_id(
        invoice.id,
        datetime.now(timezone.utc),
    )

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=workspace.owner_id,
        action="invoice.issued",
        entity_type="invoice",
        entity_id=invoice.id,
        before_state=audit_before,
        after_state=_invoice_audit_snapshot(invoice),
        metadata={
            "issuance_generation": invoice.issuance_generation,
        },
    )

    await db.commit()
    await InvoiceRepository(db).refresh(invoice)

    return invoice, client


async def send_invoice(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
    *,
    send_email: bool = True,
) -> SendInvoiceOutcome:
    row = await InvoiceRepository(db).get_with_client_for_update(
        workspace.id,
        invoice_id,
    )

    if row is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")

    invoice, client = row

    if invoice.status == "draft":
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number or invoice_id}' is a draft "
            "and cannot be sent. Finalize it first with "
            "POST /invoices/{id}/finalize."
        )

    if invoice.status not in {"issued", "sent", "viewed"}:
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number or invoice_id}' is "
            f"'{invoice.status}' and cannot be sent."
        )

    audit_before = _invoice_audit_snapshot(invoice)

    active_message = None

    if send_email and client.email:
        active_message = await get_active_document_email(
            db,
            message_type="invoice_email",
            aggregate_id=invoice.id,
        )

        if active_message is not None:
            existing_share_url = get_active_document_share_url(active_message)

            existing_token = (
                existing_share_url.rstrip("/").rsplit("/", 1)[-1]
                if existing_share_url
                else None
            )

            if existing_token and hash_token(existing_token) == invoice.share_token_hash:
                # Reuse the exact link already held by the active email.
                invoice.share_token = existing_token
                share_url = existing_share_url
            else:
                # The queued link is missing or no longer matches the
                # persisted hash. Replace the stale message.
                await supersede_active_document_emails(
                    db,
                    message_type="invoice_email",
                    aggregate_id=invoice.id,
                )
                active_message = None

    if active_message is None:
        await _ensure_share_token(db, invoice)
        share_url = f"{settings.WEB_BASE_URL.rstrip('/')}/i/{invoice.share_token}"

    recipient_email = client.email
    email_sent = False
    email_queued = False
    dispatched = False
    is_first_dispatch = invoice.sent_at is None

    if send_email:
        if recipient_email:
            if active_message is None:
                deduct_credit = False

                if await should_meter_document_send(
                    db,
                    message_type="invoice_email",
                    aggregate_id=invoice.id,
                    is_first_dispatch=is_first_dispatch,
                ):
                    deduct_credit = await check_delivery_quota(
                        workspace,
                        db,
                    )

                message = enqueue_email(
                    db,
                    message_type="invoice_email",
                    aggregate_id=invoice.id,
                    payload=build_invoice_email_payload(
                        to_email=recipient_email,
                        invoice_number=invoice.invoice_number,
                        share_url=share_url,
                    ),
                )

                if deduct_credit:
                    await consume_delivery_send(
                        workspace,
                        db,
                        deduct_credit=True,
                        commit=False,
                        reference=message.id,
                    )

            # A previous request already committed the message.
            # Do not deduct another credit or enqueue another email.
            email_queued = True
            dispatched = True
            invoice.email_delivery_status = DocumentDeliveryStatus.QUEUED

        else:
            invoice.email_delivery_status = DocumentDeliveryStatus.NO_EMAIL

    else:
        # Explicit link/WhatsApp hand-off is a dispatch in its own right.
        if is_first_dispatch:
            deduct_credit = await check_delivery_quota(
                workspace,
                db,
            )

            if deduct_credit:
                await consume_delivery_send(
                    workspace,
                    db,
                    deduct_credit=True,
                    commit=False,
                    reference=(
                        f"link_share:{invoice.id}:"
                        f"{invoice.issuance_generation or 0}"
                    ),
                )

        dispatched = True
        invoice.email_delivery_status = DocumentDeliveryStatus.LINK_SHARED

    if dispatched:
        # Explicitly transition an issued invoice to sent.
        # Already-sent and viewed invoices retain their current status.
        if invoice.status == "issued":
            transition_document(
                db,
                document=invoice,
                document_type="invoice",
                to_status="sent",
                actor_type="issuer",
                actor_id=workspace.owner_id,
                source="issuer_send",
            )

        if invoice.sent_at is None:
            invoice.sent_at = datetime.now(timezone.utc)

        await schedule_invoice_reminders(
            invoice,
            db,
            commit=False,
        )

        await record_document_dispatched(
            db,
            workspace,
            document_type="invoice",
            document_id=invoice.id,
            source="issuer_send",
        )

        await record_audit_event(
            db,
            workspace_id=workspace.id,
            actor_type="user",
            actor_id=workspace.owner_id,
            action="invoice.sent",
            entity_type="invoice",
            entity_id=invoice.id,
            before_state=audit_before,
            after_state=_invoice_audit_snapshot(invoice),
            metadata={
                "delivery_channel": "email" if send_email else "link",
                "email_queued": email_queued,
            },
        )

    # Invoice state, credit ledger, reminder cadence and email outbox
    # become visible together or not at all.
    await db.commit()
    await InvoiceRepository(db).refresh(invoice)

    return SendInvoiceOutcome(
        invoice=invoice,
        client=client,
        email_sent=email_sent,
        email_queued=email_queued,
        recipient_email=recipient_email,
        share_url=share_url,
    )


async def regenerate_share_link(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
) -> Invoice:
    invoice = await InvoiceRepository(db).get_for_update(
        workspace.id,
        invoice_id,
    )
    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")

    before_state = _invoice_audit_snapshot(invoice)

    raw_token, token_hash = generate_share_token()
    invoice.share_token = raw_token
    invoice.share_token_hash = token_hash

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=workspace.owner_id,
        action="invoice.share_link_regenerated",
        entity_type="invoice",
        entity_id=invoice.id,
        before_state=before_state,
        after_state=_invoice_audit_snapshot(invoice),
        metadata={
            "previous_link_invalidated": True,
            "new_link_generated": True,
        },
    )

    await db.commit()
    await InvoiceRepository(db).refresh(invoice)
    return invoice


async def revise_invoice(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
    payload: InvoiceReviseRequest,
    *,
    actor_user_id: str,
) -> Invoice:
    invoice = await InvoiceRepository(db).get_for_update(workspace.id, invoice_id)
    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")

    if invoice.status == "draft":
        raise BadRequestException(
            "Draft invoices should be edited directly. Use PATCH /invoices/{id}."
        )

    if invoice.status not in {"issued", "sent", "viewed", "overdue"}:
        raise BadRequestException(
            f"Invoice '{invoice.invoice_number or invoice_id}' cannot be revised "
            f"while it is '{invoice.status}'. Resolve payment or lifecycle state first."
        )

    audit_before = _invoice_audit_snapshot(invoice)

    # Recall and revision remain in one transaction.
    invoice = await InvoiceRecallService.recall(
        db,
        workspace.id,
        invoice.id,
        actor_user_id=actor_user_id,
        reason=payload.reason,
        commit=False,
    )

    # Snapshot the complete previous financial configuration before mutation.
    revision = InvoiceRevision(
        invoice_id=invoice.id,
        version=invoice.version,
        subtotal_minor=invoice.subtotal_minor,
        discount_minor=invoice.discount_minor,
        tax_rate_percent=invoice.tax_rate_percent,
        tax_minor=invoice.tax_minor,
        total_minor=invoice.total_minor,
        wht_rate_percent=invoice.wht_rate_percent or 0.0,
        wht_minor=invoice.wht_minor or 0,
        net_payable_minor=invoice.net_payable_minor or invoice.total_minor,
        deposit_percentage=invoice.deposit_percentage,
        deposit_mode=invoice.deposit_mode or "legacy",
        deposit_amount_minor=invoice.deposit_amount_minor,
        items_snapshot=[
            {
                "position": it.position,
                "description": it.description,
                "quantity": it.quantity,
                "unit_price_minor": it.unit_price_minor,
                "total_minor": it.total_minor,
            }
            for it in (invoice.items or [])
        ],
        revised_reason=payload.reason,
    )
    InvoiceRepository(db).add(revision)

    invoice.version += 1
    invoice.last_revised_at = datetime.now(timezone.utc)

    await _replace_items(db, invoice, payload.items)

    discount = (
        payload.discount_minor
        if payload.discount_minor is not None
        else invoice.discount_minor
    )
    tax_rate = (
        payload.tax_rate_percent
        if payload.tax_rate_percent is not None
        else invoice.tax_rate_percent
    )
    wht_rate = (
        payload.wht_rate_percent
        if payload.wht_rate_percent is not None
        else (invoice.wht_rate_percent or 0.0)
    )

    totals = calculate_invoice_totals(
        items=[
            {
                "quantity": it.quantity,
                "unit_price_minor": it.unit_price_minor,
            }
            for it in payload.items
        ],
        discount_minor=discount,
        tax_percent=tax_rate,
        wht_percent=wht_rate,
        deposit_percent=0.0,
        deposit_amount_minor=None,
    )

    try:
        deposit_config = resolve_deposit_configuration(
            net_payable_minor=totals["net_payable_minor"],
            supplied_fields=payload.model_fields_set,
            deposit_mode=payload.deposit_mode,
            deposit_percentage=payload.deposit_percentage,
            deposit_amount_minor=payload.deposit_amount_minor,
            existing_mode=invoice.deposit_mode,
            existing_percentage=invoice.deposit_percentage,
            existing_amount_minor=invoice.deposit_amount_minor,
        )
    except ValueError as exc:
        raise BadRequestException(str(exc)) from exc

    _apply_totals(
        invoice,
        totals,
        discount=discount,
        tax_rate=tax_rate,
        wht_rate=wht_rate,
        deposit_pct=deposit_config["deposit_percentage"],
        deposit_config=deposit_config,
    )

    if payload.notes is not None:
        invoice.notes = payload.notes

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=actor_user_id,
        action="invoice.revised",
        entity_type="invoice",
        entity_id=invoice.id,
        before_state=audit_before,
        after_state=_invoice_audit_snapshot(invoice),
        metadata={
            "version": invoice.version,
            "reason": payload.reason,
        },
    )

    await db.commit()
    await InvoiceRepository(db).refresh(invoice)
    return invoice


async def list_invoice_revisions(
    db: AsyncSession, workspace: Workspace, invoice_id: str
) -> list[InvoiceRevision]:
    await _get_invoice_or_404(db, workspace, invoice_id)
    return await InvoiceRepository(db).list_revisions(workspace.id, invoice_id)


async def delete_draft_invoice(
    db: AsyncSession, workspace: Workspace, invoice_id: str
) -> None:
    invoice = await InvoiceRepository(db).get_for_update(workspace.id, invoice_id)
    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")
    if invoice.status != "draft":
        raise BadRequestException(
            "Cannot delete an invoice that has been sent or finalized."
        )
    audit_before = _invoice_audit_snapshot(invoice)
    from app.domains.expenses.repository import ExpenseRepository
    await ExpenseRepository(db).release_by_invoice_id(invoice.id)
    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=workspace.owner_id,
        action="invoice.deleted",
        entity_type="invoice",
        entity_id=invoice.id,
        before_state=audit_before,
        after_state={
            "status": "deleted",
            "invoice_number": invoice.invoice_number,
            "version": invoice.version,
        },
    )
    await InvoiceRepository(db).delete(invoice)
    await db.commit()


async def list_invoice_status_events(
    db: AsyncSession, workspace: Workspace, invoice_id: str
):
    await _get_invoice_or_404(db, workspace, invoice_id)
    return await list_status_events(db, workspace.id, "invoice", invoice_id)


async def list_invoice_claims(
    db: AsyncSession, workspace: Workspace, invoice_id: str
) -> list[PaymentClaim]:
    invoice = await _get_invoice_or_404(db, workspace, invoice_id)
    return await InvoiceRepository(db).list_claims(invoice.id)


async def confirm_payment_claim(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
    claim_id: str,
    payload,
    *,
    confirmed_by_user_id: str,
) -> PaymentClaim:
    """
    Confirm a client-submitted payment assertion.

    The actual receipt, invoice balance update, claim transition and
    reviewer attribution are committed in one database transaction.
    """

    repository = InvoiceRepository(db)

    # All financial claim operations serialize on the invoice.
    invoice = await repository.get_for_update(
        workspace.id,
        invoice_id,
    )

    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")

    claim = await repository.get_claim_for_update(
        invoice.id,
        claim_id,
    )

    if claim is None:
        raise NotFoundException(f"Payment claim '{claim_id}' not found")

    if claim.status != "pending":
        raise BadRequestException(
            f"Payment claim '{claim_id}' is already '{claim.status}'"
        )

    confirmed_amount = (
        payload.amount_paid_minor
        if payload and payload.amount_paid_minor is not None
        else claim.amount_minor
    )

    if confirmed_amount <= 0:
        raise BadRequestException("Confirmed payment amount must be greater than zero.")

    if confirmed_amount > claim.amount_minor:
        raise BadRequestException(
            "Confirmed payment cannot exceed the amount submitted "
            "in the payment claim."
        )

    before_audit_state = {
        "claim_status": claim.status,
        "claimed_amount_minor": claim.amount_minor,
        "invoice_status": invoice.status,
        "invoice_amount_paid_minor": invoice.amount_paid_minor or 0,
    }

    # confirm_payment() also enforces the invoice's outstanding balance,
    # creates the receipt and records the invoice status transition.
    await confirm_payment(
        db=db,
        workspace=workspace,
        invoice=invoice,
        amount_paid_minor=confirmed_amount,
        payment_method="bank_transfer",
        reference=claim.reference,
        payment_date=claim.payment_date,
        payment_claim_id=claim.id,
        confirmation_source="issuer_claim_review",
        confirmed_by_user_id=confirmed_by_user_id,
        provider="bank",
    )

    transition_payment_claim(
        db,
        claim=claim,
        workspace_id=workspace.id,
        to_status="confirmed",
        actor_type="issuer",
        actor_id=confirmed_by_user_id,
        source="issuer_claim_confirmed",
        metadata={
            "invoice_id": invoice.id,
            "claimed_amount_minor": claim.amount_minor,
            "confirmed_amount_minor": confirmed_amount,
            "reference": claim.reference,
        },
    )

    claim.confirmed_at = datetime.now(timezone.utc)
    claim.confirmed_amount_minor = confirmed_amount
    claim.confirmed_by_user_id = confirmed_by_user_id

    # The claim is no longer pending. A partial payment resumes reminders
    # in a new cycle; a fully paid invoice remains ineligible.
    await db.flush()

    if invoice.status == "partially_paid":
        await resume_invoice_reminders(
            invoice,
            db,
            commit=False,
        )

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=confirmed_by_user_id,
        action="payment_claim.confirmed",
        entity_type="payment_claim",
        entity_id=claim.id,
        before_state=before_audit_state,
        after_state={
            "claim_status": claim.status,
            "claimed_amount_minor": claim.amount_minor,
            "confirmed_amount_minor": claim.confirmed_amount_minor,
            "invoice_status": invoice.status,
            "invoice_amount_paid_minor": invoice.amount_paid_minor or 0,
        },
        metadata={
            "invoice_id": invoice.id,
            "currency": invoice.currency,
        },
    )

    # Receipt, invoice, claim, reminder jobs and audit event are committed
    # in one transaction.
    await db.commit()
    await repository.refresh(claim)

    return claim


async def reject_payment_claim(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
    claim_id: str,
    payload,
    *,
    rejected_by_user_id: str,
) -> PaymentClaim:
    """
    Reject a pending payment assertion and record the responsible reviewer.
    """

    repository = InvoiceRepository(db)

    invoice = await repository.get_for_update(
        workspace.id,
        invoice_id,
    )

    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")

    claim = await repository.get_claim_for_update(
        invoice.id,
        claim_id,
    )

    if claim is None:
        raise NotFoundException(f"Payment claim '{claim_id}' not found")

    if claim.status != "pending":
        raise BadRequestException(
            f"Payment claim '{claim_id}' is already '{claim.status}'"
        )

    rejection_reason = payload.rejection_reason.strip()

    if not rejection_reason:
        raise BadRequestException("A rejection reason is required.")

    before_audit_state = {
        "claim_status": claim.status,
        "claimed_amount_minor": claim.amount_minor,
        "invoice_status": invoice.status,
        "invoice_amount_paid_minor": invoice.amount_paid_minor or 0,
    }

    transition_payment_claim(
        db,
        claim=claim,
        workspace_id=workspace.id,
        to_status="rejected",
        actor_type="issuer",
        actor_id=rejected_by_user_id,
        source="issuer_claim_rejected",
        metadata={
            "invoice_id": invoice.id,
            "claimed_amount_minor": claim.amount_minor,
            "reference": claim.reference,
            "reason": rejection_reason,
        },
    )

    claim.rejection_reason = rejection_reason
    claim.rejected_at = datetime.now(timezone.utc)
    claim.rejected_by_user_id = rejected_by_user_id

    # Restore the exact status captured when the claim was submitted.
    # Historical claims have no captured status, so use a conservative
    # fallback rather than inventing an overdue lifecycle state.
    previous_status = claim.previous_invoice_status

    if (invoice.amount_paid_minor or 0) > 0:
        restored_status = "partially_paid"
    elif previous_status and previous_status != "payment_claimed":
        restored_status = previous_status
    elif invoice.viewed_at:
        restored_status = "viewed"
    else:
        restored_status = "sent"

    transition_document(
        db,
        document=invoice,
        document_type="invoice",
        to_status=restored_status,
        actor_type="issuer",
        actor_id=rejected_by_user_id,
        source="issuer_claim_rejected",
        metadata={
            "claim_id": claim.id,
            "reason": rejection_reason,
            "reviewer_user_id": rejected_by_user_id,
            "restored_status": restored_status,
        },
    )

    # Make the claim transition visible to the pending-claim guard before
    # attempting to create the next reminder cycle.
    await db.flush()

    await resume_invoice_reminders(
        invoice,
        db,
        commit=False,
    )

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=rejected_by_user_id,
        action="payment_claim.rejected",
        entity_type="payment_claim",
        entity_id=claim.id,
        before_state=before_audit_state,
        after_state={
            "claim_status": claim.status,
            "claimed_amount_minor": claim.amount_minor,
            "invoice_status": invoice.status,
            "invoice_amount_paid_minor": invoice.amount_paid_minor or 0,
        },
        metadata={
            "invoice_id": invoice.id,
            "currency": invoice.currency,
        },
    )

    await db.commit()
    await repository.refresh(claim)

    return claim


async def update_wht_credit_note(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
    payload,
) -> Invoice:
    invoice = await InvoiceRepository(db).get_for_update(
        workspace.id,
        invoice_id,
    )
    if invoice is None:
        raise NotFoundException(f"Invoice '{invoice_id}' not found")

    before_state = _invoice_audit_snapshot(invoice)

    invoice.wht_credit_note_number = payload.wht_credit_note_number.strip()

    await record_audit_event(
        db,
        workspace_id=workspace.id,
        actor_type="user",
        actor_id=workspace.owner_id,
        action="invoice.wht_credit_note_updated",
        entity_type="invoice",
        entity_id=invoice.id,
        before_state=before_state,
        after_state=_invoice_audit_snapshot(invoice),
    )

    await db.commit()
    await InvoiceRepository(db).refresh(invoice)
    return invoice


async def get_invoice_by_quote_id(
    db: AsyncSession, workspace: Workspace, quote_id: str
) -> Optional[Invoice]:
    return await InvoiceRepository(db).get_by_quote(workspace.id, quote_id)


async def create_draft_invoice_from_quote(
    db: AsyncSession,
    workspace: Workspace,
    quote_obj: Quote,
    *,
    commit: bool = False,
) -> Invoice:
    from app.domains.engagements.repository import EngagementRepository

    engagement = await EngagementRepository(db).get_by_quote_id(workspace.id, quote_obj.id)
    raw_token, token_hash = generate_share_token()
    invoice = Invoice(
        workspace_id=workspace.id,
        client_id=quote_obj.client_id,
        invoice_number=None,
        sequence_number=None,
        currency=quote_obj.currency,
        status="draft",
        issue_date=None,
        due_date=None,
        subtotal_minor=quote_obj.subtotal_minor,
        discount_minor=quote_obj.discount_minor,
        tax_rate_percent=quote_obj.tax_rate_percent,
        tax_minor=quote_obj.tax_minor,
        total_minor=quote_obj.total_minor,
        wht_rate_percent=quote_obj.wht_rate_percent,
        wht_minor=quote_obj.wht_minor,
        net_payable_minor=quote_obj.net_payable_minor,
        deposit_mode=quote_obj.deposit_mode or "legacy",
        deposit_percentage=quote_obj.deposit_percentage,
        deposit_amount_minor=quote_obj.deposit_amount_minor,
        deposit_due_date=None,
        direct_checkout_enabled=True,
        amount_paid_minor=0,
        notes=quote_obj.notes,
        share_token=raw_token,
        share_token_hash=token_hash,
        version=1,
        quote_id=quote_obj.id,
        engagement_id=engagement.id if engagement else None,
    )
    repository = InvoiceRepository(db)
    repository.add(invoice)
    await repository.flush()

    await store_share_token(
        db,
        document_type="invoice",
        document_id=invoice.id,
        token=raw_token,
        expected_hash=token_hash,
    )

    repository.add_all(
        [
            InvoiceLineItem(
                invoice_id=invoice.id,
                position=item.position,
                description=item.description,
                quantity=item.quantity,
                unit_price_minor=item.unit_price_minor,
                total_minor=item.total_minor,
            )
            for item in quote_obj.items
        ]
    )

    if commit:
        await db.commit()
        await repository.refresh(invoice)
    return invoice


async def list_invoice_comments(
    db: AsyncSession, workspace: Workspace, invoice_id: str
):
    invoice = await _get_invoice_or_404(db, workspace, invoice_id)
    return await InvoiceRepository(db).list_comments(invoice.id)


async def create_invoice_comment(
    db: AsyncSession, workspace: Workspace, invoice_id: str, payload
):
    from app.domains.sharing.models import InvoiceComment

    repository = InvoiceRepository(db)
    invoice = await _get_invoice_or_404(db, workspace, invoice_id)
    if payload.line_item_id:
        item = await repository.get_line_item(invoice.id, payload.line_item_id)
        if item is None:
            raise BadRequestException("That line item does not belong to this invoice.")

    author_name = (
        payload.author_name.strip()
        if payload.author_name and payload.author_name.strip()
        else (workspace.business_name or "Business")
    )
    message = payload.message.strip()
    if not message:
        raise BadRequestException("A comment message is required.")

    comment = InvoiceComment(
        invoice_id=invoice.id,
        line_item_id=payload.line_item_id,
        author_name=author_name,
        message=message,
        is_from_client=False,
    )
    repository.add(comment)
    await db.commit()
    await repository.refresh(comment)
    return comment


async def recall_invoice(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
    *,
    actor_user_id: str,
    reason: Optional[str] = None,
) -> Invoice:
    return await InvoiceRecallService.recall(
        db,
        workspace.id,
        invoice_id,
        actor_user_id=actor_user_id,
        reason=reason,
    )


from app.domains.invoices.recall_models import InvoiceDocumentVersion


async def list_invoice_document_versions(
    db: AsyncSession,
    workspace: Workspace,
    invoice_id: str,
) -> list[InvoiceDocumentVersion]:
    invoice = await _get_invoice_or_404(db, workspace, invoice_id)
    return await InvoiceRepository(db).list_document_versions(invoice.id)


from app.domains.payments.profile_rules import (
    payment_profile_methods,
)


def _build_payment_profile_snapshot(profile) -> dict:
    try:
        payment_profile_methods(profile)
    except ValueError as exc:
        raise BadRequestException(
            f"Cannot issue invoice with incomplete payment instructions: {exc}"
        ) from exc

    return {
        "id": profile.id,
        "workspace_id": profile.workspace_id,
        "currency": profile.currency,
        "bank_name": profile.bank_name,
        "account_name": profile.account_name,
        "account_number": profile.account_number,
        "routing_number": profile.routing_number,
        "payment_link": profile.payment_link,
        "mobile_money_number": profile.mobile_money_number,
        "instructions": profile.instructions,
        "is_default": profile.is_default,
        "created_at": profile.created_at.isoformat(),
    }


async def view_public_invoice(
    db: AsyncSession,
    token: str,
) -> tuple[Invoice, str | None, Workspace]:
    if not token:
        raise NotFoundException("Invoice not found or invalid link")

    repository = InvoiceRepository(db)

    row = await repository.get_public_for_update(
        token_hash=hash_token(token)
    )

    if row is None:
        raise NotFoundException("Invoice not found or invalid link")

    invoice, client_name, workspace = row

    publicly_accessible_statuses = {
        "issued",
        "sent",
        "viewed",
        "payment_claimed",
        "partially_paid",
        "paid",
    }

    if (
        invoice.status not in publicly_accessible_statuses
        or invoice.voided_at is not None
    ):
        raise NotFoundException("Invoice not found or invalid link")

    # A first successful view is recorded once. Subsequent requests do
    # not repeatedly change the document lifecycle or create notifications.
    first_view_recorded = record_document_first_view(
        db,
        document=invoice,
        document_type="invoice",
        actor_type="client",
        source="client_view",
        record_unchanged_status=True,
    )

    if first_view_recorded:
        if workspace.owner_id:
            from app.domains.notifications.service import NotificationService

            await NotificationService.create_notification(
                db,
                workspace_id=workspace.id,
                recipient_user_id=workspace.owner_id,
                type="invoice_viewed",
                title=f"Invoice {invoice.invoice_number} was viewed",
                body=f"{client_name or 'Client'} opened and viewed the invoice.",
                document_type="invoice",
                document_id=invoice.id,
                document_number=invoice.invoice_number,
                link_url=f"/invoices/{invoice.id}",
                commit=False,
            )

        await db.commit()
        await repository.refresh(invoice)

    return invoice, client_name, workspace

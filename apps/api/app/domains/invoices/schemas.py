from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.money import validate_currency

DepositMode = Literal["none", "percentage", "fixed", "legacy"]
DepositModeInput = Literal["none", "percentage", "fixed"]


class LineItemSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str | None = None
    position: int = 0
    description: str = Field(..., min_length=1)
    quantity: int = Field(default=1, ge=1)
    unit_price_minor: int = Field(default=0, ge=0)
    total_minor: int | None = None


class InvoiceCreate(BaseModel):
    client_id: str
    currency: str = "NGN"
    issue_date: date | None = None
    due_date: date | None = None
    items: list[LineItemSchema] = []
    discount_minor: int = Field(default=0, ge=0)
    tax_rate_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    wht_rate_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    deposit_percentage: float | None = Field(None, ge=0.0, le=100.0)
    deposit_mode: DepositModeInput | None = None
    deposit_amount_minor: int | None = Field(None, ge=0)
    deposit_due_date: date | None = None
    direct_checkout_enabled: bool = False
    notes: str | None = None
    payment_profile_id: str | None = None
    recurring_schedule_id: str | None = None
    recurring_label: str | None = None
    recurring_period_key: str | None = None

    @field_validator("currency")
    @classmethod
    def check_currency(cls, v: str) -> str:
        clean = v.upper().strip()
        if not validate_currency(clean):
            raise ValueError(
                f"Currency '{v}' is not supported. Must be one of NGN, USD, GBP, EUR, GHS, KES, ZAR."
            )
        return clean


class InvoiceUpdate(BaseModel):
    client_id: str | None = None
    issue_date: date | None = None
    due_date: date | None = None
    items: list[LineItemSchema] | None = None
    discount_minor: int | None = Field(None, ge=0)
    tax_rate_percent: float | None = Field(None, ge=0.0, le=100.0)
    wht_rate_percent: float | None = Field(None, ge=0.0, le=100.0)
    deposit_percentage: float | None = Field(None, ge=0.0, le=100.0)
    deposit_mode: DepositModeInput | None = None
    deposit_amount_minor: int | None = Field(None, ge=0)
    deposit_due_date: date | None = None
    direct_checkout_enabled: bool | None = None
    notes: str | None = None
    payment_profile_id: str | None = None


class InvoiceReviseRequest(BaseModel):
    items: list[LineItemSchema]
    discount_minor: int | None = Field(None, ge=0)
    tax_rate_percent: float | None = Field(None, ge=0.0, le=100.0)
    wht_rate_percent: float | None = Field(None, ge=0.0, le=100.0)
    deposit_percentage: float | None = Field(None, ge=0.0, le=100.0)
    deposit_mode: DepositModeInput | None = None
    deposit_amount_minor: int | None = Field(None, ge=0)
    notes: str | None = None
    reason: str | None = "Scope or pricing adjustment"


class WHTCreditNoteUpdate(BaseModel):
    wht_credit_note_number: str = Field(..., min_length=1)


class InvoiceRevisionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    invoice_id: str
    version: int
    subtotal_minor: int
    discount_minor: int
    tax_rate_percent: float
    tax_minor: int
    total_minor: int
    wht_rate_percent: float = 0.0
    wht_minor: int = 0
    net_payable_minor: int = 0
    deposit_percentage: float | None = None
    deposit_mode: DepositMode = "legacy"
    deposit_amount_minor: int | None = None
    items_snapshot: Any
    revised_reason: str | None = None
    created_at: datetime


from app.domains.payments.schemas import PaymentClaimResponse


class InvoiceReceiptSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bagg_reference: str
    receipt_number: str
    amount_paid_minor: int
    balance_remaining_minor: int
    payment_date: date
    payment_method: str
    reference: str | None = None
    confirmation_source: str = "legacy"
    provider: str | None = None
    verification_code: str
    share_token: str | None = None
    created_at: datetime


class DocumentStatusEventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    document_type: str
    document_id: str
    from_status: str | None = None
    to_status: str
    actor_type: str
    actor_id: str | None = None
    source: str
    event_metadata: Any | None = None
    created_at: datetime


class InvoiceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bagg_reference: str
    workspace_id: str
    client_id: str
    client_name: str | None = None
    client_email: str | None = None
    invoice_number: str | None = None
    sequence_number: int | None = None
    quote_id: str | None = None
    currency: str
    status: str
    issue_date: date
    due_date: date | None = None
    items: list[LineItemSchema] = []
    subtotal_minor: int
    discount_minor: int
    tax_rate_percent: float
    tax_minor: int
    total_minor: int
    wht_rate_percent: float = 0.0
    wht_minor: int = 0
    net_payable_minor: int = 0
    wht_credit_note_number: str | None = None
    deposit_percentage: float | None = None
    deposit_mode: DepositMode = "legacy"
    deposit_amount_minor: int | None = None
    deposit_due_date: date | None = None
    amount_paid_minor: int = 0
    remaining_minor: int = 0
    balance_due_minor: int = 0
    direct_checkout_enabled: bool = False
    direct_payment_reference: str | None = None
    payment_processing_at: datetime | None = None
    payment_state: str = "none"
    effective_status: str | None = None
    user_facing_status: str | None = None
    is_overdue: bool = False
    days_overdue: int = 0
    paid_at: datetime | None = None
    payment_profile_id: str | None = None
    notes: str | None = None
    share_token: str | None = None
    sent_at: datetime | None = None
    email_delivery_status: str | None = None
    pdf_url: str | None = None
    version: int = 1
    issuance_generation: int = 0
    last_revised_at: datetime | None = None
    whatsapp_share_url: str | None = None
    comment_count: int = 0
    latest_claim: PaymentClaimResponse | None = None
    latest_receipt: InvoiceReceiptSummary | None = None
    created_at: datetime
    updated_at: datetime


class PublicInvoiceLineItem(BaseModel):
    id: str
    position: int
    description: str
    quantity: int
    unit_price_minor: int
    total_minor: int


class PublicPaymentInstructions(BaseModel):
    bank_name: str | None = None
    account_name: str | None = None
    account_number: str | None = None
    routing_number: str | None = None
    payment_link: str | None = None
    mobile_money_number: str | None = None
    instructions: str | None = None


class PublicInvoiceView(BaseModel):
    id: str
    invoice_number: str
    currency: str
    status: str
    effective_status: str
    issue_date: date
    due_date: date | None = None

    items: list[PublicInvoiceLineItem]
    subtotal_minor: int
    discount_minor: int
    tax_rate_percent: float
    tax_minor: int
    total_minor: int
    wht_rate_percent: float
    wht_minor: int
    net_payable_minor: int
    amount_paid_minor: int
    balance_due_minor: int

    notes: str | None = None
    business_name: str
    business_logo_url: str | None = None
    business_brand_color: str | None = None
    client_name: str | None = None
    viewed_at: datetime | None = None

    payment_instructions: PublicPaymentInstructions | None = None


class InvoiceSendRequest(BaseModel):
    send_email: bool = True


class InvoiceSendResponse(BaseModel):
    invoice: InvoiceResponse
    whatsapp_url: str
    email_sent: bool
    email_queued: bool = False
    recipient_email: str | None = None
    share_url: str
    message: str


class InvoiceDocumentVersionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    invoice_id: str
    document_number: str
    revision_number: int
    issuance_generation: int
    snapshot: Any
    issued_at: datetime
    recalled_at: datetime | None = None
    recalled_by_user_id: str | None = None
    recall_reason: str | None = None


class CurrencyMetricsResponse(BaseModel):
    currency: str
    outstanding_minor: int = 0
    overdue_minor: int = 0
    paid_this_month_minor: int = 0
    invoices_count: int = 0
    draft_count: int = 0
    issued_count: int = 0
    sent_count: int = 0
    viewed_count: int = 0
    claimed_count: int = 0
    partially_paid_count: int = 0
    paid_count: int = 0
    overdue_count: int = 0
    cancelled_count: int = 0


class CurrencyMonthMetricsResponse(BaseModel):
    currency: str
    month: str
    invoiced_minor: int = 0
    collected_minor: int = 0


class InvoiceRecallRequest(BaseModel):
    reason: str | None = Field(None, max_length=1000)

from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ReceiptCreate(BaseModel):
    amount_paid_minor: int = Field(
        ..., gt=0, description="Amount paid in integer minor units (kobo/cents)"
    )
    payment_date: date | None = None
    payment_method: str = Field(
        default="bank_transfer",
        description="bank_transfer, card, mobile_money, cash, manual",
    )
    reference: str | None = None
    payer_name: str | None = None
    notes: str | None = None
    confirm_received: bool = Field(
        default=False,
        description="Issuer explicitly confirms the funds have been received",
    )

    @field_validator("payment_method")
    @classmethod
    def validate_payment_method(cls, value: str) -> str:
        allowed = {"bank_transfer", "card", "mobile_money", "cash", "manual"}
        normalized = value.strip().lower()
        if normalized not in allowed:
            raise ValueError(
                f"payment_method must be one of: {', '.join(sorted(allowed))}"
            )
        return normalized


class ReceiptReversalSummary(BaseModel):
    amount_minor: int
    reversal_type: str
    status: str
    reason: str
    created_at: datetime
    posted_at: datetime | None = None


class ReceiptResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bagg_reference: str
    workspace_id: str
    client_id: str
    client_name: str | None = None
    invoice_id: str
    invoice_number: str
    payment_claim_id: str | None = None
    receipt_number: str
    sequence_number: int
    currency: str
    amount_paid_minor: int
    balance_remaining_minor: int
    payment_date: date
    payment_method: str
    evidence_classification: str = "legacy_unclassified"
    reversals: list["ReceiptReversalResponse"] = Field(default_factory=list)
    reference: str | None = None
    payer_name: str | None = None
    notes: str | None = None
    is_verified: bool
    verified_at: datetime | None = None
    verification_code: str
    confirmation_source: str = "legacy"
    confirmed_by_user_id: str | None = None
    provider: str | None = None
    provider_reference: str | None = None
    share_token: str | None = None
    share_url: str | None = None
    whatsapp_share_url: str | None = None
    created_at: datetime
    updated_at: datetime


class PublicReceiptView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    receipt_number: str
    invoice_number: str
    currency: str
    amount_paid_minor: int
    balance_remaining_minor: int
    payment_date: date
    payment_method: str
    reference: str | None = None
    payer_name: str | None = None
    is_verified: bool
    verified_at: datetime | None = None
    verification_code: str
    confirmation_source: str = "legacy"
    provider: str | None = None
    evidence_classification: str = "legacy_unclassified"
    reversals: list[ReceiptReversalSummary] = Field(default_factory=list)
    notes: str | None = None
    business_name: str
    business_logo_url: str | None = None
    business_brand_color: str | None = None
    client_name: str | None = None
    show_badge: bool = True



class ReceiptReversalCreate(BaseModel):
    amount_minor: int = Field(..., gt=0)
    reversal_type: str
    reason: str = Field(..., min_length=3, max_length=2000)
    idempotency_key: str = Field(..., min_length=8, max_length=128)
    evidence_reference: str | None = Field(None, max_length=255)

    @field_validator("reversal_type")
    @classmethod
    def validate_reversal_type(cls, value: str) -> str:
        normalized = value.strip().lower()
        allowed = {"correction", "refund", "chargeback"}
        if normalized not in allowed:
            raise ValueError(
                f"reversal_type must be one of: {', '.join(sorted(allowed))}"
            )
        return normalized


class ReceiptReversalPost(BaseModel):
    evidence_reference: str | None = Field(None, max_length=255)


class ReceiptReversalResponse(BaseModel):
    id: str
    receipt_id: str
    invoice_id: str
    amount_minor: int
    reversal_type: str
    status: str
    reason: str
    idempotency_key: str
    evidence_reference: str | None = None
    reversed_by_user_id: str | None = None
    created_at: datetime
    posted_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class StatementEntry(BaseModel):
    date: date
    type: str  # 'invoice', 'receipt', or 'reversal'
    reference_number: str
    description: str
    debit_minor: int
    credit_minor: int
    running_balance_minor: int


class ClientStatementResponse(BaseModel):
    client_id: str
    client_name: str
    currency: str
    date_from: date | None = None
    date_to: date | None = None
    opening_balance_minor: int = 0
    entries: list[StatementEntry] = Field(default_factory=list)
    total_invoiced_minor: int = 0
    total_paid_minor: int = 0
    closing_balance_minor: int = 0
    business_name: str
    generated_at: datetime


ReceiptResponse.model_rebuild()
PublicReceiptView.model_rebuild()

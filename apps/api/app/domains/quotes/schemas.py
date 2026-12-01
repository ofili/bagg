from datetime import date, datetime
from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.core.money import validate_currency
from app.domains.quotes.acceptance import CONSENT_TEXT

DepositMode = Literal["none", "percentage", "fixed", "legacy"]
DepositModeInput = Literal["none", "percentage", "fixed"]


class QuoteLineItemCreate(BaseModel):
    description: str = Field(..., min_length=1)
    quantity: int = Field(default=1, ge=1)
    unit_price_minor: int = Field(..., ge=0)


class QuoteLineItemSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    position: int
    description: str
    quantity: int
    unit_price_minor: int
    total_minor: int


class ExpensePolicySchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    reimbursable_categories: list[str] = Field(default_factory=list)
    per_expense_threshold_minor: int | None = Field(default=None, ge=0)
    total_expense_cap_minor: int | None = Field(default=None, ge=0)
    client_approval_required: bool = True


class QuoteCreate(BaseModel):
    client_id: str
    currency: str = "NGN"
    issue_date: date | None = None
    expires_at: date | None = None
    validity_days: int | None = Field(default=14, ge=1, le=365)
    items: list[QuoteLineItemCreate] = Field(..., min_length=1)
    discount_minor: int = Field(default=0, ge=0)
    tax_rate_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    wht_rate_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    deposit_percentage: float | None = Field(default=None, ge=0.0, le=100.0)
    deposit_mode: DepositModeInput | None = None
    deposit_amount_minor: int | None = Field(default=None, ge=0)
    has_expense_policy: bool = False
    expense_policy: ExpensePolicySchema | None = None
    notes: str | None = None

    @field_validator("currency")
    @classmethod
    def check_currency(cls, value: str) -> str:
        normalized = value.strip().upper()
        if not validate_currency(normalized):
            raise ValueError("Unsupported quote currency.")
        return normalized

    @model_validator(mode="after")
    def validate_expense_policy(self):
        if self.has_expense_policy:
            if not self.expense_policy:
                raise ValueError(
                    "An expense policy must be provided when reimbursable "
                    "expenses are enabled."
                )

            categories = self.expense_policy.reimbursable_categories
            if not categories:
                raise ValueError(
                    "Add at least one reimbursable expense category."
                )

        return self


class QuoteUpdate(BaseModel):
    client_id: str | None = None
    currency: str | None = None
    issue_date: date | None = None
    expires_at: date | None = None
    items: list[QuoteLineItemCreate] | None = None
    discount_minor: int | None = Field(default=None, ge=0)
    tax_rate_percent: float | None = Field(default=None, ge=0.0, le=100.0)
    wht_rate_percent: float | None = Field(default=None, ge=0.0, le=100.0)
    deposit_percentage: float | None = Field(default=None, ge=0.0, le=100.0)
    deposit_mode: DepositModeInput | None = None
    deposit_amount_minor: int | None = Field(default=None, ge=0)
    has_expense_policy: bool | None = None
    expense_policy: ExpensePolicySchema | None = None
    notes: str | None = None

    @field_validator("currency")
    @classmethod
    def check_currency(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip().upper()
        if not validate_currency(normalized):
            raise ValueError("Unsupported quote currency.")
        return normalized


class QuoteResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bagg_reference: str
    workspace_id: str
    client_id: str
    client_name: str | None = None
    client_email: str | None = None
    quote_number: str
    sequence_number: int
    version: int = 1
    last_revised_at: datetime | None = None
    currency: str
    status: str
    is_expired: bool = False
    issue_date: date
    expires_at: date
    items: list[QuoteLineItemSchema]
    subtotal_minor: int
    discount_minor: int
    tax_rate_percent: float
    tax_minor: int
    total_minor: int
    wht_rate_percent: float
    wht_minor: int
    net_payable_minor: int
    deposit_percentage: float | None = None
    deposit_mode: DepositMode = "legacy"
    deposit_amount_minor: int | None = None
    has_expense_policy: bool | None = False
    expense_policy: ExpensePolicySchema | None = None
    notes: str | None = None
    share_token: str | None = None
    share_url: str | None = None
    whatsapp_share_url: str | None = None
    sent_at: datetime | None = None
    viewed_at: datetime | None = None
    email_delivery_status: str | None = None
    review_requested_at: datetime | None = None
    review_reason: str | None = None
    comment_count: int = 0
    accepted_at: datetime | None = None
    accepted_by_name: str | None = None
    declined_at: datetime | None = None
    decline_reason: str | None = None
    invoice_id: str | None = None
    invoice_number: str | None = None
    invoice_status: str | None = None
    effective_status: str | None = None
    created_at: datetime
    updated_at: datetime


class QuoteCommentCreate(BaseModel):
    line_item_id: str | None = None
    author_name: str = Field(..., min_length=1, max_length=100)
    message: str = Field(..., min_length=1, max_length=2000)


class QuoteCommentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    quote_id: str
    line_item_id: str | None = None
    author_name: str
    message: str
    is_from_client: bool = True
    created_at: datetime


class PublicQuoteView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    quote_number: str
    version: int = 1
    # Exact wording the client agrees to when accepting. The server stores this text
    # with the acceptance, so what they saw and what is recorded cannot differ.
    acceptance_consent_text: str = CONSENT_TEXT
    last_revised_at: datetime | None = None
    currency: str
    status: str
    is_expired: bool = False
    issue_date: date
    expires_at: date
    items: list[QuoteLineItemSchema]
    subtotal_minor: int
    discount_minor: int
    tax_rate_percent: float
    tax_minor: int
    total_minor: int
    wht_rate_percent: float
    wht_minor: int
    net_payable_minor: int
    deposit_percentage: float | None = None
    deposit_amount_minor: int | None = None
    has_expense_policy: bool | None = False
    expense_policy: ExpensePolicySchema | None = None
    notes: str | None = None
    business_name: str
    business_logo_url: str | None = None
    business_brand_color: str | None = None
    client_name: str | None = None
    viewed_at: datetime | None = None
    review_requested_at: datetime | None = None
    review_reason: str | None = None
    accepted_at: datetime | None = None
    accepted_by_name: str | None = None
    declined_at: datetime | None = None
    decline_reason: str | None = None
    invoice_id: str | None = None
    invoice_number: str | None = None
    invoice_status: str | None = None
    effective_status: str | None = None
    show_badge: bool = True
    comments: list[QuoteCommentResponse] = []


class QuoteAcceptRequest(BaseModel):
    accepted_by_name: str = Field(
        ...,
        min_length=2,
        max_length=100,
        description="Full name of person accepting the quote",
    )
    version: int = Field(
        ...,
        ge=1,
        description="Exact quote version being accepted",
    )
    agreed_to_terms: bool = Field(
        ...,
        description="The client confirmed they have read and agree to the quote's terms",
    )


class AcceptanceRecordResponse(BaseModel):
    """What the issuer can show if an acceptance is ever questioned."""

    quote_id: str
    quote_number: str
    version: int
    accepted_at: datetime
    accepted_by_name: str | None = None
    # False for quotes accepted before evidence capture existed.
    evidence_captured: bool
    ip_address: str | None = None
    user_agent: str | None = None
    consent_text: str | None = None
    consent_version: str | None = None
    terms_hash: str | None = None
    terms_snapshot: dict | None = None
    # Recomputed on request: True if the stored snapshot still matches its hash.
    hash_verified: bool | None = None
    generated_at: datetime


class QuoteReviseRequest(BaseModel):
    client_id: str | None = None
    currency: str | None = None
    issue_date: date | None = None
    expires_at: date | None = None
    items: list[QuoteLineItemCreate] | None = None
    discount_minor: int | None = Field(default=None, ge=0)
    tax_rate_percent: float | None = Field(default=None, ge=0.0, le=100.0)
    wht_rate_percent: float | None = Field(default=None, ge=0.0, le=100.0)
    deposit_percentage: float | None = Field(default=None, ge=0.0, le=100.0)
    deposit_mode: DepositModeInput | None = None
    deposit_amount_minor: int | None = Field(default=None, ge=0)
    has_expense_policy: bool | None = None
    expense_policy: ExpensePolicySchema | None = None
    notes: str | None = None
    reason: str | None = Field(default="Scope or pricing adjustment", max_length=500)

    @field_validator("currency")
    @classmethod
    def check_currency(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip().upper()
        if not validate_currency(normalized):
            raise ValueError("Unsupported quote currency.")
        return normalized


class QuoteDeclineRequest(BaseModel):
    reason: str | None = Field(
        None,
        max_length=500,
        description="Optional feedback note explaining why quote was declined",
    )


class QuoteReviewRequest(BaseModel):
    reason: str | None = Field(None, max_length=1000)


class QuoteSendRequest(BaseModel):
    send_email: bool = False


class QuoteSendResponse(BaseModel):
    id: str
    bagg_reference: str
    quote_number: str
    version: int = 1
    status: str
    share_token: str
    share_url: str
    whatsapp_share_url: str
    sent_at: datetime | None = None
    email_sent: bool = False
    email_queued: bool = False
    recipient_email: str | None = None
    message: str = ""


class QuoteRevisionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    quote_id: str
    version: int

    # Older revision rows may not have captured these fields.
    client_id: str | None = None
    client_name: str | None = None
    currency: str | None = None
    issue_date: date | None = None
    expires_at: date | None = None

    subtotal_minor: int
    discount_minor: int
    tax_rate_percent: float
    tax_minor: int
    total_minor: int
    wht_rate_percent: float
    wht_minor: int
    net_payable_minor: int

    deposit_percentage: float | None = None
    deposit_mode: DepositMode = "legacy"
    deposit_amount_minor: int | None = None
    has_expense_policy: bool | None = False
    expense_policy: ExpensePolicySchema | None = None
    notes: str | None = None

    items_snapshot: list[dict]
    revised_reason: str | None = None
    created_at: datetime

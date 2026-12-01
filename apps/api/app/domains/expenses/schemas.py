from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.money import validate_currency


class ExpenseCreate(BaseModel):
    engagement_id: str
    amount_minor: int = Field(..., gt=0)
    currency: str = "NGN"
    expense_date: date | None = None
    description: str = Field(..., min_length=1, max_length=500)
    category: str | None = Field(default=None, max_length=100)
    billable: bool = True
    milestone_id: str | None = None
    retainer_period: str | None = None
    receipt_filename: str | None = None
    receipt_storage_path: str | None = None
    receipt_content_type: str | None = None
    notes: str | None = None
    # Email the one-time approval link to the client when approval is required.
    send_email: bool = False

    @field_validator("currency")
    @classmethod
    def check_currency(cls, value: str) -> str:
        normalized = value.strip().upper()
        if not validate_currency(normalized):
            raise ValueError("Unsupported expense currency.")
        return normalized


class ExpenseUpdate(BaseModel):
    amount_minor: int | None = Field(default=None, gt=0)
    currency: str | None = None
    expense_date: date | None = None
    description: str | None = Field(default=None, min_length=1, max_length=500)
    category: str | None = Field(default=None, max_length=100)
    billable: bool | None = None
    milestone_id: str | None = None
    retainer_period: str | None = None
    notes: str | None = None

    @field_validator("currency")
    @classmethod
    def check_currency(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip().upper()
        if not validate_currency(normalized):
            raise ValueError("Unsupported expense currency.")
        return normalized


class ExpenseResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bagg_reference: str
    workspace_id: str
    engagement_id: str
    client_id: str
    amount_minor: int
    currency: str
    expense_date: date
    description: str
    category: str | None = None
    billable: bool
    milestone_id: str | None = None
    retainer_period: str | None = None

    receipt_filename: str | None = None
    receipt_download_url: str | None = None

    approval_status: str
    approval_requested_at: datetime | None = None
    approved_at: datetime | None = None
    approved_by_name: str | None = None
    declined_at: datetime | None = None
    decline_reason: str | None = None

    # Returned only when the link is created or regenerated. The raw token is
    # never persisted, so later reads cannot expose it again. Only the URL is
    # returned, not the bare token, to keep the secret out of logs and caches.
    approval_url: str | None = None
    approval_token_expires_at: datetime | None = None
    approval_email_queued: bool = False

    invoicing_status: str
    invoice_id: str | None = None
    invoiced_at: datetime | None = None

    reimbursement_status: str
    reimbursed_at: datetime | None = None

    policy_evaluation: str | None = None  # in_policy, needs_approval, exceeds_cap
    notes: str | None = None
    created_at: datetime
    updated_at: datetime


class ExpenseApprovalRequest(BaseModel):
    approved_by_name: str = Field(..., min_length=1, max_length=255)


class ExpenseDeclineRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=1000)


class PublicExpenseView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bagg_reference: str
    description: str
    category: str | None = None
    amount_minor: int
    currency: str
    expense_date: date
    receipt_filename: str | None = None
    receipt_download_url: str | None = None
    approval_status: str
    approved_at: datetime | None = None
    approved_by_name: str | None = None
    declined_at: datetime | None = None
    decline_reason: str | None = None
    business_name: str
    client_name: str | None = None
    expense_policy_snapshot: dict[str, Any] | None = None
    is_expired: bool = False


class AddExpensesToInvoiceRequest(BaseModel):
    expense_ids: list[str] = Field(..., min_length=1)
    invoice_id: str | None = None
    due_date: date | None = None
    notes: str | None = None


class AddExpensesToInvoiceResponse(BaseModel):
    invoice_id: str
    added_expense_ids: list[str]
    total_added_minor: int
    invoice_total_minor: int

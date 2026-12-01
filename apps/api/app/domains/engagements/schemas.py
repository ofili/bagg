from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class EngagementCreate(BaseModel):
    client_id: str
    title: str = Field(..., min_length=1, max_length=255)
    engagement_type: str = Field(default="one_off")
    currency: str = "NGN"
    quote_id: str | None = None
    start_date: date | None = None
    target_completion_date: date | None = None
    baseline_expense_cap_minor: int | None = Field(default=None, ge=0)
    per_expense_threshold_minor: int | None = Field(default=None, ge=0)
    expense_policy: dict[str, Any] | None = None
    notes: str | None = None


class EngagementResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    bagg_reference: str
    workspace_id: str
    client_id: str
    quote_id: str | None = None
    title: str
    engagement_type: str
    status: str
    currency: str
    start_date: date | None = None
    target_completion_date: date | None = None
    completed_at: datetime | None = None
    commercial_baseline: dict[str, Any] | None = None
    baseline_expense_cap_minor: int | None = None
    effective_expense_cap_minor: int | None = None
    per_expense_threshold_minor: int | None = None
    expense_policy_snapshot: dict[str, Any] | None = None
    notes: str | None = None
    created_at: datetime
    updated_at: datetime


class ScopeChangeCreateRequest(BaseModel):
    expense_id: str | None = None
    title: str | None = Field(default=None, max_length=255)
    description: str | None = None
    delta_amount_minor: int | None = Field(default=None, gt=0)
    # Email the one-time approval link to the client.
    send_email: bool = False


class ScopeChangeResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    workspace_id: str
    engagement_id: str
    client_id: str
    expense_id: str | None = None
    change_type: str
    title: str
    description: str | None = None
    delta_amount_minor: int
    currency: str
    status: str

    # Returned only when the link is created or regenerated. The raw token is
    # never persisted, so later reads cannot expose it again. Only the URL is
    # returned, not the bare token, to keep the secret out of logs and caches.
    approval_url: str | None = None
    approval_token_expires_at: datetime | None = None
    approval_email_queued: bool = False

    accepted_at: datetime | None = None
    accepted_by_name: str | None = None
    declined_at: datetime | None = None
    decline_reason: str | None = None
    created_at: datetime
    updated_at: datetime


class ScopeChangeAcceptRequest(BaseModel):
    accepted_by_name: str = Field(..., min_length=1, max_length=255)


class ScopeChangeDeclineRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=1000)


class EngagementMarginResponse(BaseModel):
    engagement_id: str
    currency: str
    confirmed_received_minor: int
    outstanding_invoiced_minor: int
    billable_costs_minor: int
    non_billable_costs_minor: int
    total_costs_minor: int
    net_margin_minor: int
    baseline_expense_cap_minor: int | None = None
    effective_expense_cap_minor: int | None = None

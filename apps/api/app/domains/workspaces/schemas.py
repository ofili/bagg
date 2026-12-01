
from pydantic import BaseModel, Field, field_validator

from app.core.dates import (
    DEFAULT_WORKSPACE_TIMEZONE,
    validate_timezone_name,
)


class WorkspaceBase(BaseModel):
    name: str = "My Workspace"
    business_name: str = "My Business"
    brand_color: str | None = "#10B981"
    default_currency: str = "NGN"
    country: str = "NG"
    tax_id: str | None = None
    address: str | None = None
    logo_url: str | None = None
    invoice_prefix: str = "INV-"
    quote_prefix: str = "QOT-"
    receipt_prefix: str = "REC-"
    timezone: str = DEFAULT_WORKSPACE_TIMEZONE


@field_validator("timezone")
@classmethod
def validate_workspace_timezone(cls, value: str) -> str:
    return validate_timezone_name(value)


class WorkspaceCreate(WorkspaceBase):
    pass


class WorkspaceUpdate(BaseModel):
    name: str | None = None
    business_name: str | None = None
    brand_color: str | None = None
    default_currency: str | None = None
    country: str | None = None
    tax_id: str | None = None
    address: str | None = None
    logo_url: str | None = None
    invoice_prefix: str | None = None
    quote_prefix: str | None = None
    receipt_prefix: str | None = None
    timezone: str | None = None


    @field_validator("timezone")
    @classmethod
    def validate_workspace_timezone(cls, value: str | None) -> str | None:
        return value if value is None else validate_timezone_name(value)


class WorkspaceOnboardingRequest(BaseModel):
    business_name: str = Field(min_length=1, max_length=200)
    country: str = Field(min_length=2, max_length=5)
    default_currency: str = Field(min_length=3, max_length=3)
    address: str | None = Field(default=None, max_length=500)


class WorkspaceResponse(WorkspaceBase):
    id: str
    owner_id: str
    onboarding_completed: bool = False
    next_invoice_number: int = 1
    next_quote_number: int = 1
    next_receipt_number: int = 1

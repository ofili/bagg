from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


class RoleAssignmentCreate(BaseModel):
    admin_user_id: str = Field(min_length=1, max_length=40)
    role_key: str = Field(min_length=1, max_length=64)
    reason: str = Field(min_length=5, max_length=500)
    scope_type: str = "platform"
    scope_id: str | None = Field(default=None, max_length=64)
    expires_at: datetime | None = None

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 5:
            raise ValueError("A meaningful reason is required.")
        return value


class RoleAssignmentRevoke(BaseModel):
    reason: str = Field(min_length=5, max_length=500)

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 5:
            raise ValueError("A meaningful reason is required.")
        return value


class RoleAssignmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    admin_user_id: str
    role_id: str
    scope_type: str
    scope_id: str | None
    assigned_by_admin_id: str | None
    reason: str
    assigned_at: datetime
    expires_at: datetime | None
    revoked_at: datetime | None
    revoked_by_admin_id: str | None
    revocation_reason: str | None

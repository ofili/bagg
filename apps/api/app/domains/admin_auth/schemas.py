from datetime import datetime

from pydantic import BaseModel, EmailStr, Field, model_validator


class InvitationAcceptRequest(BaseModel):
    token: str = Field(min_length=32, max_length=256)
    password: str = Field(min_length=14, max_length=256)


class ActivationConfirmRequest(BaseModel):
    activation_token: str = Field(min_length=32, max_length=256)
    code: str = Field(pattern=r"^[0-9]{6}$")


class AdminLoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


class AdminLoginMfaRequest(BaseModel):
    challenge_token: str = Field(min_length=32, max_length=256)
    code: str | None = Field(default=None, pattern=r"^[0-9]{6}$")
    recovery_code: str | None = Field(default=None, min_length=12, max_length=40)

    @model_validator(mode="after")
    def require_one_verifier(self):
        if bool(self.code) == bool(self.recovery_code):
            raise ValueError("Provide exactly one authenticator or recovery code.")
        return self


class AdminForgotPasswordRequest(BaseModel):
    email: EmailStr


class AdminPasswordResetRequest(BaseModel):
    token: str = Field(min_length=32, max_length=256)
    password: str = Field(min_length=14, max_length=256)


class AdminPasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=14, max_length=256)
    code: str = Field(pattern=r"^[0-9]{6}$")


class AdminMfaReenrollRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)
    code: str | None = Field(default=None, pattern=r"^[0-9]{6}$")
    recovery_code: str | None = Field(default=None, min_length=12, max_length=40)

    @model_validator(mode="after")
    def require_one_verifier(self):
        if bool(self.code) == bool(self.recovery_code):
            raise ValueError("Provide exactly one authenticator or recovery code.")
        return self


class AdminMfaReenrollConfirmRequest(BaseModel):
    activation_token: str = Field(min_length=32, max_length=256)
    code: str = Field(pattern=r"^[0-9]{6}$")


class AdminRecoveryCodesRequest(BaseModel):
    code: str = Field(pattern=r"^[0-9]{6}$")


class AdminAuthMessage(BaseModel):
    message: str


class AdminActivationStartResponse(BaseModel):
    activation_token: str
    otpauth_uri: str
    email: str
    recovery_codes: list[str]


class AdminMfaReenrollStartResponse(BaseModel):
    activation_token: str
    otpauth_uri: str
    recovery_codes: list[str]


class AdminRecoveryCodesResponse(BaseModel):
    recovery_codes: list[str]


class AdminLoginChallengeResponse(BaseModel):
    mfa_required: bool
    challenge_token: str


class AdminPrincipalResponse(BaseModel):
    id: str
    email: str
    full_name: str
    status: str


class AdminSessionResponse(BaseModel):
    id: str
    created_at: datetime
    expires_at: datetime
    last_seen_at: datetime | None
    ip_address: str | None
    user_agent: str | None
    current: bool


class AdminSessionListResponse(BaseModel):
    sessions: list[AdminSessionResponse]


class StaffAccountResponse(BaseModel):
    id: str
    email: str
    full_name: str
    status: str
    invited_at: datetime
    activated_at: datetime | None
    suspended_at: datetime | None
    disabled_at: datetime | None
    created_at: datetime
    roles: list[str]


class StaffInviteRequest(BaseModel):
    email: EmailStr
    full_name: str = Field(min_length=1, max_length=120)
    role_key: str | None = Field(default=None, min_length=1, max_length=80)
    reason: str | None = Field(default=None, max_length=500)


class StaffAccountActionRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=500)

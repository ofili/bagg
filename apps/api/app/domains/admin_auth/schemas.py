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


class AdminAuthMessage(BaseModel):
    message: str


class AdminActivationStartResponse(BaseModel):
    activation_token: str
    otpauth_uri: str
    email: str
    recovery_codes: list[str]


class AdminLoginChallengeResponse(BaseModel):
    mfa_required: bool
    challenge_token: str


class AdminPrincipalResponse(BaseModel):
    id: str
    email: str
    full_name: str
    status: str

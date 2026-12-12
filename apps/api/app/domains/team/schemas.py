
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field


TeamRole = Literal["admin", "member"]


class TeamInvitationCreate(BaseModel):
    email: EmailStr
    role: TeamRole = "member"


class TeamRoleUpdate(BaseModel):
    role: TeamRole


class TeamInvitationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    email: str
    role: str
    status: str
    expires_at: datetime
    created_at: datetime


class TeamMemberResponse(BaseModel):
    id: str | None
    user_id: str
    email: str
    full_name: str | None
    role: str
    joined_at: datetime
    is_owner: bool = False


class TeamSeatResponse(BaseModel):
    enabled: bool
    limit: int = Field(ge=0)
    active: int = Field(ge=0)
    pending: int = Field(ge=0)
    available: int = Field(ge=0)
    total_used: int = Field(ge=0)


class TeamOverviewResponse(BaseModel):
    workspace_id: str
    seats: TeamSeatResponse
    members: list[TeamMemberResponse]
    invitations: list[TeamInvitationResponse]


class TeamInvitationAcceptedResponse(BaseModel):
    workspace_id: str
    membership_id: str
    role: str
    message: str

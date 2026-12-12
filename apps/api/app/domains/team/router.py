
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.auth.dependencies import require_auth
from app.domains.team.schemas import (
    TeamInvitationAcceptedResponse,
    TeamInvitationCreate,
    TeamOverviewResponse,
    TeamRoleUpdate,
)
from app.domains.team.service import (
    TeamConflictError,
    TeamEntitlementError,
    TeamNotFoundError,
    TeamPermissionError,
    TeamSeatLimitError,
    TeamService,
    TeamValidationError,
)
from app.domains.workspaces.models import Workspace


router = APIRouter(prefix="/team", tags=["Workspace Team"])


def _workspace(auth_data) -> Workspace:
    return auth_data[1]


def _raise_team_error(exc: Exception) -> None:
    if isinstance(exc, TeamNotFoundError):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc

    if isinstance(exc, TeamPermissionError):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc),
        ) from exc

    if isinstance(exc, TeamEntitlementError):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc),
        ) from exc

    if isinstance(exc, TeamSeatLimitError):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc

    if isinstance(exc, TeamConflictError):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc

    if isinstance(exc, TeamValidationError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    raise exc


def _handle_error(exc: Exception):
    if isinstance(exc, (
        TeamNotFoundError,
        TeamPermissionError,
        TeamEntitlementError,
        TeamSeatLimitError,
        TeamConflictError,
        TeamValidationError,
    )):
        _raise_team_error(exc)
    raise exc


@router.get("", response_model=TeamOverviewResponse)
async def get_team(
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        return await TeamService(db).list_team(
            workspace_id=_workspace(auth).id,
            actor=auth[0],
        )
    except Exception as exc:
        _handle_error(exc)


@router.post(
    "/invitations",
    status_code=status.HTTP_201_CREATED,
)
async def invite_team_member(
    payload: TeamInvitationCreate,
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        invitation = await TeamService(db).create_invitation(
            workspace_id=_workspace(auth).id,
            actor=auth[0],
            email=str(payload.email),
            role=payload.role,
        )

        return {
            "id": invitation.id,
            "email": invitation.email,
            "role": invitation.role,
            "status": invitation.status,
            "expires_at": invitation.expires_at,
            "message": "Invitation queued for delivery.",
        }
    except Exception as exc:
        _handle_error(exc)


@router.post("/invitations/{invitation_id}/revoke")
async def revoke_team_invitation(
    invitation_id: str,
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        invitation = await TeamService(db).revoke_invitation(
            workspace_id=_workspace(auth).id,
            invitation_id=invitation_id,
            actor=auth[0],
        )

        return {
            "id": invitation.id,
            "status": invitation.status,
            "message": "Invitation revoked.",
        }
    except Exception as exc:
        _handle_error(exc)


@router.post(
    "/invitations/accept",
    response_model=TeamInvitationAcceptedResponse,
)
async def accept_team_invitation(
    payload: dict,
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    token = payload.get("token")

    if not isinstance(token, str):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invitation token is required.",
        )

    try:
        workspace, membership = await TeamService(db).accept_invitation(
            actor=auth[0],
            token=token,
        )

        return TeamInvitationAcceptedResponse(
            workspace_id=workspace.id,
            membership_id=membership.id,
            role=membership.role,
            message="You have joined the workspace.",
        )
    except Exception as exc:
        _handle_error(exc)


@router.delete(
    "/members/{membership_id}",
    status_code=status.HTTP_200_OK,
)
async def remove_team_member(
    membership_id: str,
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        membership = await TeamService(db).remove_member(
            workspace_id=_workspace(auth).id,
            membership_id=membership_id,
            actor=auth[0],
        )

        return {
            "id": membership.id,
            "status": membership.status,
            "message": "Team member removed.",
        }
    except Exception as exc:
        _handle_error(exc)


@router.patch("/members/{membership_id}/role")
async def update_team_member_role(
    membership_id: str,
    payload: TeamRoleUpdate,
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        membership = await TeamService(db).change_member_role(
            workspace_id=_workspace(auth).id,
            membership_id=membership_id,
            actor=auth[0],
            role=payload.role,
        )

        return {
            "id": membership.id,
            "role": membership.role,
            "message": "Team member role updated.",
        }
    except Exception as exc:
        _handle_error(exc)

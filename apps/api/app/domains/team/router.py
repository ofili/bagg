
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
    TeamValidationError,
    accept_invitation,
    change_member_role,
    create_invitation,
    list_team,
    remove_member,
    revoke_invitation,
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


@router.get(
    "",
    response_model=TeamOverviewResponse,
)
async def get_team(
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        return await list_team(
            db,
            workspace=_workspace(auth),
            actor=auth[0],
        )
    except (
        TeamNotFoundError,
        TeamPermissionError,
        TeamEntitlementError,
        TeamSeatLimitError,
        TeamConflictError,
        TeamValidationError,
    ) as exc:
        _raise_team_error(exc)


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
        invitation = await create_invitation(
            db,
            workspace_id=_workspace(auth).id,
            actor=auth[0],
            email=str(payload.email),
            role=payload.role,
        )
        await db.commit()
        await db.refresh(invitation)

        return {
            "id": invitation.id,
            "email": invitation.email,
            "role": invitation.role,
            "status": invitation.status,
            "expires_at": invitation.expires_at,
            "message": "Invitation queued for delivery.",
        }

    except (
        TeamNotFoundError,
        TeamPermissionError,
        TeamEntitlementError,
        TeamSeatLimitError,
        TeamConflictError,
        TeamValidationError,
    ) as exc:
        await db.rollback()
        _raise_team_error(exc)
    except Exception:
        await db.rollback()
        raise


@router.post(
    "/invitations/{invitation_id}/revoke",
)
async def revoke_team_invitation(
    invitation_id: str,
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        invitation = await revoke_invitation(
            db,
            workspace_id=_workspace(auth).id,
            invitation_id=invitation_id,
            actor=auth[0],
        )
        await db.commit()

        return {
            "id": invitation.id,
            "status": invitation.status,
            "message": "Invitation revoked.",
        }

    except (
        TeamNotFoundError,
        TeamPermissionError,
        TeamConflictError,
    ) as exc:
        await db.rollback()
        _raise_team_error(exc)
    except Exception:
        await db.rollback()
        raise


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
        workspace, membership = await accept_invitation(
            db,
            actor=auth[0],
            token=token,
        )
        await db.commit()

        return TeamInvitationAcceptedResponse(
            workspace_id=workspace.id,
            membership_id=membership.id,
            role=membership.role,
            message="You have joined the workspace.",
        )

    except (
        TeamNotFoundError,
        TeamPermissionError,
        TeamEntitlementError,
        TeamSeatLimitError,
        TeamConflictError,
        TeamValidationError,
    ) as exc:
        await db.rollback()
        _raise_team_error(exc)
    except Exception:
        await db.rollback()
        raise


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
        membership = await remove_member(
            db,
            workspace_id=_workspace(auth).id,
            membership_id=membership_id,
            actor=auth[0],
        )
        await db.commit()

        return {
            "id": membership.id,
            "status": membership.status,
            "message": "Team member removed.",
        }

    except (
        TeamNotFoundError,
        TeamPermissionError,
    ) as exc:
        await db.rollback()
        _raise_team_error(exc)
    except Exception:
        await db.rollback()
        raise


@router.patch(
    "/members/{membership_id}/role",
)
async def update_team_member_role(
    membership_id: str,
    payload: TeamRoleUpdate,
    auth=Depends(require_auth),
    db: AsyncSession = Depends(get_db),
):
    try:
        membership = await change_member_role(
            db,
            workspace_id=_workspace(auth).id,
            membership_id=membership_id,
            actor=auth[0],
            role=payload.role,
        )
        await db.commit()

        return {
            "id": membership.id,
            "role": membership.role,
            "message": "Team member role updated.",
        }

    except (
        TeamNotFoundError,
        TeamPermissionError,
        TeamValidationError,
    ) as exc:
        await db.rollback()
        _raise_team_error(exc)
    except Exception:
        await db.rollback()
        raise

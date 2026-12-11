from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.step_up import require_step_up
from app.domains.attachments.models import Attachment
from app.domains.attachments.service import (
    ALLOWED_ATTACHMENT_CONTENT_TYPES,
    MAX_ATTACHMENT_SIZE_BYTES,
    AttachmentError,
    quarantine_attachment,
    release_attachment,
    update_attachment_policy,
)
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    attachments_quarantine,
)

router = APIRouter()


class AttachmentActionRequest(BaseModel):
    reason: str = Field(min_length=5, max_length=500)


class AttachmentPolicyRequest(BaseModel):
    access_policy: str = Field(
        pattern="^(workspace_private|restricted_staff|public_token)$"
    )
    retention_until: datetime | None = None
    reason: str = Field(min_length=5, max_length=500)


def _serialize_attachment(item: Attachment) -> dict:
    return {
        "id": item.id,
        "workspace_id": item.workspace_id,
        "uploaded_by_user_id": item.uploaded_by_user_id,
        "entity_type": item.entity_type,
        "entity_id": item.entity_id,
        "filename": item.filename,
        "content_type": item.content_type,
        "size_bytes": item.size_bytes,
        "sha256_hex": item.sha256_hex,
        "storage_key": item.storage_key,
        "status": item.status,
        "access_policy": item.access_policy,
        "retention_until": item.retention_until,
        "quarantined_at": item.quarantined_at,
        "quarantine_reason": item.quarantine_reason,
        "released_at": item.released_at,
        "created_at": item.created_at,
    }


@router.get("/attachments")
async def list_control_plane_attachments(
    response: Response,
    q: str | None = Query(default=None, max_length=120),
    status: str | None = Query(
        default=None,
        pattern="^(active|quarantined|archived|deleted)$",
    ),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(attachments_quarantine),
):
    response.headers["Cache-Control"] = "no-store"

    statement = select(Attachment).order_by(
        Attachment.created_at.desc(),
        Attachment.id.desc(),
    )

    if status:
        statement = statement.where(Attachment.status == status)

    if q and q.strip():
        pattern = f"%{q.strip()}%"
        statement = statement.where(
            or_(
                Attachment.id.ilike(pattern),
                Attachment.workspace_id.ilike(pattern),
                Attachment.entity_id.ilike(pattern),
                Attachment.filename.ilike(pattern),
            )
        )

    rows = (await db.execute(statement.offset(offset).limit(limit))).scalars().all()

    return {
        "attachments": [_serialize_attachment(item) for item in rows],
        "policy": {
            "allowed_content_types": sorted(ALLOWED_ATTACHMENT_CONTENT_TYPES),
            "max_size_bytes": MAX_ATTACHMENT_SIZE_BYTES,
        },
    }


@router.post("/attachments/{attachment_id}/quarantine")
async def quarantine_control_plane_attachment(
    attachment_id: str,
    payload: AttachmentActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(attachments_quarantine),
    step_up: None = Depends(require_step_up("attachments.quarantine")),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        attachment = await quarantine_attachment(
            db,
            attachment_id=attachment_id,
            admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except AttachmentError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc

    return _serialize_attachment(attachment)


@router.post("/attachments/{attachment_id}/release")
async def release_control_plane_attachment(
    attachment_id: str,
    payload: AttachmentActionRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(attachments_quarantine),
    step_up: None = Depends(require_step_up("attachments.release")),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        attachment = await release_attachment(
            db,
            attachment_id=attachment_id,
            admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except AttachmentError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc

    return _serialize_attachment(attachment)


@router.post("/attachments/{attachment_id}/policy")
async def update_control_plane_attachment_policy(
    attachment_id: str,
    payload: AttachmentPolicyRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(attachments_quarantine),
    step_up: None = Depends(require_step_up("attachments.policy.manage")),
):
    response.headers["Cache-Control"] = "no-store"

    try:
        attachment = await update_attachment_policy(
            db,
            attachment_id=attachment_id,
            access_policy=payload.access_policy,
            retention_until=payload.retention_until,
            admin_id=context.staff.id,
            reason=payload.reason,
            correlation_id=context.correlation_id,
        )
    except AttachmentError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc

    return _serialize_attachment(attachment)

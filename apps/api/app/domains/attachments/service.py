"""Attachment validation, registration, quarantine, and retention lifecycle."""

from __future__ import annotations

import re
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.attachments.models import Attachment

ALLOWED_ATTACHMENT_CONTENT_TYPES: frozenset[str] = frozenset(
    {
        "application/pdf",
        "image/png",
        "image/jpeg",
        "image/webp",
        "text/csv",
        "text/plain",
    }
)
ALLOWED_ENTITY_TYPES: frozenset[str] = frozenset(
    {
        "expense",
        "invoice",
        "quote",
        "receipt",
        "payment_claim",
        "workspace",
        "client",
    }
)
ALLOWED_ACCESS_POLICIES: frozenset[str] = frozenset(
    {"workspace_private", "restricted_staff", "public_token"}
)
MAX_ATTACHMENT_SIZE_BYTES = 25 * 1024 * 1024
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")


class AttachmentError(Exception):
    def __init__(self, message: str, status_code: int = 422):
        self.message = message
        self.status_code = status_code
        super().__init__(message)


def validate_attachment_metadata(
    *,
    filename: str,
    content_type: str,
    size_bytes: int,
    sha256_hex: str,
    entity_type: str,
    storage_key: str,
) -> tuple[str, str, str]:
    clean_name = filename.strip()
    if not clean_name or "/" in clean_name or "\\" in clean_name or ".." in clean_name:
        raise AttachmentError("Invalid attachment filename.")
    if len(clean_name) > 255:
        raise AttachmentError("Attachment filename cannot exceed 255 characters.")

    clean_type = content_type.strip().lower()
    if clean_type not in ALLOWED_ATTACHMENT_CONTENT_TYPES:
        raise AttachmentError(f"Unsupported attachment content type: {clean_type}")

    if size_bytes <= 0 or size_bytes > MAX_ATTACHMENT_SIZE_BYTES:
        raise AttachmentError(
            f"Attachment size must be between 1 byte and {MAX_ATTACHMENT_SIZE_BYTES} bytes."
        )

    clean_hash = sha256_hex.strip().lower()
    if not _SHA256_RE.match(clean_hash):
        raise AttachmentError("Attachment SHA-256 digest must be 64 lowercase hex characters.")

    if entity_type not in ALLOWED_ENTITY_TYPES:
        raise AttachmentError(f"Unsupported attachment entity type: {entity_type}")

    clean_key = storage_key.strip()
    if not clean_key or clean_key.startswith("/") or ".." in clean_key.split("/"):
        raise AttachmentError("Invalid attachment storage key.")

    return clean_name, clean_type, clean_hash


async def register_attachment(
    db: AsyncSession,
    *,
    workspace_id: str,
    uploaded_by_user_id: str | None,
    entity_type: str,
    entity_id: str,
    filename: str,
    content_type: str,
    size_bytes: int,
    sha256_hex: str,
    storage_key: str,
    access_policy: str = "workspace_private",
    retention_until: datetime | None = None,
) -> Attachment:
    clean_name, clean_type, clean_hash = validate_attachment_metadata(
        filename=filename,
        content_type=content_type,
        size_bytes=size_bytes,
        sha256_hex=sha256_hex,
        entity_type=entity_type,
        storage_key=storage_key,
    )
    if access_policy not in ALLOWED_ACCESS_POLICIES:
        raise AttachmentError(f"Unsupported attachment access policy: {access_policy}")

    attachment = Attachment(
        workspace_id=workspace_id,
        uploaded_by_user_id=uploaded_by_user_id,
        entity_type=entity_type,
        entity_id=entity_id.strip(),
        filename=clean_name,
        content_type=clean_type,
        size_bytes=size_bytes,
        sha256_hex=clean_hash,
        storage_key=storage_key.strip(),
        status="active",
        access_policy=access_policy,
        retention_until=retention_until,
    )
    db.add(attachment)
    await db.flush()
    return attachment


async def quarantine_attachment(
    db: AsyncSession,
    *,
    attachment_id: str,
    admin_id: str,
    reason: str,
    correlation_id: str | None = None,
) -> Attachment:
    clean_reason = reason.strip()
    if len(clean_reason) < 5:
        raise AttachmentError("A meaningful quarantine reason is required.")

    attachment = (
        await db.execute(
            select(Attachment).where(Attachment.id == attachment_id).with_for_update()
        )
    ).scalar_one_or_none()
    if attachment is None:
        raise AttachmentError("Attachment not found.", 404)
    if attachment.status == "deleted":
        raise AttachmentError("Deleted attachments cannot be quarantined.", 409)
    if attachment.status == "quarantined":
        raise AttachmentError("Attachment is already quarantined.", 409)

    now = datetime.now(UTC)
    attachment.status = "quarantined"
    attachment.quarantined_at = now
    attachment.quarantined_by_admin_id = admin_id
    attachment.quarantine_reason = clean_reason

    await record_admin_auth_event(
        db,
        action="admin.attachment.quarantined",
        target_type="attachment",
        target_id=attachment.id,
        actor_id=admin_id,
        reason=clean_reason,
        metadata={"workspace_id": attachment.workspace_id, "filename": attachment.filename},
        correlation_id=correlation_id,
    )
    await db.commit()
    await db.refresh(attachment)
    return attachment


async def release_attachment(
    db: AsyncSession,
    *,
    attachment_id: str,
    admin_id: str,
    reason: str,
    correlation_id: str | None = None,
) -> Attachment:
    clean_reason = reason.strip()
    if len(clean_reason) < 5:
        raise AttachmentError("A meaningful release reason is required.")

    attachment = (
        await db.execute(
            select(Attachment).where(Attachment.id == attachment_id).with_for_update()
        )
    ).scalar_one_or_none()
    if attachment is None:
        raise AttachmentError("Attachment not found.", 404)
    if attachment.status != "quarantined":
        raise AttachmentError("Only quarantined attachments can be released.", 409)

    attachment.status = "active"
    attachment.released_at = datetime.now(UTC)

    await record_admin_auth_event(
        db,
        action="admin.attachment.released",
        target_type="attachment",
        target_id=attachment.id,
        actor_id=admin_id,
        reason=clean_reason,
        metadata={"workspace_id": attachment.workspace_id, "filename": attachment.filename},
        correlation_id=correlation_id,
    )
    await db.commit()
    await db.refresh(attachment)
    return attachment


async def update_attachment_policy(
    db: AsyncSession,
    *,
    attachment_id: str,
    access_policy: str,
    retention_until: datetime | None,
    admin_id: str,
    reason: str,
    correlation_id: str | None = None,
) -> Attachment:
    clean_reason = reason.strip()
    if len(clean_reason) < 5:
        raise AttachmentError("A meaningful policy reason is required.")
    if access_policy not in ALLOWED_ACCESS_POLICIES:
        raise AttachmentError(f"Unsupported attachment access policy: {access_policy}")

    attachment = (
        await db.execute(
            select(Attachment).where(Attachment.id == attachment_id).with_for_update()
        )
    ).scalar_one_or_none()
    if attachment is None:
        raise AttachmentError("Attachment not found.", 404)
    if attachment.status == "deleted":
        raise AttachmentError("Deleted attachments cannot be updated.", 409)

    attachment.access_policy = access_policy
    attachment.retention_until = retention_until

    await record_admin_auth_event(
        db,
        action="admin.attachment.policy_updated",
        target_type="attachment",
        target_id=attachment.id,
        actor_id=admin_id,
        reason=clean_reason,
        metadata={
            "workspace_id": attachment.workspace_id,
            "access_policy": access_policy,
        },
        correlation_id=correlation_id,
    )
    await db.commit()
    await db.refresh(attachment)
    return attachment

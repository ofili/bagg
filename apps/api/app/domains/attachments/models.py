"""Generic attachment registry, association, quarantine, and retention model."""

from __future__ import annotations

import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
)
from sqlalchemy.sql import func

from app.core.database import Base


def generate_attachment_id() -> str:
    return f"att_{uuid.uuid4().hex}"


class Attachment(Base):
    __tablename__ = "attachments"

    id = Column(String(40), primary_key=True, default=generate_attachment_id)
    workspace_id = Column(
        String,
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    uploaded_by_user_id = Column(
        String,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    entity_type = Column(String(40), nullable=False)
    entity_id = Column(String(64), nullable=False)
    filename = Column(String(255), nullable=False)
    content_type = Column(String(120), nullable=False)
    size_bytes = Column(BigInteger, nullable=False)
    sha256_hex = Column(String(64), nullable=False)
    storage_key = Column(String(500), nullable=False, unique=True)
    status = Column(
        String(24),
        nullable=False,
        default="active",
        server_default="active",
    )
    access_policy = Column(
        String(24),
        nullable=False,
        default="workspace_private",
        server_default="workspace_private",
    )
    retention_until = Column(DateTime(timezone=True), nullable=True)
    quarantined_at = Column(DateTime(timezone=True), nullable=True)
    quarantined_by_admin_id = Column(String(40), nullable=True)
    quarantine_reason = Column(Text, nullable=True)
    released_at = Column(DateTime(timezone=True), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    __table_args__ = (
        CheckConstraint("size_bytes >= 0", name="ck_attachments_size_nonnegative"),
        CheckConstraint(
            "entity_type IN ('expense', 'invoice', 'quote', 'receipt', 'payment_claim', 'workspace', 'client')",
            name="ck_attachments_entity_type",
        ),
        CheckConstraint(
            "status IN ('active', 'quarantined', 'archived', 'deleted')",
            name="ck_attachments_status",
        ),
        CheckConstraint(
            "access_policy IN ('workspace_private', 'restricted_staff', 'public_token')",
            name="ck_attachments_access_policy",
        ),
        Index("ix_attachments_entity", "workspace_id", "entity_type", "entity_id"),
        Index("ix_attachments_status_created", "status", "created_at"),
    )

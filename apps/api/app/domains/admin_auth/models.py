from __future__ import annotations

import uuid

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
)
from sqlalchemy.sql import func

from app.core.database import Base


def generate_admin_id() -> str:
    return f"adm_{uuid.uuid4().hex}"


class AdminUserStatus:
    INVITED = "invited"
    PENDING_ACTIVATION = "pending_activation"
    ACTIVE = "active"
    SUSPENDED = "suspended"
    DISABLED = "disabled"


class AdminUser(Base):
    """A staff principal, independent of customer users and workspaces."""

    __tablename__ = "admin_users"

    id = Column(String(40), primary_key=True, default=generate_admin_id)
    email = Column(String(320), nullable=False)
    full_name = Column(String(120), nullable=False)
    status = Column(
        String(24),
        nullable=False,
        default=AdminUserStatus.INVITED,
        server_default=AdminUserStatus.INVITED,
    )

    invited_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    activated_at = Column(DateTime(timezone=True), nullable=True)
    suspended_at = Column(DateTime(timezone=True), nullable=True)
    disabled_at = Column(DateTime(timezone=True), nullable=True)

    invited_by_admin_id = Column(
        String(40),
        ForeignKey("admin_users.id", ondelete="SET NULL"),
        nullable=True,
    )

    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    __table_args__ = (
        UniqueConstraint("email", name="uq_admin_users_email"),
        CheckConstraint(
            "email = lower(trim(email))",
            name="ck_admin_users_email_normalized",
        ),
        CheckConstraint(
            "status IN ('invited', 'pending_activation', 'active', 'suspended', 'disabled')",
            name="ck_admin_users_status",
        ),
        Index("ix_admin_users_status_created", "status", "created_at"),
    )

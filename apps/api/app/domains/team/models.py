
"""Workspace team membership and invitation persistence."""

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
    func,
    text,
)

from app.core.database import Base


def generate_membership_id() -> str:
    return f"wmb_{uuid.uuid4().hex}"


def generate_invitation_id() -> str:
    return f"win_{uuid.uuid4().hex}"


class WorkspaceMembership(Base):
    """A user's active or historical membership in a workspace.

    The workspace owner is deliberately not represented here. Membership
    rows represent additional seats only.
    """

    __tablename__ = "workspace_memberships"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_membership_id,
    )
    workspace_id = Column(
        String,
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id = Column(
        String,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    role = Column(
        String(20),
        nullable=False,
        default="member",
        server_default="member",
    )
    status = Column(
        String(20),
        nullable=False,
        default="active",
        server_default="active",
    )
    invited_by_user_id = Column(
        String,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    joined_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    removed_at = Column(DateTime(timezone=True), nullable=True)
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
        UniqueConstraint(
            "workspace_id",
            "user_id",
            name="uq_workspace_memberships_workspace_user",
        ),
        CheckConstraint(
            "role IN ('admin', 'member')",
            name="ck_workspace_memberships_role",
        ),
        CheckConstraint(
            "status IN ('active', 'removed')",
            name="ck_workspace_memberships_status",
        ),
        CheckConstraint(
            "(status != 'removed') OR removed_at IS NOT NULL",
            name="ck_workspace_memberships_removed_at",
        ),
        Index(
            "ix_workspace_memberships_user_status",
            "user_id",
            "status",
        ),
        Index(
            "ix_workspace_memberships_workspace_status",
            "workspace_id",
            "status",
        ),
    )


class WorkspaceInvitation(Base):
    """Single-use, expiring invitation to join a workspace.

    Only a hash of the high-entropy invitation token is persisted.
    Pending invitations reserve seats until accepted, revoked or expired.
    """

    __tablename__ = "workspace_invitations"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_invitation_id,
    )
    workspace_id = Column(
        String,
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    email = Column(String(320), nullable=False)
    normalized_email = Column(String(320), nullable=False)
    role = Column(
        String(20),
        nullable=False,
        default="member",
        server_default="member",
    )
    token_hash = Column(String(64), nullable=False, unique=True)
    status = Column(
        String(20),
        nullable=False,
        default="pending",
        server_default="pending",
    )
    invited_by_user_id = Column(
        String,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    expires_at = Column(DateTime(timezone=True), nullable=False)
    accepted_at = Column(DateTime(timezone=True), nullable=True)
    accepted_by_user_id = Column(
        String,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    revoked_at = Column(DateTime(timezone=True), nullable=True)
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
        CheckConstraint(
            "role IN ('admin', 'member')",
            name="ck_workspace_invitations_role",
        ),
        CheckConstraint(
            "status IN ('pending', 'accepted', 'revoked', 'expired')",
            name="ck_workspace_invitations_status",
        ),
        CheckConstraint(
            "(status != 'accepted') OR "
            "(accepted_at IS NOT NULL AND accepted_by_user_id IS NOT NULL)",
            name="ck_workspace_invitations_accepted",
        ),
        CheckConstraint(
            "(status != 'revoked') OR revoked_at IS NOT NULL",
            name="ck_workspace_invitations_revoked",
        ),
        Index(
            "ix_workspace_invitations_workspace_status",
            "workspace_id",
            "status",
        ),
        Index(
            "ix_workspace_invitations_expiry",
            "status",
            "expires_at",
        ),
        Index(
            "uq_workspace_invitations_pending_email",
            "workspace_id",
            "normalized_email",
            unique=True,
            postgresql_where=text("status = 'pending'"),
            sqlite_where=text("status = 'pending'"),
        ),
    )

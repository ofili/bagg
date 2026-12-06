from __future__ import annotations

import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.sql import func

from app.core.database import Base


def generate_role_id() -> str:
    return f"arol_{uuid.uuid4().hex}"


def generate_role_permission_id() -> str:
    return f"arpm_{uuid.uuid4().hex}"


def generate_role_assignment_id() -> str:
    return f"aras_{uuid.uuid4().hex}"


class AdminRole(Base):
    """A named set of explicitly assigned Control Plane permissions."""

    __tablename__ = "admin_roles"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_role_id,
    )

    key = Column(
        String(80),
        nullable=False,
    )

    name = Column(
        String(120),
        nullable=False,
    )

    description = Column(
        Text,
        nullable=True,
    )

    is_system = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )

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
            "key",
            name="uq_admin_roles_key",
        ),
        CheckConstraint(
            "key = lower(trim(key))",
            name="ck_admin_roles_key_normalized",
        ),
        Index(
            "ix_admin_roles_active",
            "is_active",
            "key",
        ),
    )


class AdminRolePermission(Base):
    """A permission explicitly granted to a role."""

    __tablename__ = "admin_role_permissions"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_role_permission_id,
    )

    role_id = Column(
        String(40),
        ForeignKey(
            "admin_roles.id",
            ondelete="CASCADE",
        ),
        nullable=False,
    )

    permission_key = Column(
        String(120),
        nullable=False,
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint(
            "role_id",
            "permission_key",
            name="uq_admin_role_permissions_role_permission",
        ),
        Index(
            "ix_admin_role_permissions_permission",
            "permission_key",
        ),
    )


class AdminRoleAssignment(Base):
    """A revocable assignment of a role to a staff principal.

    scope_type:
      - platform: permission applies across the platform.
      - workspace: permission applies only to scope_id workspace.

    Revocation is represented by revoked_at; assignment history is retained.
    """

    __tablename__ = "admin_role_assignments"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_role_assignment_id,
    )

    admin_user_id = Column(
        String(40),
        ForeignKey(
            "admin_users.id",
            ondelete="RESTRICT",
        ),
        nullable=False,
    )

    role_id = Column(
        String(40),
        ForeignKey(
            "admin_roles.id",
            ondelete="RESTRICT",
        ),
        nullable=False,
    )

    scope_type = Column(
        String(24),
        nullable=False,
        default="platform",
        server_default="platform",
    )

    scope_id = Column(
        String(160),
        nullable=True,
    )

    assigned_by_admin_id = Column(
        String(40),
        ForeignKey(
            "admin_users.id",
            ondelete="SET NULL",
        ),
        nullable=True,
    )

    reason = Column(
        String(500),
        nullable=False,
    )

    assigned_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    expires_at = Column(
        DateTime(timezone=True),
        nullable=True,
    )

    revoked_at = Column(
        DateTime(timezone=True),
        nullable=True,
    )

    revoked_by_admin_id = Column(
        String(40),
        ForeignKey(
            "admin_users.id",
            ondelete="SET NULL",
        ),
        nullable=True,
    )

    revocation_reason = Column(
        String(500),
        nullable=True,
    )

    __table_args__ = (
        CheckConstraint(
            "scope_type IN ('platform', 'workspace')",
            name="ck_admin_role_assignments_scope_type",
        ),
        CheckConstraint(
            "(scope_type = 'platform' AND scope_id IS NULL) "
            "OR (scope_type = 'workspace' AND scope_id IS NOT NULL)",
            name="ck_admin_role_assignments_scope",
        ),
        CheckConstraint(
            "expires_at IS NULL OR expires_at > assigned_at",
            name="ck_admin_role_assignments_expiry",
        ),
        CheckConstraint(
            "(revoked_at IS NULL AND revoked_by_admin_id IS NULL "
            "AND revocation_reason IS NULL) "
            "OR (revoked_at IS NOT NULL AND revocation_reason IS NOT NULL "
            "AND length(trim(revocation_reason)) > 0)",
            name="ck_admin_role_assignments_revocation",
        ),
        Index(
            "ix_admin_role_assignments_admin_active",
            "admin_user_id",
            "revoked_at",
            "expires_at",
        ),
        Index(
            "ix_admin_role_assignments_role_active",
            "role_id",
            "revoked_at",
        ),
        Index(
            "ix_admin_role_assignments_scope",
            "scope_type",
            "scope_id",
        ),
    )

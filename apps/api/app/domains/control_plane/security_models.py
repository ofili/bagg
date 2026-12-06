"""Persisted security incidents for Control Plane triage and escalation."""

from __future__ import annotations

import uuid

from sqlalchemy import CheckConstraint, Column, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.sql import func

from app.core.database import Base


def generate_security_incident_id() -> str:
    return f"sinc_{uuid.uuid4().hex}"


class SecurityIncident(Base):
    __tablename__ = "security_incidents"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_security_incident_id,
    )
    title = Column(String(200), nullable=False)
    summary = Column(Text, nullable=False)
    severity = Column(String(16), nullable=False, default="medium", server_default="medium")
    status = Column(String(24), nullable=False, default="open", server_default="open")
    target_type = Column(String(32), nullable=False, default="system", server_default="system")
    target_id = Column(String(160), nullable=False)
    assigned_to_admin_id = Column(
        String(40),
        ForeignKey("admin_users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    created_by_admin_id = Column(
        String(40),
        ForeignKey("admin_users.id", ondelete="SET NULL"),
        nullable=True,
    )
    resolution_notes = Column(Text, nullable=True)
    escalated_at = Column(DateTime(timezone=True), nullable=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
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
            "severity IN ('low', 'medium', 'high', 'critical')",
            name="ck_security_incidents_severity",
        ),
        CheckConstraint(
            "status IN ('open', 'investigating', 'escalated', 'resolved')",
            name="ck_security_incidents_status",
        ),
        CheckConstraint(
            "target_type IN ('customer_user', 'admin_user', 'workspace', 'system')",
            name="ck_security_incidents_target_type",
        ),
        Index("ix_security_incidents_status_created", "status", "created_at"),
    )

import uuid
from datetime import UTC, datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    String,
)
from sqlalchemy.sql import func

from app.core.database import Base


def generate_audit_id() -> str:
    return f"aevt_{uuid.uuid4().hex}"


class AuditEvent(Base):
    """Append-only record of a commercially or operationally significant action.

    Snapshots and metadata must contain only explicitly selected, non-sensitive
    fields. Do not pass ORM model dictionaries or unrestricted request payloads.
    """

    __tablename__ = "audit_events"

    id = Column(
        String,
        primary_key=True,
        default=generate_audit_id,
    )

    # Deliberately not a cascading FK: historical audit attribution must
    # survive workspace deletion.
    workspace_id = Column(
        String(64),
        nullable=False,
    )

    # user, admin, client, system, webhook, service
    actor_type = Column(
        String(24),
        nullable=False,
    )

    # User ID, client ID, provider identity, service identity, etc.
    actor_id = Column(
        String(160),
        nullable=True,
    )

    # Stable machine-readable action, e.g. invoice.updated.
    action = Column(
        String(120),
        nullable=False,
    )

    # Stable entity type, e.g. invoice, payment_profile, subscription.
    entity_type = Column(
        String(80),
        nullable=False,
    )

    entity_id = Column(
        String(160),
        nullable=False,
    )

    # success, failure, denied, partial
    outcome = Column(
        String(30),
        nullable=False,
        default="success",
        server_default="success",
    )

    before_state = Column(
        JSON,
        nullable=True,
    )

    after_state = Column(
        JSON,
        nullable=True,
    )

    metadata_json = Column(
        "metadata",
        JSON,
        nullable=False,
        default=dict,
    )

    correlation_id = Column(
        String(120),
        nullable=True,
    )

    occurred_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(UTC),
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    __table_args__ = (
        Index(
            "ix_audit_events_workspace_occurred",
            "workspace_id",
            "occurred_at",
        ),
        Index(
            "ix_audit_events_workspace_entity",
            "workspace_id",
            "entity_type",
            "entity_id",
            "occurred_at",
        ),
        Index(
            "ix_audit_events_workspace_action",
            "workspace_id",
            "action",
            "occurred_at",
        ),
        Index(
            "ix_audit_events_correlation",
            "correlation_id",
        ),
    )


def generate_platform_audit_id() -> str:
    return f"paevt_{uuid.uuid4().hex}"


class PlatformAuditEvent(Base):
    """Append-only audit record for platform-level operations.

    This table is deliberately independent of workspace audit events.
    Do not add a workspace_id or a cascading FK to an admin identity.
    """

    __tablename__ = "platform_audit_events"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_platform_audit_id,
    )

    # admin, system, service
    actor_type = Column(String(24), nullable=False)
    actor_id = Column(String(160), nullable=True)

    action = Column(String(120), nullable=False)

    target_type = Column(String(80), nullable=False)
    target_id = Column(String(160), nullable=False)

    # success, failure, denied, partial
    outcome = Column(
        String(30),
        nullable=False,
        default="success",
        server_default="success",
    )

    reason = Column(String(500), nullable=True)

    before_state = Column(JSON, nullable=True)
    after_state = Column(JSON, nullable=True)

    metadata_json = Column(
        "metadata",
        JSON,
        nullable=False,
        default=dict,
        server_default="{}",
    )

    correlation_id = Column(String(120), nullable=True)

    causation_event_id = Column(
        String(40),
        ForeignKey(
            "platform_audit_events.id",
            name="fk_platform_audit_events_causation",
            ondelete="RESTRICT",
        ),
        nullable=True,
    )

    occurred_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(UTC),
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    __table_args__ = (
        CheckConstraint(
            "actor_type IN ('admin', 'system', 'service')",
            name="ck_platform_audit_events_actor_type",
        ),
        CheckConstraint(
            "outcome IN ('success', 'failure', 'denied', 'partial')",
            name="ck_platform_audit_events_outcome",
        ),
        CheckConstraint(
            "causation_event_id IS NULL OR causation_event_id <> id",
            name="ck_platform_audit_events_not_own_cause",
        ),
        Index(
            "ix_platform_audit_events_occurred",
            "occurred_at",
            "id",
        ),
        Index(
            "ix_platform_audit_events_actor",
            "actor_type",
            "actor_id",
            "occurred_at",
        ),
        Index(
            "ix_platform_audit_events_action",
            "action",
            "occurred_at",
        ),
        Index(
            "ix_platform_audit_events_target",
            "target_type",
            "target_id",
            "occurred_at",
        ),
        Index(
            "ix_platform_audit_events_correlation",
            "correlation_id",
        ),
        Index(
            "ix_platform_audit_events_causation",
            "causation_event_id",
        ),
    )

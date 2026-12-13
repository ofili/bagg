
"""Enforce append-only semantics for platform audit events.

Revision ID: a6b7c8d9e0f1
Revises: fdcc69728a27
"""

from typing import Sequence, Union

from alembic import op

revision: str = "a6b7c8d9e0f1"
down_revision: Union[str, Sequence[str], None] = "fdcc69728a27"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION prevent_platform_audit_event_mutation()
        RETURNS trigger AS $$
        BEGIN
            RAISE EXCEPTION 'platform_audit_events is append-only';
        END;
        $$ LANGUAGE plpgsql;
        """
    )

    op.execute(
        """
        CREATE TRIGGER platform_audit_events_immutable
        BEFORE UPDATE OR DELETE ON platform_audit_events
        FOR EACH ROW
        EXECUTE FUNCTION prevent_platform_audit_event_mutation();
        """
    )

    op.execute(
        """
        CREATE TRIGGER platform_audit_events_no_truncate
        BEFORE TRUNCATE ON platform_audit_events
        FOR EACH STATEMENT
        EXECUTE FUNCTION prevent_platform_audit_event_mutation();
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP TRIGGER IF EXISTS platform_audit_events_no_truncate
        ON platform_audit_events;
        """
    )

    op.execute(
        """
        DROP TRIGGER IF EXISTS platform_audit_events_immutable
        ON platform_audit_events;
        """
    )

    op.execute(
        """
        DROP FUNCTION IF EXISTS prevent_platform_audit_event_mutation();
        """
    )

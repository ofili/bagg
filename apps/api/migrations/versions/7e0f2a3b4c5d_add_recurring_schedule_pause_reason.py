"""Record why a recurring schedule is paused.

Revision ID: 7e0f2a3b4c5d
Revises: 6d9e1f2a3b4c

A paused schedule used to say only that it was paused. The person pausing it
sets pause_started_on; Bagg's own pauses (the previous invoice is overdue, or
the client no longer exists) never did. Those three code paths are the only
ways a schedule becomes paused, so existing rows can be classified exactly,
except where the overdue rule was switched off after the pause.
"""

import sqlalchemy as sa
from alembic import op

revision = "7e0f2a3b4c5d"
down_revision = "6d9e1f2a3b4c"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "recurring_invoice_schedules",
        sa.Column("pause_reason", sa.String(length=32), nullable=True),
    )

    op.execute(
        """
        UPDATE recurring_invoice_schedules
        SET pause_reason = 'user'
        WHERE status = 'paused' AND pause_started_on IS NOT NULL
        """
    )
    op.execute(
        """
        UPDATE recurring_invoice_schedules AS s
        SET pause_reason = 'client_missing'
        WHERE s.status = 'paused'
          AND s.pause_started_on IS NULL
          AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = s.client_id)
        """
    )
    op.execute(
        """
        UPDATE recurring_invoice_schedules
        SET pause_reason = 'previous_invoice_overdue'
        WHERE status = 'paused'
          AND pause_reason IS NULL
          AND pause_started_on IS NULL
          AND pause_if_previous_overdue_days IS NOT NULL
        """
    )


def downgrade() -> None:
    op.drop_column("recurring_invoice_schedules", "pause_reason")

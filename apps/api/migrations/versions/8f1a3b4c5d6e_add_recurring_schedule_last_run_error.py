"""Record the last failed run of a recurring schedule.

Revision ID: 8f1a3b4c5d6e
Revises: 7e0f2a3b4c5d

Generation and automatic issue failures were only written to logs, so a
schedule that was not creating its invoices looked healthy. These columns
keep the most recent failure on the schedule.
"""

import sqlalchemy as sa
from alembic import op

revision = "8f1a3b4c5d6e"
down_revision = "7e0f2a3b4c5d"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "recurring_invoice_schedules",
        sa.Column("last_run_error_code", sa.String(length=32), nullable=True),
    )
    op.add_column(
        "recurring_invoice_schedules",
        sa.Column(
            "last_run_error_at", sa.DateTime(timezone=True), nullable=True
        ),
    )
    op.add_column(
        "recurring_invoice_schedules",
        sa.Column("last_run_error_invoice_id", sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("recurring_invoice_schedules", "last_run_error_invoice_id")
    op.drop_column("recurring_invoice_schedules", "last_run_error_at")
    op.drop_column("recurring_invoice_schedules", "last_run_error_code")

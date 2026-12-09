"""Control Plane hardening: writable staff security settings and credit
adjustment idempotency.

Revision ID: 9a2b3c4d5e6f
Revises: 8f1a3b4c5d6e
"""

from alembic import op
import sqlalchemy as sa

revision = "9a2b3c4d5e6f"
down_revision = "8f1a3b4c5d6e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "admin_security_settings",
        sa.Column("id", sa.String(length=40), nullable=False),
        sa.Column("key", sa.String(length=80), nullable=False),
        sa.Column("value", sa.Integer(), nullable=False),
        sa.Column("updated_by_admin_id", sa.String(length=40), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "key = lower(trim(key))",
            name="ck_admin_security_settings_key_normalized",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_admin_id"],
            ["admin_users.id"],
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("key", name="uq_admin_security_settings_key"),
    )

    op.add_column(
        "credit_ledger_entries",
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
    )
    op.create_unique_constraint(
        "uq_credit_ledger_workspace_idempotency",
        "credit_ledger_entries",
        ["workspace_id", "idempotency_key"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_credit_ledger_workspace_idempotency",
        "credit_ledger_entries",
        type_="unique",
    )
    op.drop_column("credit_ledger_entries", "idempotency_key")
    op.drop_table("admin_security_settings")

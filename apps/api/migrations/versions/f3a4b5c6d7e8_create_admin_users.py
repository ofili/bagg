"""Create independent staff identities.

Revision ID: f3a4b5c6d7e8
Revises: c6623e62e349, c9d8e7f6a5b4
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "f3a4b5c6d7e8"
down_revision: Union[str, Sequence[str], None] = (
    "c6623e62e349",
    "c9d8e7f6a5b4",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "admin_users",
        sa.Column("id", sa.String(length=40), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("full_name", sa.String(length=120), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
            server_default="invited",
            nullable=False,
        ),
        sa.Column(
            "invited_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("activated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("suspended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("disabled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("invited_by_admin_id", sa.String(length=40), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "email = lower(trim(email))",
            name="ck_admin_users_email_normalized",
        ),
        sa.CheckConstraint(
            "status IN ('invited', 'pending_activation', 'active', 'suspended', 'disabled')",
            name="ck_admin_users_status",
        ),
        sa.ForeignKeyConstraint(
            ["invited_by_admin_id"],
            ["admin_users.id"],
            name="fk_admin_users_invited_by_admin_id",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_admin_users"),
        sa.UniqueConstraint("email", name="uq_admin_users_email"),
    )
    op.create_index(
        "ix_admin_users_status_created",
        "admin_users",
        ["status", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_admin_users_status_created", table_name="admin_users")
    op.drop_table("admin_users")

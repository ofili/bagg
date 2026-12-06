"""Create attachments table for Attachment Foundation.

Revision ID: 6d9e1f2a3b4c
Revises: 5c8d0e1f2a3b
"""

from alembic import op
import sqlalchemy as sa

revision = "6d9e1f2a3b4c"
down_revision = "5c8d0e1f2a3b"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "attachments",
        sa.Column("id", sa.String(length=40), nullable=False),
        sa.Column("workspace_id", sa.String(), nullable=False),
        sa.Column("uploaded_by_user_id", sa.String(), nullable=True),
        sa.Column("entity_type", sa.String(length=40), nullable=False),
        sa.Column("entity_id", sa.String(length=64), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("content_type", sa.String(length=120), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256_hex", sa.String(length=64), nullable=False),
        sa.Column("storage_key", sa.String(length=500), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
            server_default="active",
            nullable=False,
        ),
        sa.Column(
            "access_policy",
            sa.String(length=24),
            server_default="workspace_private",
            nullable=False,
        ),
        sa.Column("retention_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("quarantined_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("quarantined_by_admin_id", sa.String(length=40), nullable=True),
        sa.Column("quarantine_reason", sa.Text(), nullable=True),
        sa.Column("released_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("size_bytes >= 0", name="ck_attachments_size_nonnegative"),
        sa.CheckConstraint(
            "entity_type IN ('expense', 'invoice', 'quote', 'receipt', 'payment_claim', 'workspace', 'client')",
            name="ck_attachments_entity_type",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'quarantined', 'archived', 'deleted')",
            name="ck_attachments_status",
        ),
        sa.CheckConstraint(
            "access_policy IN ('workspace_private', 'restricted_staff', 'public_token')",
            name="ck_attachments_access_policy",
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_by_user_id"],
            ["users.id"],
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("storage_key"),
    )
    op.create_index(
        "ix_attachments_workspace_id",
        "attachments",
        ["workspace_id"],
        unique=False,
    )
    op.create_index(
        "ix_attachments_uploaded_by_user_id",
        "attachments",
        ["uploaded_by_user_id"],
        unique=False,
    )
    op.create_index(
        "ix_attachments_entity",
        "attachments",
        ["workspace_id", "entity_type", "entity_id"],
        unique=False,
    )
    op.create_index(
        "ix_attachments_status_created",
        "attachments",
        ["status", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_attachments_status_created", table_name="attachments")
    op.drop_index("ix_attachments_entity", table_name="attachments")
    op.drop_index("ix_attachments_uploaded_by_user_id", table_name="attachments")
    op.drop_index("ix_attachments_workspace_id", table_name="attachments")
    op.drop_table("attachments")

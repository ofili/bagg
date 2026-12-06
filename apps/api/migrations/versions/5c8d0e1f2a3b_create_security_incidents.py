"""Create security_incidents table for Security Control Plane.

Revision ID: 5c8d0e1f2a3b
Revises: 4b7c9d2e1f30
"""

from alembic import op
import sqlalchemy as sa

revision = "5c8d0e1f2a3b"
down_revision = "4b7c9d2e1f30"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "security_incidents",
        sa.Column("id", sa.String(length=40), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column(
            "severity",
            sa.String(length=16),
            server_default="medium",
            nullable=False,
        ),
        sa.Column(
            "status",
            sa.String(length=24),
            server_default="open",
            nullable=False,
        ),
        sa.Column(
            "target_type",
            sa.String(length=32),
            server_default="system",
            nullable=False,
        ),
        sa.Column("target_id", sa.String(length=160), nullable=False),
        sa.Column("assigned_to_admin_id", sa.String(length=40), nullable=True),
        sa.Column("created_by_admin_id", sa.String(length=40), nullable=True),
        sa.Column("resolution_notes", sa.Text(), nullable=True),
        sa.Column("escalated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.CheckConstraint(
            "severity IN ('low', 'medium', 'high', 'critical')",
            name="ck_security_incidents_severity",
        ),
        sa.CheckConstraint(
            "status IN ('open', 'investigating', 'escalated', 'resolved')",
            name="ck_security_incidents_status",
        ),
        sa.CheckConstraint(
            "target_type IN ('customer_user', 'admin_user', 'workspace', 'system')",
            name="ck_security_incidents_target_type",
        ),
        sa.ForeignKeyConstraint(
            ["assigned_to_admin_id"],
            ["admin_users.id"],
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_admin_id"],
            ["admin_users.id"],
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_security_incidents_assigned_to_admin_id",
        "security_incidents",
        ["assigned_to_admin_id"],
        unique=False,
    )
    op.create_index(
        "ix_security_incidents_status_created",
        "security_incidents",
        ["status", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_security_incidents_status_created",
        table_name="security_incidents",
    )
    op.drop_index(
        "ix_security_incidents_assigned_to_admin_id",
        table_name="security_incidents",
    )
    op.drop_table("security_incidents")

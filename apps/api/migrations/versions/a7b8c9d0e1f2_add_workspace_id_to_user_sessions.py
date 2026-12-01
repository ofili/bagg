"""Bind authenticated sessions to an active workspace.

Revision ID: a7b8c9d0e1f2
Revises: 4af5d53e7186
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a7b8c9d0e1f2"
down_revision: Union[str, Sequence[str], None] = "4af5d53e7186"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "user_sessions",
        sa.Column("workspace_id", sa.String(), nullable=True),
    )

    op.create_foreign_key(
        "fk_user_sessions_workspace_id",
        "user_sessions",
        "workspaces",
        ["workspace_id"],
        ["id"],
        ondelete="SET NULL",
    )

    op.create_index(
        "ix_user_sessions_workspace_id",
        "user_sessions",
        ["workspace_id"],
    )

    # Backfill only when a user owns exactly one workspace.
    # Multiple-workspace users must explicitly authenticate/select again.
    op.execute("""
        UPDATE user_sessions AS sessions
        SET workspace_id = owned.workspace_id
        FROM (
            SELECT owner_id, MIN(id) AS workspace_id
            FROM workspaces
            GROUP BY owner_id
            HAVING COUNT(*) = 1
        ) AS owned
        WHERE sessions.user_id = owned.owner_id
          AND sessions.workspace_id IS NULL
        """)


def downgrade() -> None:
    op.drop_index(
        "ix_user_sessions_workspace_id",
        table_name="user_sessions",
    )

    op.drop_constraint(
        "fk_user_sessions_workspace_id",
        "user_sessions",
        type_="foreignkey",
    )

    op.drop_column("user_sessions", "workspace_id")

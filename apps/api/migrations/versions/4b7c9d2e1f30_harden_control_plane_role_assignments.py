"""Harden Control Plane role assignment invariants.

Revision ID: 4b7c9d2e1f30
Revises: 23aea990d835
"""

from alembic import op

revision = "4b7c9d2e1f30"
down_revision = "23aea990d835"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        UPDATE admin_role_assignments
        SET revocation_reason = 'Legacy revocation record repaired.'
        WHERE revoked_at IS NOT NULL
          AND (
              revocation_reason IS NULL
              OR length(trim(revocation_reason)) = 0
          )
        """)

    op.drop_constraint(
        "ck_admin_role_assignments_revocation",
        "admin_role_assignments",
        type_="check",
    )
    op.create_check_constraint(
        "ck_admin_role_assignments_revocation",
        "admin_role_assignments",
        """
        (
            revoked_at IS NULL
            AND revoked_by_admin_id IS NULL
            AND revocation_reason IS NULL
        )
        OR
        (
            revoked_at IS NOT NULL
            AND revocation_reason IS NOT NULL
            AND length(trim(revocation_reason)) > 0
        )
        """,
    )

    op.execute("""
        WITH ranked AS (
            SELECT
                id,
                row_number() OVER (
                    PARTITION BY
                        admin_user_id,
                        role_id,
                        scope_type,
                        coalesce(scope_id, '')
                    ORDER BY assigned_at DESC, id DESC
                ) AS position
            FROM admin_role_assignments
            WHERE revoked_at IS NULL
        )
        UPDATE admin_role_assignments AS assignment
        SET
            revoked_at = now(),
            revoked_by_admin_id = NULL,
            revocation_reason =
                'Legacy duplicate assignment closed during RBAC hardening.'
        FROM ranked
        WHERE assignment.id = ranked.id
          AND ranked.position > 1
        """)

    op.execute("""
        CREATE UNIQUE INDEX uq_admin_role_assignments_active_identity
        ON admin_role_assignments (
            admin_user_id,
            role_id,
            scope_type,
            (coalesce(scope_id, ''))
        )
        WHERE revoked_at IS NULL
        """)


def downgrade() -> None:
    op.execute("""
        DROP INDEX IF EXISTS uq_admin_role_assignments_active_identity
        """)

    op.drop_constraint(
        "ck_admin_role_assignments_revocation",
        "admin_role_assignments",
        type_="check",
    )
    op.create_check_constraint(
        "ck_admin_role_assignments_revocation",
        "admin_role_assignments",
        """
        (
            revoked_at IS NULL
            AND revoked_by_admin_id IS NULL
            AND revocation_reason IS NULL
        )
        OR revoked_at IS NOT NULL
        """,
    )

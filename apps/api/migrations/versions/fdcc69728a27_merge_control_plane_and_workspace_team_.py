"""merge control plane and workspace team heads

Revision ID: fdcc69728a27
Revises: 9a2b3c4d5e6f, d1e2f3a4b5c6
Create Date: 2026-12-12 20:33:19.208899

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'fdcc69728a27'
down_revision: Union[str, Sequence[str], None] = ('9a2b3c4d5e6f', 'd1e2f3a4b5c6')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    pass


def downgrade() -> None:
    """Downgrade schema."""
    pass

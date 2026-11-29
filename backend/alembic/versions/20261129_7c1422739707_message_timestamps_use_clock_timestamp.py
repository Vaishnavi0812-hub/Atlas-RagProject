"""message timestamps use clock_timestamp

Revision ID: 7c1422739707
Revises: f8b5c913f671
Create Date: 2026-11-29 07:16:42.042531
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '7c1422739707'
down_revision: Union[str, None] = 'f8b5c913f671'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column("messages", "created_at", server_default=sa.text("clock_timestamp()"))


def downgrade() -> None:
    op.alter_column("messages", "created_at", server_default=sa.text("now()"))

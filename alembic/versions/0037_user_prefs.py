"""appearance and layout preferences on the account

Revision ID: 0037
Revises: 0036
Create Date: 2026-12-02

The site's appearance and layout choices lived only in the browser that made them, so a
second device started from the defaults. The column holds the same small envelope the web
app keeps locally - a version, a client timestamp and a handful of enumerated choices - and
NULL means the account has never synced one.

"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("prefs", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "prefs")

"""named saved views

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-03

An account could keep exactly one unnamed filter state: whatever it applied last. A saved
view is a named one - the feed's query string plus how the list was arranged - and an
account keeps up to a dozen, in an order it chooses.

``revision`` counts edits, and a change must name the revision it was made against, so two
devices editing the same view cannot silently overwrite each other. Names are unique per
account without regard to case, which is what the expression index enforces.

"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "saved_views",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "user_sub",
            sa.String(),
            sa.ForeignKey("users.sub", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("query_string", sa.String(2000), nullable=False, server_default=""),
        sa.Column("layout", postgresql.JSONB(), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.execute(
        "CREATE UNIQUE INDEX uq_saved_views_user_name ON saved_views (user_sub, lower(name))"
    )
    op.create_index("ix_saved_views_user_position", "saved_views", ["user_sub", "position"])


def downgrade() -> None:
    op.drop_index("ix_saved_views_user_position", table_name="saved_views")
    op.execute("DROP INDEX uq_saved_views_user_name")
    op.drop_table("saved_views")

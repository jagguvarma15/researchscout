"""page metrics table

Revision ID: 0041
Revises: 0040
Create Date: 2026-12-09

How long pages take to load for the people using the site, as their browsers measure it:
one row per page view with the route's template (never an id or a query), whether it was a
full load or a move inside the site, and the timings. Until now the only numbers were the
ones a script could take from outside, signed out; the signed-in pages - the feed, a paper,
For You - had none. Same shape and retention as feed_metrics and ask_metrics.

"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "page_metrics",
        sa.Column("id", sa.BigInteger, primary_key=True, autoincrement=True),
        sa.Column(
            "recorded_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("user_hash", sa.String(16), nullable=True),
        sa.Column("route", sa.String(48), nullable=False),
        sa.Column("nav", sa.String(8), nullable=False),
        sa.Column("device", sa.String(8), nullable=False),
        sa.Column("web", sa.String(16), nullable=True),
        sa.Column("ttfb_ms", sa.Integer, nullable=True),
        sa.Column("fcp_ms", sa.Integer, nullable=True),
        sa.Column("lcp_ms", sa.Integer, nullable=True),
        sa.Column("ready_ms", sa.Integer, nullable=True),
        sa.Column("server_ms", sa.Integer, nullable=True),
        sa.Column("api_ms", sa.Integer, nullable=True),
        sa.Column("api_rounds", sa.Integer, nullable=True),
    )
    op.create_index("ix_page_metrics_recorded_at", "page_metrics", ["recorded_at"])


def downgrade() -> None:
    op.drop_index("ix_page_metrics_recorded_at", table_name="page_metrics")
    op.drop_table("page_metrics")

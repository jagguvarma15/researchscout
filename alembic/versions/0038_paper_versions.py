"""paper revisions

Revision ID: 0038
Revises: 0037
Create Date: 2026-12-02

arXiv papers are revised after they are announced, and the connector threw the version
number away on the way in: a paper read at v1 and rewritten at v3 looked the same here.
``papers.version`` is the newest revision seen, and ``paper_versions`` keeps one row per
revision that was fetched, with whether the title and abstract moved against the one before.

Existing rows start with a NULL version. ``scout versions backfill`` fills what the retained
raw payloads still know, and every later fetch fills its own.

The partial index serves the feed's "revised" filter, which reads the dates rather than the
number: arXiv reports a first version with ``updated`` equal to ``published``, so a later
``updated`` marks a revised paper even where the number was never recorded.

"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("papers", sa.Column("version", sa.Integer(), nullable=True))
    op.create_table(
        "paper_versions",
        sa.Column(
            "paper_id",
            sa.String(),
            sa.ForeignKey("papers.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("version", sa.Integer(), primary_key=True),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "observed_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("title_changed", sa.Boolean(), nullable=True),
        sa.Column("abstract_changed", sa.Boolean(), nullable=True),
        sa.Column("comment", sa.Text(), nullable=True),
    )
    op.execute(
        "CREATE INDEX ix_papers_revised ON papers (published_at DESC, id) "
        "WHERE updated_at > published_at"
    )


def downgrade() -> None:
    op.execute("DROP INDEX ix_papers_revised")
    op.drop_table("paper_versions")
    op.drop_column("papers", "version")

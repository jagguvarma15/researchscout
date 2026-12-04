"""the preview pane becomes the default

Revision ID: 0040
Revises: 0039
Create Date: 2026-12-03

The preview pane beside a list was opt-in: an account's stored preferences and a saved
view's layout carried ``split: "on"`` when the reader had turned it on, and nothing
otherwise. It is on for everyone now, so the stored value names the other choice -
``split: "off"`` - and "on" is redundant. This removes it.

Rows that recorded nothing are left alone on purpose: they now mean "the pane is showing",
which is the new default they would have been given anyway.

A layout that held nothing but the pane becomes SQL NULL, the plain list, not an empty
object and not a JSON null.

"""

from __future__ import annotations

from alembic import op

revision = "0040"
down_revision = "0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE users SET prefs = prefs - 'split' WHERE prefs ->> 'split' = 'on'")
    op.execute(
        "UPDATE saved_views SET layout = NULLIF(layout - 'split', '{}'::jsonb) "
        "WHERE layout ->> 'split' = 'on'"
    )


def downgrade() -> None:
    # The meaning turned over, so the way back turns it over again: what says nothing now
    # shows the pane and must say "on"; what says "off" goes back to saying nothing.
    # Preferences that were never synced (NULL) stay that way.
    op.execute(
        "UPDATE users SET prefs = CASE "
        "WHEN prefs ->> 'split' = 'off' THEN prefs - 'split' "
        "ELSE prefs || '{\"split\": \"on\"}'::jsonb END "
        "WHERE prefs IS NOT NULL"
    )
    op.execute(
        "UPDATE saved_views SET layout = CASE "
        "WHEN layout ->> 'split' = 'off' THEN NULLIF(layout - 'split', '{}'::jsonb) "
        "ELSE COALESCE(layout, '{}'::jsonb) || '{\"split\": \"on\"}'::jsonb END"
    )

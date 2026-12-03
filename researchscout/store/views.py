"""Saved views: named feed states an account keeps, in an order it chooses.

A view is the feed's query string plus how the list was arranged. Three rules shape this
module:

- **A dozen per account.** The menu that lists them is a menu, not an archive.
- **Positions are 1..n with no gaps**, kept that way by every write, so the number shown
  beside a view is simply its position.
- **Edits name the revision they were made against.** A view open in two browsers can be
  changed in one while the other still shows the old copy; the second write is refused with
  the current row rather than quietly winning.

Every write takes a row lock on the account first. That serializes one account's changes,
which is what makes "count, then insert" and "shift, then place" safe without a retry loop.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import parse_qsl, urlencode

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from researchscout.store.models import SavedViewRow, UserRow

MAX_VIEWS = 12
MAX_NAME_LENGTH = 60
MAX_QUERY_LENGTH = 2000

#: The feed parameters a view may hold. Anything else in a submitted query string is
#: dropped: ``page`` because a view opens at its first page, ``view`` because a view does
#: not point at a view, and unknown keys because this string is rendered back as a link.
QUERY_KEYS = frozenset(
    {
        "days",
        "year",
        "month",
        "category",
        "subject",
        "topic",
        "keyword",
        "author",
        "venue",
        "min_citations",
        "revised",
        "sort",
    }
)
_MAX_VALUE_LENGTH = 200


class ViewError(Exception):
    """A saved-view write that was refused; ``code`` is what the API reports."""

    code = "invalid"


class ViewNotFound(ViewError):
    code = "not_found"


class ViewNameTaken(ViewError):
    code = "name_taken"


class ViewLimitReached(ViewError):
    code = "limit_reached"


class ViewNameInvalid(ViewError):
    code = "name_invalid"


@dataclass(frozen=True)
class SavedView:
    id: int
    name: str
    query_string: str
    layout: dict[str, Any] | None
    position: int
    revision: int
    updated_at: datetime


class ViewStale(ViewError):
    """The edit was made against an older revision; ``current`` is the row as it stands."""

    code = "stale"

    def __init__(self, current: SavedView) -> None:
        super().__init__(f"view {current.id} is at revision {current.revision}")
        self.current = current


def normalize_query(raw: str) -> str:
    """Reduce a feed query string to the parameters a view keeps, re-encoded.

    Order is preserved, repeats are kept (``topic=nlp&topic=rl`` is two techniques), blank
    values are dropped and long ones are cut. The result is safe to place after ``/?``.
    """
    pairs = [
        (key, value[:_MAX_VALUE_LENGTH])
        for key, value in parse_qsl(raw.lstrip("?"), keep_blank_values=False)
        if key in QUERY_KEYS
    ]
    return urlencode(pairs)[:MAX_QUERY_LENGTH]


def clean_name(raw: str) -> str:
    """A name with its whitespace collapsed; refuses an empty or over-long one."""
    name = " ".join(raw.split())
    if not name or len(name) > MAX_NAME_LENGTH:
        raise ViewNameInvalid(f"a view name is 1 to {MAX_NAME_LENGTH} characters")
    return name


def _view(row: SavedViewRow) -> SavedView:
    return SavedView(
        id=row.id,
        name=row.name,
        query_string=row.query_string,
        layout=row.layout,
        position=row.position,
        revision=row.revision,
        updated_at=row.updated_at,
    )


def _lock_account(session: Session, sub: str) -> None:
    session.execute(select(UserRow.sub).where(UserRow.sub == sub).with_for_update())


def _rows(session: Session, sub: str) -> list[SavedViewRow]:
    return list(
        session.execute(
            select(SavedViewRow)
            .where(SavedViewRow.user_sub == sub)
            .order_by(SavedViewRow.position, SavedViewRow.id)
        )
        .scalars()
        .all()
    )


def _name_taken(session: Session, sub: str, name: str, *, except_id: int | None = None) -> bool:
    stmt = select(SavedViewRow.id).where(
        SavedViewRow.user_sub == sub, func.lower(SavedViewRow.name) == name.lower()
    )
    if except_id is not None:
        stmt = stmt.where(SavedViewRow.id != except_id)
    return session.execute(stmt).first() is not None


def list_views(session: Session, sub: str) -> list[SavedView]:
    """An account's views in its chosen order."""
    return [_view(row) for row in _rows(session, sub)]


def create_view(
    session: Session,
    sub: str,
    *,
    name: str,
    query_string: str = "",
    layout: dict[str, Any] | None = None,
) -> SavedView:
    """Add a view at the end of the list."""
    name = clean_name(name)
    _lock_account(session, sub)
    rows = _rows(session, sub)
    if len(rows) >= MAX_VIEWS:
        raise ViewLimitReached(f"an account keeps at most {MAX_VIEWS} views")
    if _name_taken(session, sub, name):
        raise ViewNameTaken(f"a view named {name!r} already exists")
    row = SavedViewRow(
        user_sub=sub,
        name=name,
        query_string=normalize_query(query_string),
        layout=layout or None,
        position=len(rows) + 1,
        revision=1,
    )
    session.add(row)
    session.flush()
    session.refresh(row)
    return _view(row)


def _owned(session: Session, sub: str, view_id: int) -> SavedViewRow:
    row = session.get(SavedViewRow, view_id)
    # Someone else's view is reported exactly like a missing one.
    if row is None or row.user_sub != sub:
        raise ViewNotFound(f"no view {view_id}")
    return row


def update_view(
    session: Session,
    sub: str,
    view_id: int,
    *,
    revision: int,
    changes: dict[str, Any],
) -> SavedView:
    """Apply the named changes to a view, if ``revision`` is still its current one.

    ``changes`` may carry ``name``, ``query_string``, ``layout`` (None clears it) and
    ``position`` (1-based; out-of-range values are clamped to the ends). Keys that are
    absent are left alone. Every successful call bumps the revision, an empty one included.
    """
    _lock_account(session, sub)
    row = _owned(session, sub, view_id)
    if row.revision != revision:
        raise ViewStale(_view(row))

    if "name" in changes:
        name = clean_name(str(changes["name"]))
        if _name_taken(session, sub, name, except_id=row.id):
            raise ViewNameTaken(f"a view named {name!r} already exists")
        row.name = name
    if "query_string" in changes:
        row.query_string = normalize_query(str(changes["query_string"] or ""))
    if "layout" in changes:
        row.layout = changes["layout"] or None
    if "position" in changes:
        rows = _rows(session, sub)
        target = min(max(int(changes["position"]), 1), len(rows))
        ordered = [other for other in rows if other.id != row.id]
        ordered.insert(target - 1, row)
        for index, other in enumerate(ordered, start=1):
            other.position = index
    row.revision += 1
    row.updated_at = func.now()
    session.flush()
    session.refresh(row)
    return _view(row)


def delete_view(session: Session, sub: str, view_id: int, *, revision: int) -> None:
    """Remove a view, if ``revision`` is still current, and close the gap it leaves."""
    _lock_account(session, sub)
    row = _owned(session, sub, view_id)
    if row.revision != revision:
        raise ViewStale(_view(row))
    position = row.position
    session.delete(row)
    session.flush()
    session.execute(
        update(SavedViewRow)
        .where(SavedViewRow.user_sub == sub, SavedViewRow.position > position)
        .values(position=SavedViewRow.position - 1)
    )


def export_views(session: Session, sub: str) -> list[dict[str, Any]]:
    """An account's views as plain data, for the export."""
    return [
        {
            "name": view.name,
            "query_string": view.query_string,
            "layout": view.layout,
            "position": view.position,
            "updated_at": view.updated_at.isoformat(),
        }
        for view in list_views(session, sub)
    ]


def forget_views(session: Session, sub: str) -> None:
    """Drop every view of one account."""
    session.execute(delete(SavedViewRow).where(SavedViewRow.user_sub == sub))

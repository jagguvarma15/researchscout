"""Per-user reading list. Identity is the caller's ``sub`` claim — no local user table.

Since migration 0030 a save is a library row: reading status, tags, and a note ride the
same (user_sub, paper_id) key. Updates go through ``update_saved`` with an explicit
change dict so "not provided" and "clear this" stay different things, and JSONB values
clear to SQL NULL rather than the JSON-null imposter 0028 had to heal.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import Select, case, delete, func, null, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from researchscout.schema import Paper
from researchscout.store.models import PaperEmbeddingRow, PaperRow, SavedPaperRow
from researchscout.store.papers import get_papers

SAVED_STATUSES = ("to-read", "reading", "done")


@dataclass(frozen=True)
class SavedEntry:
    """One reading-list row with its library fields, ready for the API."""

    paper: Paper
    status: str
    tags: list[str]
    note: str | None
    saved_at: datetime


@dataclass(frozen=True)
class SavedState:
    """What a reader keeps with one saved paper, without the paper itself."""

    status: str
    tags: list[str]
    note: str | None
    saved_at: datetime


def saved_state(session: Session, user_sub: str, paper_id: str) -> SavedState | None:
    """One paper's place in a reader's list, or None when it is not saved.

    A primary-key read: the paper page asks this for the paper it is showing, where it used
    to pull every saved id to answer yes or no and could not say anything more.
    """
    row = session.get(SavedPaperRow, (user_sub, paper_id))
    if row is None:
        return None
    return SavedState(
        status=row.status, tags=list(row.tags or []), note=row.note, saved_at=row.saved_at
    )


def save_paper(session: Session, user_sub: str, paper_id: str) -> bool:
    """Save a paper for a user; returns False when it was already saved (idempotent)."""
    stmt = (
        insert(SavedPaperRow)
        .values(user_sub=user_sub, paper_id=paper_id)
        .on_conflict_do_nothing(index_elements=["user_sub", "paper_id"])
        .returning(SavedPaperRow.paper_id)
    )
    return session.execute(stmt).scalar_one_or_none() is not None


def unsave_paper(session: Session, user_sub: str, paper_id: str) -> bool:
    """Remove a saved paper; returns False when it was not saved (idempotent)."""
    stmt = (
        delete(SavedPaperRow)
        .where(SavedPaperRow.user_sub == user_sub, SavedPaperRow.paper_id == paper_id)
        .returning(SavedPaperRow.paper_id)
    )
    return session.execute(stmt).scalar_one_or_none() is not None


def update_saved(session: Session, user_sub: str, paper_id: str, changes: dict[str, Any]) -> bool:
    """Apply a PATCH's provided fields to one saved row; False when nothing is saved.

    ``changes`` holds exactly the fields the caller provided - an absent key changes
    nothing, an empty tags list or None note clears to SQL NULL.
    """
    allowed = {"status", "tags", "note"}
    unknown = set(changes) - allowed
    if unknown:
        raise ValueError(f"unknown saved fields: {sorted(unknown)}")
    if not changes:
        return session.get(SavedPaperRow, (user_sub, paper_id)) is not None
    values: dict[str, Any] = {}
    for field, value in changes.items():
        values[field] = null() if value in (None, []) else value
    result = session.execute(
        update(SavedPaperRow)
        .where(SavedPaperRow.user_sub == user_sub, SavedPaperRow.paper_id == paper_id)
        .values(**values)
        .returning(SavedPaperRow.paper_id)
    )
    return result.scalar_one_or_none() is not None


def list_saved(
    session: Session,
    user_sub: str,
    *,
    status: str | None = None,
    tag: str | None = None,
    query: str | None = None,
    sort: str = "saved",
    limit: int | None = None,
) -> list[SavedEntry]:
    """A user's reading list with its library fields, filtered and ordered.

    ``sort`` is saved (recency of the save, the default), published, title, or queue. The
    queue is the order a reader works in: what they are in the middle of, then what waits,
    then what is finished, newest save first within each - so its first row is the paper
    to pick up next. The text filter is a plain substring over titles - a library is tens
    of rows, not a corpus. ``limit`` keeps only the first rows of that order: the feed's
    strip shows one, and should not pay for hydrating the rest.
    """
    stmt = _narrowed(
        select(SavedPaperRow, PaperRow.title, PaperRow.published_at)
        .join(PaperRow, PaperRow.id == SavedPaperRow.paper_id)
        .where(SavedPaperRow.user_sub == user_sub),
        tag=tag,
        query=query,
    )
    if status:
        stmt = stmt.where(SavedPaperRow.status == status)
    if sort == "published":
        stmt = stmt.order_by(PaperRow.published_at.desc())
    elif sort == "title":
        stmt = stmt.order_by(PaperRow.title.asc())
    elif sort == "queue":
        place = case(
            (SavedPaperRow.status == "reading", 0),
            (SavedPaperRow.status == "to-read", 1),
            else_=2,
        )
        stmt = stmt.order_by(place, SavedPaperRow.saved_at.desc())
    else:
        stmt = stmt.order_by(SavedPaperRow.saved_at.desc())
    if limit is not None:
        stmt = stmt.limit(limit)
    rows = session.execute(stmt).all()
    papers = get_papers(session, [row.SavedPaperRow.paper_id for row in rows])
    entries: list[SavedEntry] = []
    for row in rows:
        saved = row.SavedPaperRow
        paper = papers.get(saved.paper_id)
        if paper is None:
            continue
        entries.append(
            SavedEntry(
                paper=paper,
                status=saved.status,
                tags=list(saved.tags or []),
                note=saved.note,
                saved_at=saved.saved_at,
            )
        )
    return entries


def _narrowed[T: tuple[Any, ...]](
    stmt: Select[T], *, tag: str | None, query: str | None
) -> Select[T]:
    """The tag and title filters, shared by the list and its counts so they cannot differ."""
    if tag:
        stmt = stmt.where(SavedPaperRow.tags.op("?")(tag))
    if query:
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        stmt = stmt.where(PaperRow.title.ilike(f"%{escaped}%", escape="\\"))
    return stmt


def saved_counts(
    session: Session, user_sub: str, *, tag: str | None = None, query: str | None = None
) -> dict[str, int]:
    """How many of the reader's papers sit in each reading status.

    Narrowed by the tag and the title search but not by status, so each number is what the
    list would hold with that status chosen. Every status is present, zero included.
    """
    stmt = _narrowed(
        select(SavedPaperRow.status, func.count())
        .join(PaperRow, PaperRow.id == SavedPaperRow.paper_id)
        .where(SavedPaperRow.user_sub == user_sub)
        .group_by(SavedPaperRow.status),
        tag=tag,
        query=query,
    )
    counts = dict.fromkeys(SAVED_STATUSES, 0)
    for status, count in session.execute(stmt).all():
        if status in counts:
            counts[status] = count
    return counts


def saved_tags(session: Session, user_sub: str) -> list[str]:
    """Every tag this reader has used, alphabetically - the chips over the library."""
    rows = session.execute(
        select(SavedPaperRow.tags).where(
            SavedPaperRow.user_sub == user_sub, SavedPaperRow.tags.is_not(None)
        )
    ).scalars()
    seen: set[str] = set()
    for tags in rows:
        seen.update(tags or [])
    return sorted(seen)


def saved_vectors(
    session: Session, user_sub: str, model_id: str
) -> list[tuple[str, str, datetime, list[float]]]:
    """(paper_id, title, saved_at, embedding) for the user's saved papers, newest save first.

    Only papers embedded under ``model_id`` return — the profile must live in one vector space.
    """
    rows = session.execute(
        select(
            SavedPaperRow.paper_id,
            PaperRow.title,
            SavedPaperRow.saved_at,
            PaperEmbeddingRow.embedding,
        )
        .join(PaperRow, PaperRow.id == SavedPaperRow.paper_id)
        .join(
            PaperEmbeddingRow,
            (PaperEmbeddingRow.paper_id == SavedPaperRow.paper_id)
            & (PaperEmbeddingRow.model_id == model_id),
        )
        .where(SavedPaperRow.user_sub == user_sub)
        .order_by(SavedPaperRow.saved_at.desc())
    ).all()
    return [
        (paper_id, title, saved_at, list(embedding))
        for paper_id, title, saved_at, embedding in rows
    ]


def saved_paper_ids(session: Session, user_sub: str) -> list[str]:
    """Every paper id this user has saved, newest save first.

    The id-set the feed pages need to light their save buttons, without hydrating the whole
    library (titles, abstracts, tags) the way ``list_saved`` does.
    """
    rows = session.execute(
        select(SavedPaperRow.paper_id)
        .where(SavedPaperRow.user_sub == user_sub)
        .order_by(SavedPaperRow.saved_at.desc())
    ).scalars()
    return list(rows)


def saved_ids(session: Session, user_sub: str, paper_ids: list[str]) -> set[str]:
    """Which of ``paper_ids`` this user has saved (for annotating a feed page)."""
    if not paper_ids:
        return set()
    rows = session.execute(
        select(SavedPaperRow.paper_id).where(
            SavedPaperRow.user_sub == user_sub, SavedPaperRow.paper_id.in_(paper_ids)
        )
    ).scalars()
    return set(rows)

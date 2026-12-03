"""Paper revisions: what was seen of each version, and the backfill from raw payloads.

arXiv replaces a paper in place when its authors revise it, and reports only the newest
version. So this store can only ever know the versions it happened to fetch: the first one a
paper arrived at, and each later one a re-fetch caught. The first version is the exception.
Every arXiv entry carries the original submission date, so a paper first met at v3 still gets
a truthful v1 row; v2 stays unknown and is served as a gap.

Change flags compare a version with the one held here before it, which may be more than one
revision back. They say "different from what this corpus last had", and are NULL when there
was nothing to compare with.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from researchscout.schema import Paper, arxiv_version, normalize_arxiv_id
from researchscout.store.models import ExternalIdRow, PaperRow, PaperVersionRow, RawItemRow

#: Sources whose raw payloads are arXiv Atom entries.
_ARXIV_RAW_SOURCES = ("arxiv", "arxiv_updates")


@dataclass(frozen=True)
class StoredText:
    """What a paper row held before an upsert replaced it."""

    title: str
    abstract: str
    version: int | None


@dataclass(frozen=True)
class PaperVersion:
    version: int
    submitted_at: datetime | None
    observed_at: datetime
    title_changed: bool | None
    abstract_changed: bool | None
    comment: str | None


def stored_text(session: Session, paper_id: str) -> StoredText | None:
    """The title, abstract and version currently stored for a paper, if it is stored."""
    row = session.execute(
        select(PaperRow.title, PaperRow.abstract, PaperRow.version).where(PaperRow.id == paper_id)
    ).one_or_none()
    if row is None:
        return None
    return StoredText(title=row[0], abstract=row[1], version=row[2])


def _insert_version(
    session: Session,
    *,
    paper_id: str,
    version: int,
    submitted_at: datetime | None,
    title_changed: bool | None = None,
    abstract_changed: bool | None = None,
    comment: str | None = None,
) -> bool:
    """Add a version row unless one exists; the first observation of a version stands."""
    stmt = (
        insert(PaperVersionRow)
        .values(
            paper_id=paper_id,
            version=version,
            submitted_at=submitted_at,
            title_changed=title_changed,
            abstract_changed=abstract_changed,
            comment=comment,
        )
        .on_conflict_do_nothing(index_elements=["paper_id", "version"])
        .returning(PaperVersionRow.version)
    )
    return session.execute(stmt).scalar_one_or_none() is not None


def record_version(session: Session, paper: Paper, previous: StoredText | None) -> None:
    """Record the version a paper was just stored at; call after the paper row is written.

    ``previous`` is what the row held before the write (:func:`stored_text`). A paper without
    a version records nothing.
    """
    if paper.version is None:
        return
    if paper.version > 1:
        # The entry's published date is the first version's, whichever version this is.
        _insert_version(session, paper_id=paper.id, version=1, submitted_at=paper.published_at)
    title_changed: bool | None = None
    abstract_changed: bool | None = None
    if previous is not None and previous.version is not None and paper.version > previous.version:
        title_changed = previous.title != paper.title
        abstract_changed = previous.abstract != paper.abstract
    _insert_version(
        session,
        paper_id=paper.id,
        version=paper.version,
        submitted_at=paper.published_at if paper.version == 1 else paper.updated_at,
        title_changed=title_changed,
        abstract_changed=abstract_changed,
        comment=paper.comment,
    )


def list_versions(session: Session, paper_id: str) -> list[PaperVersion]:
    """The versions recorded for a paper, newest first."""
    rows = (
        session.execute(
            select(PaperVersionRow)
            .where(PaperVersionRow.paper_id == paper_id)
            .order_by(PaperVersionRow.version.desc())
        )
        .scalars()
        .all()
    )
    return [
        PaperVersion(
            version=row.version,
            submitted_at=row.submitted_at,
            observed_at=row.observed_at,
            title_changed=row.title_changed,
            abstract_changed=row.abstract_changed,
            comment=row.comment,
        )
        for row in rows
    ]


@dataclass
class BackfillSummary:
    payloads: int = 0
    papers: int = 0
    versions: int = 0
    unknown: int = 0


@dataclass(frozen=True)
class _Seen:
    """One version as a raw payload described it; the text is kept as digests only."""

    version: int
    title: str
    abstract: str
    published: datetime | None
    updated: datetime | None
    comment: str | None


def _digest(text: object) -> str:
    """A fingerprint of whitespace-collapsed text, the form the connector stores."""
    squashed = " ".join(str(text or "").split())
    return hashlib.sha1(squashed.encode("utf-8"), usedforsecurity=False).hexdigest()


def _parse_dt(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _fold(seen: dict[str, dict[int, _Seen]], payloads: Iterable[dict[str, object]]) -> None:
    """Fold raw arXiv payloads into arxiv id -> version -> the first payload at that version."""
    for payload in payloads:
        raw_id = str(payload.get("id") or "").rstrip("/").rsplit("/", 1)[-1]
        version = arxiv_version(raw_id)
        if not raw_id or version is None:
            continue
        versions = seen.setdefault(normalize_arxiv_id(raw_id), {})
        if version in versions:
            continue
        versions[version] = _Seen(
            version=version,
            title=_digest(payload.get("title")),
            abstract=_digest(payload.get("summary")),
            published=_parse_dt(payload.get("published")),
            updated=_parse_dt(payload.get("updated")),
            comment=(str(payload["comment"]) if payload.get("comment") else None),
        )


def backfill_versions(session: Session, *, batch: int = 5000) -> BackfillSummary:
    """Fill versions from the raw arXiv payloads still retained. No network.

    Raw payloads are pruned past their retention window, so this reaches back only that far;
    older papers keep a NULL version until something fetches them again. Running it twice
    changes nothing the second time. Change flags here compare consecutive versions the
    payloads show, which is the same question the live path asks of the stored row.
    """
    summary = BackfillSummary()
    # Folded a batch at a time: a month of payloads is too much to hold as text at once.
    seen: dict[str, dict[int, _Seen]] = {}
    last_id = 0
    while True:
        rows = session.execute(
            select(RawItemRow.id, RawItemRow.payload)
            .where(RawItemRow.source.in_(_ARXIV_RAW_SOURCES), RawItemRow.id > last_id)
            .order_by(RawItemRow.id)
            .limit(batch)
        ).all()
        if not rows:
            break
        last_id = rows[-1][0]
        summary.payloads += len(rows)
        _fold(seen, (payload for _, payload in rows))

    if not seen:
        return summary
    arxiv_ids = list(seen)
    paper_of: dict[str, str] = {}
    for start in range(0, len(arxiv_ids), batch):
        chunk = arxiv_ids[start : start + batch]
        paper_of.update(
            (value, paper_id)
            for value, paper_id in session.execute(
                select(ExternalIdRow.value, ExternalIdRow.paper_id).where(
                    ExternalIdRow.scheme == "arxiv", ExternalIdRow.value.in_(chunk)
                )
            ).all()
        )

    for arxiv_id, versions in seen.items():
        paper_id = paper_of.get(arxiv_id)
        if paper_id is None:
            summary.unknown += 1
            continue
        summary.papers += 1
        ordered = [versions[number] for number in sorted(versions)]
        first = ordered[0]
        if first.version > 1 and first.published is not None:
            summary.versions += _insert_version(
                session, paper_id=paper_id, version=1, submitted_at=first.published
            )
        before: _Seen | None = None
        for item in ordered:
            summary.versions += _insert_version(
                session,
                paper_id=paper_id,
                version=item.version,
                submitted_at=item.published if item.version == 1 else item.updated,
                title_changed=(before.title != item.title) if before else None,
                abstract_changed=(before.abstract != item.abstract) if before else None,
                comment=item.comment,
            )
            before = item
        newest = ordered[-1].version
        session.execute(
            update(PaperRow)
            .where(
                PaperRow.id == paper_id,
                func.coalesce(PaperRow.version, 0) < newest,
            )
            .values(version=newest)
        )
    return summary

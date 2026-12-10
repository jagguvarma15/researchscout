"""Public paper endpoints: recency feed, faceted filtering, semantic search, and detail."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from researchscout.api.auth import User, optional_user
from researchscout.api.deps import get_embedder, get_session
from researchscout.api.schemas import (
    PaperList,
    PaperSummary,
    PaperVersionInfo,
    PaperVersions,
    RelatedPapers,
)
from researchscout.api.timing import search_timing
from researchscout.embed.base import Embedder
from researchscout.retrieve.search import retrieve
from researchscout.schema import Paper
from researchscout.score import breakthrough, breakthrough_many
from researchscout.store.account import dismissed_papers
from researchscout.store.citations import citing_ids_for, references_cached
from researchscout.store.facets import PaperFacets
from researchscout.store.models import ExternalIdRow, PaperEmbeddingRow, PaperRow
from researchscout.store.papers import count_papers, get_paper, get_papers, list_papers
from researchscout.store.vectors import search as vector_search
from researchscout.store.versions import list_versions
from researchscout.taxonomy import all_subjects, all_topics

router = APIRouter(tags=["papers"])

# How much neighborhood one paper page shows per section. The citation graph can hold far
# more; a related list past this stops being a recommendation and becomes a bibliography.
_RELATED_GRAPH_LIMIT = 12
_RELATED_SIMILAR_LIMIT = 6


def _validated(values: list[str] | None, *, axis: Literal["subject", "topic"]) -> list[str] | None:
    """Reject unknown facet keys rather than silently returning nothing.

    A mistyped ``subject=machinelearning`` that quietly matched no papers reads as "there are
    none", which is a worse answer than being told the key does not exist.
    """
    if not values:
        return None
    known = {item.key for item in (all_subjects() if axis == "subject" else all_topics())}
    unknown = sorted(set(values) - known)
    if unknown:
        raise HTTPException(
            status_code=422,
            detail=f"unknown {axis}: {', '.join(unknown)}; available: {', '.join(sorted(known))}",
        )
    return values


@router.get("/papers")
def papers_index(
    response: Response,
    session: Annotated[Session, Depends(get_session)],
    embedder: Annotated[Embedder, Depends(get_embedder)],
    user: Annotated[User | None, Depends(optional_user)] = None,
    q: Annotated[str | None, Query(max_length=500)] = None,
    days: Annotated[int | None, Query(ge=1, le=365)] = None,
    year: Annotated[int | None, Query(ge=2007, le=2100)] = None,
    month: Annotated[int | None, Query(ge=1, le=12)] = None,
    category: Annotated[list[str] | None, Query()] = None,
    subject: Annotated[list[str] | None, Query()] = None,
    topic: Annotated[list[str] | None, Query()] = None,
    author: Annotated[str | None, Query(max_length=100)] = None,
    venue: Annotated[str | None, Query(max_length=100)] = None,
    keyword: Annotated[list[str] | None, Query()] = None,
    min_citations: Annotated[int | None, Query(ge=0)] = None,
    revised: Annotated[bool | None, Query()] = None,
    arrived_since: Annotated[datetime | None, Query()] = None,
    sort: Annotated[Literal["newest", "citations", "activity"], Query()] = "newest",
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> PaperList:
    """List papers filtered by facets and ordered by ``sort``, or ranked against ``q``.

    ``subject`` names a field (repeat it to widen); ``topic`` names a technique. Values within
    an axis are alternatives and the axes narrow each other, so ``subject=ai&topic=rl`` means
    machine learning papers about reinforcement learning. ``revised=true`` keeps only papers
    their authors have revised since first submitting them. ``arrived_since`` keeps only
    papers this corpus first stored at or after that moment (a time without a zone is read
    as UTC), which is how a returning reader asks for what is new to them; each item's
    ``arrived_at`` is the moment it compares.

    Under ``q`` the facets still apply to both retrieval legs, but ``sort``/``offset`` are
    inert and ``total`` is null — search returns at most ``limit`` ranked results. A search
    response also says where its time went: ``Server-Timing`` names each part (embed, vector,
    lexical, chunks, hydrate, signals) beside the request's total.

    A signed-in caller's dismissed papers are left out of the feed. Out of the feed only: a
    dismissal says "not in my list of what is new", not "hide this from me", so searching for
    one still finds it and its own page still opens.
    """
    if month is not None and year is None:
        raise HTTPException(status_code=422, detail="month requires year")
    if days is not None and year is not None:
        raise HTTPException(status_code=422, detail="days and year are mutually exclusive")

    facets = PaperFacets(
        days=days,
        year=year,
        month=month,
        categories=category or None,
        subjects=_validated(subject, axis="subject"),
        topics=_validated(topic, axis="topic"),
        author=author,
        venue=venue,
        keywords=keyword or None,
        min_citations=min_citations,
        revised=revised or None,
        arrived_since=(
            arrived_since.replace(tzinfo=UTC)
            if arrived_since is not None and arrived_since.tzinfo is None
            else arrived_since
        ),
    )
    if q:
        # The feed's search box stays on the fast first-stage path; ask/chat rerank instead.
        timings: dict[str, float] = {}
        results = retrieve(
            session, embedder, q, k=limit, facets=facets, use_rerank=False, timings=timings
        )
        response.headers["Server-Timing"] = search_timing(timings)
        items = [PaperSummary.from_paper(item.paper, score=item.score) for item in results]
        return PaperList(items=items, total=None, limit=limit, offset=offset)

    if user is not None:
        # Applied in the query rather than by filtering the response, so the count, the pager
        # and the page agree - dropping rows afterwards leaves short pages and a total that
        # promises papers the reader never sees.
        facets = replace(facets, exclude=dismissed_papers(session, user.sub) or None)

    papers = list_papers(session, facets=facets, sort=sort, limit=limit, offset=offset)
    items = [PaperSummary.from_paper(paper) for paper in papers]
    return PaperList(items=items, total=count_papers(session, facets), limit=limit, offset=offset)


def _resolve_arxiv_ids(session: Session, arxiv_ids: list[str]) -> list[str]:
    """Canonical ids of stored papers behind these arXiv ids (order preserved, misses dropped)."""
    if not arxiv_ids:
        return []
    rows = session.execute(
        select(ExternalIdRow.value, ExternalIdRow.paper_id).where(
            ExternalIdRow.scheme == "arxiv", ExternalIdRow.value.in_(arxiv_ids)
        )
    ).all()
    by_arxiv = {value: paper_id for value, paper_id in rows}
    return [by_arxiv[value] for value in arxiv_ids if value in by_arxiv]


@router.get("/papers/{paper_id:path}/related")
def paper_related(
    paper_id: str,
    session: Annotated[Session, Depends(get_session)],
    embedder: Annotated[Embedder, Depends(get_embedder)],
) -> RelatedPapers:
    """The paper's neighborhood: stored works it references, stored works citing it, and its
    embedding nearest neighbors. Registered before the detail route so the ``:path``
    converter there never swallows the ``/related`` suffix.
    """
    paper = get_paper(session, paper_id)
    if paper is None:
        raise HTTPException(status_code=404, detail=f"unknown paper id: {paper_id}")

    reference_ids = _resolve_arxiv_ids(session, references_cached(session, paper.id) or [])
    reference_ids = reference_ids[:_RELATED_GRAPH_LIMIT]

    arxiv = paper.external_ids.get("arxiv")
    citing_ids = citing_ids_for(session, arxiv)[:_RELATED_GRAPH_LIMIT] if arxiv else []

    vector = session.execute(
        select(PaperEmbeddingRow.embedding).where(
            PaperEmbeddingRow.paper_id == paper.id,
            PaperEmbeddingRow.model_id == embedder.model_id,
        )
    ).scalar_one_or_none()
    similar_ids: list[str] = []
    if vector is not None:
        hits = vector_search(
            session,
            list(vector),
            model_id=embedder.model_id,
            k=_RELATED_SIMILAR_LIMIT + 1,
            where=PaperRow.id != paper.id,
        )
        similar_ids = [hit_id for hit_id, _ in hits[:_RELATED_SIMILAR_LIMIT]]

    every_id = list(dict.fromkeys([*reference_ids, *citing_ids, *similar_ids]))
    papers = get_papers(session, every_id)
    boosts = breakthrough_many(session, list(papers))

    def summaries(ids: list[str]) -> list[PaperSummary]:
        found: list[Paper] = [papers[pid] for pid in ids if pid in papers]
        return [
            PaperSummary.from_paper(item, score=boosts[item.id].total or None) for item in found
        ]

    return RelatedPapers(
        references=summaries(reference_ids),
        cited_by=summaries(citing_ids),
        similar=summaries(similar_ids),
    )


@router.get("/papers/{paper_id:path}/versions")
def paper_versions(
    paper_id: str,
    session: Annotated[Session, Depends(get_session)],
) -> PaperVersions:
    """The revisions recorded for a paper, newest first. Registered before the detail route
    for the same reason as ``/related``.

    A paper whose version was never recorded answers with an empty history rather than 404:
    the paper exists, and "nothing known" is the truthful reading.
    """
    paper = get_paper(session, paper_id)
    if paper is None:
        raise HTTPException(status_code=404, detail=f"unknown paper id: {paper_id}")
    arxiv = paper.external_ids.get("arxiv")
    return PaperVersions(
        current=paper.version,
        items=[
            PaperVersionInfo(
                version=item.version,
                submitted_at=item.submitted_at,
                observed_at=item.observed_at,
                title_changed=item.title_changed,
                abstract_changed=item.abstract_changed,
                comment=item.comment,
                url=f"https://arxiv.org/abs/{arxiv}v{item.version}" if arxiv else None,
            )
            for item in list_versions(session, paper.id)
        ],
    )


@router.get("/papers/{paper_id:path}")
def paper_detail(
    paper_id: str,
    session: Annotated[Session, Depends(get_session)],
) -> PaperSummary:
    """One paper by canonical id (``:path`` because ids like DOIs contain slashes).

    Carries the paper's own breakthrough momentum in ``score`` so the page can draw its
    signal meter without re-searching for itself.
    """
    paper = get_paper(session, paper_id)
    if paper is None:
        raise HTTPException(status_code=404, detail=f"unknown paper id: {paper_id}")
    return PaperSummary.from_paper(paper, score=breakthrough(session, paper.id).total or None)

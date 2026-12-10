"""Authority-weighted hybrid retrieval: vector + lexical legs fused by RRF, freshness-aware.

The algorithm, in order:

1. **Hard freshness filter** — the date window is a correctness property, not a soft penalty; a
   paper outside the window is never returned. Category filters apply to both legs the same way.
2. **Two retrieval legs** over the filtered pool: pgvector cosine ANN on the query embedding, and
   Postgres full-text search (``websearch_to_tsquery`` + ``ts_rank_cd`` over the generated,
   title-weighted ``search_tsv`` column). Each leg contributes its top ``_LEG_K`` candidates.
   With ``RS_CHUNK_RETRIEVAL`` on, a third leg searches full-text chunks (pooled to papers by
   best chunk), surfacing papers whose key content never appears in title or abstract.
3. **Reciprocal Rank Fusion** — a candidate's fused score is ``sum(1 / (60 + rank))`` across the
   legs it appears in (rank is 1-based). RRF needs no score calibration between cosine distance
   and ts_rank, and papers found by both legs float upward.
4. **Recency and breakthrough reweighting** — the fused score is multiplied by the exponential
   recency weight and by ``1 + breakthrough_score``, a momentum-aware boost over the paper's signal
   series (citations, trending rank, code stars). With no signals the boost is 0, so ranking falls
   back to recency; with only static citations it reduces to ``1 + log1p(citations)`` — the prior
   behaviour, recovered as a special case.
5. **Optional cross-encoder rerank** — when ``RS_RERANK_ENABLED`` is set, the top first-stage
   candidates are re-scored by a cross encoder that reads the query and paper together; its
   relevance replaces the RRF term while the recency-and-breakthrough prior is kept. Off by
   default, so the four steps above are the standard path. Callers on a latency budget (the
   feed's search box) pass ``use_rerank=False`` to skip the pass even when the flag is on;
   ask/chat keep the precise path.

If the query yields no tsquery lexemes (stopwords only) or the lexical leg errors, retrieval
degrades gracefully to vector-only.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, replace
from datetime import UTC, datetime

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from researchscout.config import get_settings
from researchscout.embed.base import Embedder
from researchscout.embed.query_cache import cached_query_vector
from researchscout.rerank import Candidate, get_reranker, rerank
from researchscout.schema import Paper
from researchscout.score import breakthrough_many
from researchscout.store.chunks import search_chunks
from researchscout.store.facets import PaperFacets, facets_where
from researchscout.store.lexical import lexical_search
from researchscout.store.papers import get_papers
from researchscout.store.vectors import search as vector_search

_DEFAULT_HALF_LIFE_DAYS = 14.0
_LEG_K = 40
_RRF_K = 60


@dataclass
class ScoredPaper:
    paper: Paper
    score: float
    distance: float
    # The raw cross-encoder relevance in [0, 1], before the prior multiply — the only
    # absolute match signal. None when reranking is off (scores are rank-based then).
    relevance: float | None = None
    # The recency-and-breakthrough prior already folded into ``score``, kept separately
    # so downstream fusion (the agentic path) can re-fuse ranks without losing it. The
    # default covers hand-built instances (the reference hop, tests).
    prior: float = 1.0


def _ms(since: float, until: float) -> float:
    return round((until - since) * 1000.0, 1)


def _recency_weight(published_at: datetime, half_life_days: float) -> float:
    age_days = max((datetime.now(UTC) - published_at).total_seconds() / 86400.0, 0.0)
    return math.exp(-age_days / half_life_days)


def retrieve(
    session: Session,
    embedder: Embedder,
    query: str,
    *,
    k: int = 10,
    days: int | None = None,
    categories: list[str] | None = None,
    facets: PaperFacets | None = None,
    half_life_days: float = _DEFAULT_HALF_LIFE_DAYS,
    use_rerank: bool = True,
    query_vector: list[float] | None = None,
    timings: dict[str, float] | None = None,
) -> list[ScoredPaper]:
    """Up to ``k`` in-window papers, ranked by RRF x recency x breakthrough, optionally reranked.

    ``facets`` filters both retrieval legs; the legacy ``days``/``categories`` kwargs fold into
    it. The hard freshness window applies unless the facets already bound time (a year/month
    window replaces it). ``use_rerank=False`` skips the cross-encoder pass regardless of the
    ``RS_RERANK_ENABLED`` flag (the None reranker path is a pure pass-through). A caller that
    already embedded the query passes ``query_vector`` to skip the duplicate embed, and a
    query this embedder has seen lately is answered from memory (embed/query_cache.py); a
    ``timings`` dict, when given, is filled with embed_ms/legs_ms/rerank_ms, and with the
    parts legs_ms is made of: vector_ms, lexical_ms, chunks_ms, hydrate_ms and signals_ms.
    """
    settings = get_settings()
    if facets is None:
        facets = PaperFacets(days=days, categories=categories)
    if facets.days is None and facets.year is None:
        facets = replace(facets, days=settings.freshness_days)
    where = facets_where(facets)

    started = time.perf_counter()
    if query_vector is None:
        query_vector = cached_query_vector(embedder, query)
    embed_done = time.perf_counter()
    vector_hits = vector_search(
        session, query_vector, model_id=embedder.model_id, k=_LEG_K, where=where
    )
    vector_done = time.perf_counter()
    try:
        lexical_hits = lexical_search(session, query, k=_LEG_K, where=where)
    except SQLAlchemyError:
        session.rollback()
        lexical_hits = []
    lexical_done = time.perf_counter()
    chunk_hits: list[tuple[str, float]] = []
    if settings.chunk_retrieval:
        try:
            chunk_hits = search_chunks(
                session, query_vector, model_id=embedder.model_id, k=_LEG_K, where=where
            )
        except SQLAlchemyError:
            session.rollback()
    chunks_done = time.perf_counter()

    fused: dict[str, float] = {}
    for hits in (vector_hits, lexical_hits, chunk_hits):
        for rank, (paper_id, _leg_score) in enumerate(hits, start=1):
            fused[paper_id] = fused.get(paper_id, 0.0) + 1.0 / (_RRF_K + rank)

    # A chunk-only hit still has a measured distance; the abstract-level one wins when both exist.
    distances = {**dict(chunk_hits), **dict(vector_hits)}
    # Hydrate every fused candidate in three grouped queries, not one round-trip per paper.
    papers = get_papers(session, list(fused))
    hydrate_done = time.perf_counter()
    boosts = breakthrough_many(session, list(papers))
    signals_done = time.perf_counter()
    candidates: list[Candidate] = []
    lookup: dict[str, tuple[Paper, float, float]] = {}
    for paper_id, rrf_score in fused.items():
        paper = papers.get(paper_id)
        if paper is None:
            continue
        prior = _recency_weight(paper.published_at, half_life_days) * (1.0 + boosts[paper_id].total)
        candidates.append(
            Candidate(
                key=paper_id,
                text=f"{paper.title}\n\n{paper.abstract}",
                prior=prior,
                first_stage=rrf_score * prior,
            )
        )
        # Lexical-only hits have no measured cosine distance; report the maximum.
        lookup[paper_id] = (paper, distances.get(paper_id, 1.0), prior)

    legs_done = time.perf_counter()
    reranker = get_reranker() if use_rerank else None
    ranked = rerank(query, candidates, reranker, top_n=max(settings.rerank_top_n, k))
    if timings is not None:
        timings["embed_ms"] = _ms(started, embed_done)
        timings["legs_ms"] = _ms(embed_done, legs_done)
        timings["rerank_ms"] = _ms(legs_done, time.perf_counter())
        # The same stretch as legs_ms, split by what was being waited on.
        timings["vector_ms"] = _ms(embed_done, vector_done)
        timings["lexical_ms"] = _ms(vector_done, lexical_done)
        timings["chunks_ms"] = _ms(lexical_done, chunks_done)
        timings["hydrate_ms"] = _ms(chunks_done, hydrate_done)
        timings["signals_ms"] = _ms(hydrate_done, signals_done)
    return [
        ScoredPaper(
            paper=lookup[key][0],
            score=score,
            distance=lookup[key][1],
            relevance=relevance,
            prior=lookup[key][2],
        )
        for key, score, relevance in ranked
    ][:k]

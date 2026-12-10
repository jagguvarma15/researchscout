"""Full-text search leg over the generated ``papers.search_tsv`` column (migration 0007).

The column weights title lexemes above abstract lexemes, so ``ts_rank_cd`` favours papers whose
titles carry the query terms. ``websearch_to_tsquery`` parses free-form user input (quoted
phrases, ``-`` negation) and never raises on odd input — a query with no usable lexemes simply
matches nothing.

Ranking is the expensive half. ``ts_rank_cd`` has to read a paper's whole search vector, and
the vector is stored out of line, so ranking every match costs several page reads per paper. A
common word ("learning", "model") matches a fifth of the corpus, and ranking all of it made a
one-word search many times slower than a two-word one. The search therefore ranks a bounded
pool: the newest ``RS_LEXICAL_RANK_POOL`` matches. Newest, because retrieval multiplies every
score by a recency weight afterwards, so an older match would have to outrank a newer one by a
wide margin to survive anyway. A query with fewer matches than the pool is ranked exactly as
before.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import ColumnClause, ColumnElement, Select, func, literal_column, select
from sqlalchemy.orm import Session

from researchscout.config import get_settings
from researchscout.store.models import PaperRow

_SEARCH_TSV: ColumnClause[Any] = literal_column("papers.search_tsv")


def ranked_statement(
    tsquery: ColumnElement[Any],
    *,
    k: int,
    where: ColumnElement[bool] | None,
    pool: int,
) -> Select[tuple[str, float]]:
    """The ranking query: the ``k`` best of the newest ``pool`` matches.

    ``pool`` of 0 ranks every match, which is the query this module ran before the pool
    existed. Otherwise the inner query picks the newest matches without touching a search
    vector's contents beyond the match itself, and only the outer query ranks. The inner
    ``LIMIT`` is what keeps the two apart: Postgres does not flatten a limited subquery, so
    ``ts_rank_cd`` runs on the pool and nothing else.
    """
    matches = _SEARCH_TSV.op("@@")(tsquery)
    if pool <= 0:
        rank = func.ts_rank_cd(_SEARCH_TSV, tsquery)
        everything = select(PaperRow.id, rank.label("rank")).where(matches)
        if where is not None:
            everything = everything.where(where)
        return everything.order_by(rank.desc()).limit(k)

    inner = select(PaperRow.id.label("id"), _SEARCH_TSV.label("search_tsv")).where(matches)
    if where is not None:
        inner = inner.where(where)
    # The same ordering as ix_papers_published_at, so a common word can be answered by walking
    # that index from the newest paper down and stopping once the pool is full.
    newest = (
        inner.order_by(PaperRow.published_at.desc(), PaperRow.id)
        .limit(max(pool, k))
        .subquery("newest")
    )
    rank = func.ts_rank_cd(newest.c.search_tsv, tsquery)
    return select(newest.c.id, rank.label("rank")).order_by(rank.desc()).limit(k)


def lexical_search(
    session: Session,
    query: str,
    *,
    k: int = 10,
    where: ColumnElement[bool] | None = None,
    pool: int | None = None,
) -> list[tuple[str, float]]:
    """Return up to ``k`` (paper_id, ts_rank_cd) pairs matching the query, best first.

    Returns an empty list when the query yields no tsquery lexemes (stopwords only,
    punctuation, and so on), so callers can treat "nothing lexical" uniformly. ``pool``
    overrides ``RS_LEXICAL_RANK_POOL`` for one call; 0 ranks every match.
    """
    tsquery = func.websearch_to_tsquery("english", query)
    lexemes = session.execute(select(func.numnode(tsquery))).scalar_one()
    if int(lexemes) == 0:
        return []

    if pool is None:
        pool = get_settings().lexical_rank_pool
    stmt = ranked_statement(tsquery, k=k, where=where, pool=pool)
    return [(paper_id, float(score)) for paper_id, score in session.execute(stmt)]

"""The full-text leg ranks a bounded pool of the newest matches, not every match."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import func, text
from sqlalchemy.orm import Session

from researchscout.schema import Author, Paper
from researchscout.store.facets import PaperFacets, facets_where
from researchscout.store.lexical import lexical_search, ranked_statement
from researchscout.store.papers import upsert_paper

pytestmark = pytest.mark.integration


def _paper(arxiv: str, title: str, days_ago: float, category: str = "cs.LG") -> Paper:
    return Paper(
        id=f"arxiv:{arxiv}",
        external_ids={"arxiv": arxiv},
        title=title,
        abstract="x",
        authors=[Author(name="A")],
        categories=[category],
        published_at=datetime.now(UTC) - timedelta(days=days_ago),
        source="arxiv",
    )


def _store(session: Session, papers: list[Paper]) -> None:
    for paper in papers:
        upsert_paper(session, paper)
    session.flush()


def _aging_matches(session: Session) -> None:
    """Six papers that all match "quantization"; the oldest matches it hardest."""
    _store(
        session,
        [_paper(f"2501.0000{i}", f"Quantization study {i}", days_ago=i) for i in range(1, 6)]
        + [_paper("2501.00009", "Quantization quantization quantization", days_ago=9)],
    )


def test_a_query_with_fewer_matches_than_the_pool_ranks_as_before(session: Session) -> None:
    _aging_matches(session)
    everything = lexical_search(session, "quantization", k=10, pool=0)
    pooled = lexical_search(session, "quantization", k=10, pool=50)
    assert len(everything) == 6
    assert dict(pooled) == pytest.approx(dict(everything))
    assert pooled[0][0] == everything[0][0] == "arxiv:2501.00009"


def test_only_the_newest_matches_are_ranked(session: Session) -> None:
    _aging_matches(session)
    # The strongest match is also the oldest. Ranking everything finds it first; a pool of
    # three never reads it, because three newer papers fill the pool.
    assert lexical_search(session, "quantization", k=3, pool=0)[0][0] == "arxiv:2501.00009"
    pooled = [paper_id for paper_id, _ in lexical_search(session, "quantization", k=3, pool=3)]
    assert sorted(pooled) == ["arxiv:2501.00001", "arxiv:2501.00002", "arxiv:2501.00003"]


def test_the_pool_is_filled_after_the_filter_not_before(session: Session) -> None:
    # Two new matches in another category must not take the pool's places from the two
    # older ones the caller asked for.
    _store(
        session,
        [
            _paper("2502.00001", "Quantization elsewhere", 1, "cs.AI"),
            _paper("2502.00002", "Quantization elsewhere again", 2, "cs.AI"),
            _paper("2502.00003", "Quantization here", 5),
            _paper("2502.00004", "Quantization here too", 6),
        ],
    )
    where = facets_where(PaperFacets(days=30, categories=["cs.LG"]))
    hits = lexical_search(session, "quantization", k=2, where=where, pool=2)
    found = {paper_id for paper_id, _ in hits}
    assert found == {"arxiv:2502.00003", "arxiv:2502.00004"}


def test_asking_for_more_than_the_pool_widens_it(session: Session) -> None:
    _aging_matches(session)
    assert len(lexical_search(session, "quantization", k=6, pool=2)) == 6


def test_the_default_pool_comes_from_settings(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from researchscout.config import get_settings

    _aging_matches(session)
    monkeypatch.setenv("RS_LEXICAL_RANK_POOL", "3")
    get_settings.cache_clear()
    pooled = [paper_id for paper_id, _ in lexical_search(session, "quantization", k=3)]
    assert "arxiv:2501.00009" not in pooled
    monkeypatch.setenv("RS_LEXICAL_RANK_POOL", "0")
    get_settings.cache_clear()
    assert lexical_search(session, "quantization", k=3)[0][0] == "arxiv:2501.00009"


def test_a_query_of_stopwords_matches_nothing(session: Session) -> None:
    _aging_matches(session)
    assert lexical_search(session, "the of and", k=5) == []


def _node_types(plan: dict[str, Any]) -> list[str]:
    types = [plan["Node Type"]]
    for child in plan.get("Plans", []):
        types.extend(_node_types(child))
    return types


def _plan(session: Session, pool: int) -> dict[str, Any]:
    tsquery = func.websearch_to_tsquery("english", "quantization")
    statement = ranked_statement(tsquery, k=40, where=None, pool=pool)
    compiled = statement.compile(dialect=session.get_bind().dialect)
    rows = session.connection().exec_driver_sql(
        "EXPLAIN (FORMAT JSON) " + str(compiled), compiled.params
    )
    plan: dict[str, Any] = rows.scalar_one()[0]["Plan"]
    return plan


def test_ranking_happens_above_the_pool_limit(session: Session) -> None:
    """The plan keeps two limits apart: the pool's, and above it the ranked page's.

    This is the property the speed rests on. If Postgres ever merged the inner query into
    the outer one, ``ts_rank_cd`` would run on every match again and the second ``Limit``
    would be gone.
    """
    _aging_matches(session)
    session.execute(text("ANALYZE papers"))
    pooled = _node_types(_plan(session, pool=400))
    assert pooled[0] == "Limit"
    assert pooled.count("Limit") == 2
    # Something sorts by rank between the two limits.
    assert "Sort" in pooled[: len(pooled) - pooled[::-1].index("Limit") - 1]
    assert _node_types(_plan(session, pool=0)).count("Limit") == 1

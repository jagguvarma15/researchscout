from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.orm import Session

from researchscout.embed.base import Embedder
from researchscout.retrieve.search import retrieve
from researchscout.schema import Author, Paper, Signal, SignalType
from researchscout.store.papers import upsert_paper
from researchscout.store.signals import append_signal
from researchscout.store.vectors import index_papers

pytestmark = pytest.mark.integration

DIM = 384


def _onehot(i: int) -> list[float]:
    vector = [0.0] * DIM
    vector[i] = 1.0
    return vector


class MockEmbedder(Embedder):
    model_id = "mock-v1"
    dim = DIM

    def __init__(self, mapping: dict[str, list[float]]) -> None:
        self._mapping = mapping

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [self._mapping[text] for text in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._mapping[text]


def _paper(arxiv: str, title: str, days_ago: int, category: str = "cs.LG") -> Paper:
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


def _setup(session: Session) -> MockEmbedder:
    rows = [
        ("2401.00001", "Recent", 2, "cs.LG", 0),
        ("2401.00002", "Older", 20, "cs.LG", 0),
        ("2401.00003", "Stale", 100, "cs.LG", 0),
        ("2401.00004", "Other", 2, "cs.AI", 1),
    ]
    mapping: dict[str, list[float]] = {"q": _onehot(0)}
    for arxiv, title, days_ago, category, slot in rows:
        upsert_paper(session, _paper(arxiv, title, days_ago, category))
        mapping[f"{title}\n\nx"] = _onehot(slot)
    session.flush()
    embedder = MockEmbedder(mapping)
    index_papers(session, embedder)
    return embedder


def test_freshness_window_excludes_stale(session: Session) -> None:
    embedder = _setup(session)
    ids = [item.paper.id for item in retrieve(session, embedder, "q", k=10, days=30)]
    assert "arxiv:2401.00003" not in ids  # 100 days old, outside the window
    assert "arxiv:2401.00001" in ids


def test_recency_reweighting_ranks_newer_first(session: Session) -> None:
    embedder = _setup(session)
    results = retrieve(session, embedder, "q", k=10, days=30)
    ids = [item.paper.id for item in results]
    # Recent and Older are equally similar (same vector); recency puts Recent first.
    assert ids.index("arxiv:2401.00001") < ids.index("arxiv:2401.00002")
    assert results[0].paper.id == "arxiv:2401.00001"


def test_category_filter(session: Session) -> None:
    embedder = _setup(session)
    results = retrieve(session, embedder, "q", k=10, days=30, categories=["cs.AI"])
    ids = [item.paper.id for item in results]
    assert ids == ["arxiv:2401.00004"]


def _setup_hybrid(session: Session) -> MockEmbedder:
    """Three same-age papers: two near-duplicates (same vector) and one lexical target."""
    rows = [
        ("2402.00001", "Gradient descent dynamics", 0),
        ("2402.00002", "Gradient descent convergence", 0),
        ("2402.00003", "Sparse quantization tricks", 1),
    ]
    # Both query vectors are orthogonal to the quantization paper's document vector, so any
    # ranking of it above the others must come from the lexical leg, not similarity.
    mapping: dict[str, list[float]] = {"q": _onehot(0), "quantization": _onehot(2)}
    for arxiv, title, slot in rows:
        upsert_paper(session, _paper(arxiv, title, 2))
        mapping[f"{title}\n\nx"] = _onehot(slot)
    session.flush()
    embedder = MockEmbedder(mapping)
    index_papers(session, embedder)
    return embedder


def test_lexical_match_ranks_first_despite_orthogonal_vector(session: Session) -> None:
    embedder = _setup_hybrid(session)
    results = retrieve(session, embedder, "quantization", k=10, days=30)
    ids = [item.paper.id for item in results]
    assert "arxiv:2402.00003" in ids
    # RRF: the lexical hit collects contributions from both legs and floats to the top.
    assert ids[0] == "arxiv:2402.00003"


def test_selective_filter_still_fills_the_candidate_pool(session: Session) -> None:
    """A facet filter must not starve the vector leg: every in-filter paper comes back."""
    mapping: dict[str, list[float]] = {"q": _onehot(0)}
    for i in range(30):
        category = "cs.AI" if i < 5 else "cs.LG"
        paper = _paper(f"2403.{i:05d}", f"Paper {i}", 2, category)
        upsert_paper(session, paper)
        mapping[f"Paper {i}\n\nx"] = _onehot(i % DIM)
    session.flush()
    embedder = MockEmbedder(mapping)
    index_papers(session, embedder)

    results = retrieve(session, embedder, "q", k=40, days=30, categories=["cs.AI"])
    ids = {item.paper.id for item in results}
    assert ids == {f"arxiv:2403.{i:05d}" for i in range(5)}


def test_cited_paper_outranks_uncited_near_duplicate(session: Session) -> None:
    embedder = _setup_hybrid(session)
    append_signal(
        session,
        Signal(
            paper_id="arxiv:2402.00002",
            type=SignalType.citation,
            source="test",
            value=50.0,
            observed_at=datetime.now(UTC),
        ),
    )
    results = retrieve(session, embedder, "q", k=10, days=30)
    ids = [item.paper.id for item in results]
    # Same vector, same age: only the citation authority separates the two.
    assert ids.index("arxiv:2402.00002") < ids.index("arxiv:2402.00001")


def test_supplied_query_vector_skips_the_embed_and_timings_fill(session: Session) -> None:
    embedder = _setup(session)

    class NoEmbed(Embedder):
        model_id = embedder.model_id
        dim = DIM

        def embed_documents(self, texts: list[str]) -> list[list[float]]:
            raise AssertionError("the caller-supplied vector must be reused")

        def embed_query(self, text: str) -> list[float]:
            raise AssertionError("the caller-supplied vector must be reused")

    timings: dict[str, float] = {}
    results = retrieve(
        session, NoEmbed(), "q", k=5, days=30, query_vector=_onehot(0), timings=timings
    )

    assert results and results[0].paper.title == "Recent"
    assert results[0].relevance is None  # rerank off in tests: scores are rank-based
    parts = {"vector_ms", "lexical_ms", "chunks_ms", "hydrate_ms", "signals_ms"}
    assert set(timings) == {"embed_ms", "legs_ms", "rerank_ms"} | parts
    assert timings["embed_ms"] < 1.0  # nothing was embedded
    # The parts are the same stretch as legs_ms, cut where one wait ends and the next begins.
    assert sum(timings[part] for part in parts) == pytest.approx(timings["legs_ms"], abs=1.0)


def test_a_repeated_query_is_embedded_once(session: Session) -> None:
    embedder = _setup(session)
    asked: list[str] = []
    embed_query = embedder.embed_query

    def counting(text: str) -> list[float]:
        asked.append(text)
        return embed_query(text)

    embedder.embed_query = counting  # type: ignore[method-assign]
    first = [item.paper.id for item in retrieve(session, embedder, "q", k=5, days=30)]
    second = [item.paper.id for item in retrieve(session, embedder, "q", k=5, days=30)]
    assert first == second and first
    assert asked == ["q"]


def test_scored_papers_carry_their_prior(session: Session) -> None:
    """Fusion downstream (the agentic path) re-fuses ranks and must not lose the prior."""
    embedder = _setup_hybrid(session)
    append_signal(
        session,
        Signal(
            paper_id="arxiv:2402.00002",
            type=SignalType.citation,
            source="test",
            value=50.0,
            observed_at=datetime.now(UTC),
        ),
    )
    results = retrieve(session, embedder, "q", k=10, days=30)
    by_id = {item.paper.id: item for item in results}
    assert all(item.prior > 0.0 for item in results)
    # Same vector, same age: the citation boost lives in the prior, and only there.
    assert by_id["arxiv:2402.00002"].prior > by_id["arxiv:2402.00001"].prior

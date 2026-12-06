"""The arrival facet over real rows: what this corpus stored since a moment."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import update
from sqlalchemy.orm import Session

from researchscout.schema import Author, Paper
from researchscout.store.facets import PaperFacets
from researchscout.store.models import PaperRow
from researchscout.store.papers import count_papers, list_papers, upsert_paper

pytestmark = pytest.mark.integration


def _store(session: Session, arxiv: str, *, published_days_ago: int, arrived: datetime) -> None:
    upsert_paper(
        session,
        Paper(
            id=f"arxiv:{arxiv}",
            external_ids={"arxiv": arxiv},
            title=f"T {arxiv}",
            abstract="A",
            authors=[Author(name="X")],
            categories=["cs.LG"],
            published_at=datetime.now(UTC) - timedelta(days=published_days_ago),
            source="arxiv",
        ),
    )
    # Every row in one transaction shares its now(); arrival is set by hand to tell them apart.
    session.execute(
        update(PaperRow).where(PaperRow.id == f"arxiv:{arxiv}").values(created_at=arrived)
    )


def test_arrived_since_reads_arrival_not_publication(session: Session) -> None:
    now = datetime.now(UTC)
    # Published a while ago, delivered an hour ago: new to a reader who was here yesterday.
    _store(session, "2401.00001", published_days_ago=4, arrived=now - timedelta(hours=1))
    # Published yesterday but already here before that visit.
    _store(session, "2401.00002", published_days_ago=1, arrived=now - timedelta(days=2))
    session.flush()

    since = PaperFacets(arrived_since=now - timedelta(days=1))
    assert [paper.id for paper in list_papers(session, facets=since)] == ["arxiv:2401.00001"]
    assert count_papers(session, since) == 1
    # It narrows alongside the other facets rather than replacing them.
    narrowed = PaperFacets(days=2, arrived_since=now - timedelta(days=1))
    assert count_papers(session, narrowed) == 0
    assert count_papers(session, PaperFacets(arrived_since=now - timedelta(days=3))) == 2


def test_listed_papers_carry_their_arrival(session: Session) -> None:
    arrived = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=6)
    _store(session, "2401.00001", published_days_ago=1, arrived=arrived)
    session.flush()
    session.expire_all()

    (paper,) = list_papers(session, facets=PaperFacets())
    assert paper.arrived_at == arrived

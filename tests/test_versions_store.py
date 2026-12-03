"""Revision tracking over real rows: what an upsert records, and the raw-payload backfill."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from researchscout.schema import Author, Paper
from researchscout.store.facets import PaperFacets
from researchscout.store.models import PaperRow
from researchscout.store.papers import count_papers, get_paper, list_papers, upsert_paper
from researchscout.store.raw import append_raw
from researchscout.store.versions import backfill_versions, list_versions

pytestmark = pytest.mark.integration

PUBLISHED = datetime(2026, 11, 12, 10, tzinfo=UTC)
REVISED = datetime(2026, 11, 30, 9, tzinfo=UTC)
REVISED_AGAIN = datetime(2026, 12, 1, 9, tzinfo=UTC)


def _paper(
    arxiv: str = "2611.04512",
    *,
    version: int | None = 1,
    updated_at: datetime | None = PUBLISHED,
    title: str = "Sparse attention routing",
    abstract: str = "We route attention sparsely.",
    comment: str | None = None,
) -> Paper:
    return Paper(
        id=f"arxiv:{arxiv}",
        external_ids={"arxiv": arxiv},
        title=title,
        abstract=abstract,
        authors=[Author(name="A. Rao")],
        categories=["cs.CL"],
        comment=comment,
        published_at=PUBLISHED,
        updated_at=updated_at,
        version=version,
        source="arxiv",
    )


def _stored_version(session: Session, paper_id: str = "arxiv:2611.04512") -> int | None:
    return session.execute(select(PaperRow.version).where(PaperRow.id == paper_id)).scalar_one()


def test_a_first_version_is_recorded_once(session: Session) -> None:
    upsert_paper(session, _paper())
    upsert_paper(session, _paper())
    session.commit()

    [only] = list_versions(session, "arxiv:2611.04512")
    assert only.version == 1
    assert only.submitted_at == PUBLISHED
    assert (only.title_changed, only.abstract_changed) == (None, None)
    assert _stored_version(session) == 1
    paper = get_paper(session, "arxiv:2611.04512")
    assert paper is not None and paper.version == 1


def test_a_revision_says_what_moved_against_the_stored_text(session: Session) -> None:
    upsert_paper(session, _paper())
    upsert_paper(
        session,
        _paper(
            version=2,
            updated_at=REVISED,
            abstract="We route attention sparsely, and prove a bound.",
            comment="v2: added the proof",
        ),
    )
    session.commit()

    newest, first = list_versions(session, "arxiv:2611.04512")
    assert (newest.version, first.version) == (2, 1)
    assert newest.submitted_at == REVISED
    assert (newest.title_changed, newest.abstract_changed) == (False, True)
    assert newest.comment == "v2: added the proof"
    assert _stored_version(session) == 2


def test_a_paper_first_met_at_a_later_version_still_gets_its_first(session: Session) -> None:
    upsert_paper(session, _paper(version=3, updated_at=REVISED))
    session.commit()

    newest, first = list_versions(session, "arxiv:2611.04512")
    assert (newest.version, first.version) == (3, 1)
    # The entry's published date is the first version's, whichever version was fetched.
    assert first.submitted_at == PUBLISHED
    assert newest.submitted_at == REVISED
    # Nothing was held here before, so there is nothing to have changed from.
    assert (newest.title_changed, newest.abstract_changed) == (None, None)


def test_change_flags_span_a_gap_of_unseen_versions(session: Session) -> None:
    upsert_paper(session, _paper())
    upsert_paper(session, _paper(version=4, updated_at=REVISED, title="Sparser attention"))
    session.commit()

    versions = list_versions(session, "arxiv:2611.04512")
    assert [item.version for item in versions] == [4, 1]
    assert (versions[0].title_changed, versions[0].abstract_changed) == (True, False)


def test_a_replayed_older_payload_does_not_walk_the_version_back(session: Session) -> None:
    upsert_paper(session, _paper(version=3, updated_at=REVISED))
    upsert_paper(session, _paper(version=2, updated_at=REVISED))
    session.commit()

    assert _stored_version(session) == 3
    # The older version was genuinely seen, so it joins the history without flags.
    versions = list_versions(session, "arxiv:2611.04512")
    assert [item.version for item in versions] == [3, 2, 1]
    assert versions[1].title_changed is None


def test_a_source_without_versions_leaves_the_stored_one_alone(session: Session) -> None:
    upsert_paper(session, _paper(version=2, updated_at=REVISED))
    upsert_paper(session, _paper(version=None, updated_at=REVISED))
    session.commit()

    assert _stored_version(session) == 2
    assert [item.version for item in list_versions(session, "arxiv:2611.04512")] == [2, 1]


def test_a_paper_with_no_version_records_no_history(session: Session) -> None:
    upsert_paper(session, _paper(version=None))
    session.commit()

    assert _stored_version(session) is None
    assert list_versions(session, "arxiv:2611.04512") == []


def test_a_row_stored_before_versions_gains_one_without_change_flags(session: Session) -> None:
    upsert_paper(session, _paper(version=None))
    upsert_paper(session, _paper(version=2, updated_at=REVISED, title="A new title"))
    session.commit()

    newest, first = list_versions(session, "arxiv:2611.04512")
    assert (newest.version, first.version) == (2, 1)
    # Which version the old row held is unknown, so a difference proves nothing.
    assert newest.title_changed is None


def test_versions_go_with_their_paper(session: Session) -> None:
    upsert_paper(session, _paper(version=2, updated_at=REVISED))
    session.commit()
    session.execute(PaperRow.__table__.delete().where(PaperRow.id == "arxiv:2611.04512"))
    session.commit()

    assert list_versions(session, "arxiv:2611.04512") == []


def test_the_revised_facet_reads_the_dates(session: Session) -> None:
    upsert_paper(session, _paper("2611.00001"))
    upsert_paper(session, _paper("2611.00002", version=2, updated_at=REVISED))
    # Revised, but stored before the number was recorded.
    upsert_paper(session, _paper("2611.00003", version=None, updated_at=REVISED))
    # No updated date at all: not known to be revised.
    upsert_paper(session, _paper("2611.00004", version=None, updated_at=None))
    session.commit()

    revised = PaperFacets(revised=True)
    assert {paper.id for paper in list_papers(session, facets=revised)} == {
        "arxiv:2611.00002",
        "arxiv:2611.00003",
    }
    assert count_papers(session, revised) == 2
    assert count_papers(session, PaperFacets()) == 4


def _raw(session: Session, arxiv: str, **fields: object) -> None:
    append_raw(
        session,
        source="arxiv",
        fetched_at=datetime.now(UTC),
        payload={
            "id": f"http://arxiv.org/abs/{arxiv}",
            "title": "Sparse attention routing",
            "summary": "We route attention sparsely.",
            "published": "2026-11-12T10:00:00Z",
            "updated": "2026-11-12T10:00:00Z",
            **fields,
        },
    )


def test_backfill_fills_versions_from_raw_payloads(session: Session) -> None:
    upsert_paper(session, _paper(version=None))
    upsert_paper(session, _paper("2611.07777", version=None))
    _raw(session, "2611.04512v1")
    _raw(session, "2611.04512v1")  # the overlap window fetches a paper more than once
    _raw(
        session,
        "2611.04512v2",
        summary="We route attention sparsely,\n and prove a bound.",
        updated="2026-11-30T09:00:00Z",
        comment="v2: added the proof",
    )
    _raw(session, "2611.07777v3", updated="2026-12-01T09:00:00Z")
    _raw(session, "2611.99999v1")  # dropped from the corpus since
    session.commit()

    summary = backfill_versions(session, batch=2)
    session.commit()

    assert (summary.payloads, summary.papers, summary.unknown) == (5, 2, 1)
    assert summary.versions == 4

    newest, first = list_versions(session, "arxiv:2611.04512")
    assert (newest.version, first.version) == (2, 1)
    assert (newest.title_changed, newest.abstract_changed) == (False, True)
    assert newest.submitted_at == REVISED
    assert newest.comment == "v2: added the proof"
    assert first.title_changed is None
    assert _stored_version(session) == 2

    later, synthesized = list_versions(session, "arxiv:2611.07777")
    assert (later.version, synthesized.version) == (3, 1)
    assert synthesized.submitted_at == PUBLISHED
    assert later.submitted_at == REVISED_AGAIN
    assert _stored_version(session, "arxiv:2611.07777") == 3


def test_backfill_is_idempotent_and_never_lowers_a_version(session: Session) -> None:
    upsert_paper(session, _paper(version=4, updated_at=REVISED))
    _raw(session, "2611.04512v2", updated="2026-11-20T09:00:00Z")
    session.commit()

    first = backfill_versions(session)
    again = backfill_versions(session)
    session.commit()

    assert first.versions == 1
    assert again.versions == 0
    assert _stored_version(session) == 4
    assert [item.version for item in list_versions(session, "arxiv:2611.04512")] == [4, 2, 1]


def test_backfill_ignores_other_sources(session: Session) -> None:
    upsert_paper(session, _paper(version=None))
    append_raw(
        session,
        source="semantic_scholar",
        fetched_at=datetime.now(UTC),
        payload={"id": "http://arxiv.org/abs/2611.04512v9"},
    )
    session.commit()

    assert backfill_versions(session).payloads == 0
    assert _stored_version(session) is None

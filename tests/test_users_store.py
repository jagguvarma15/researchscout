from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from researchscout.schema import Author, Paper
from researchscout.store import account as account_cache
from researchscout.store.events import EventInput, append_events
from researchscout.store.highlights import HighlightRecord, replace_highlights
from researchscout.store.interests import set_interests
from researchscout.store.models import (
    EventRow,
    PaperRow,
    SavedPaperRow,
    UserInterestRow,
    UserRow,
)
from researchscout.store.papers import upsert_paper
from researchscout.store.saved import save_paper, update_saved
from researchscout.store.users import (
    accept_terms,
    account_summary,
    delete_user,
    export_user_data,
    get_user,
    upsert_user,
)

_SUB = "auth0|abc"
_PAPER_ID = "arxiv:2401.00001"


def _paper() -> Paper:
    return Paper(
        id=_PAPER_ID,
        title="T",
        abstract="An abstract.",
        authors=[Author(name="Jane Doe")],
        categories=["cs.LG"],
        published_at=datetime(2026, 7, 1, tzinfo=UTC),
        source="arxiv",
    )


def _populate(session: Session) -> None:
    upsert_paper(session, _paper())
    upsert_user(session, _SUB, email="a@example.com")
    accept_terms(session, _SUB, "2026-08-01")
    save_paper(session, _SUB, _PAPER_ID)
    set_interests(session, _SUB, ["sparse attention"])
    append_events(session, _SUB, [EventInput(event="click", paper_id=_PAPER_ID)])
    session.flush()


@pytest.mark.integration
def test_upsert_creates_then_keeps_claims(session: Session) -> None:
    upsert_user(session, _SUB, email="a@example.com", display_name="Ada")
    session.flush()
    user = get_user(session, _SUB)
    assert user is not None
    assert (user.email, user.display_name) == ("a@example.com", "Ada")

    # A later visit inside the last-seen window must not blank the claims it did not send.
    upsert_user(session, _SUB)
    session.flush()
    session.refresh(user)
    assert (user.email, user.display_name) == ("a@example.com", "Ada")


@pytest.mark.integration
def test_accept_terms_records_version_and_moves_with_it(session: Session) -> None:
    upsert_user(session, _SUB)
    user = accept_terms(session, _SUB, "2026-08-01")
    assert user.tos_version == "2026-08-01"
    assert user.tos_accepted_at is not None

    assert accept_terms(session, _SUB, "2027-01-01").tos_version == "2027-01-01"


@pytest.mark.integration
def test_export_returns_everything_owned(session: Session) -> None:
    _populate(session)

    data = export_user_data(session, _SUB)
    assert data["account"]["email"] == "a@example.com"
    assert data["account"]["terms_version"] == "2026-08-01"
    assert [item["paper_id"] for item in data["saved_papers"]] == [_PAPER_ID]
    assert [item["interest"] for item in data["interests"]] == ["sparse attention"]
    assert [item["event"] for item in data["reading_events"]] == ["click"]


@pytest.mark.integration
def test_delete_takes_every_owned_row_and_leaves_the_corpus(session: Session) -> None:
    _populate(session)

    assert delete_user(session, _SUB) is True
    session.flush()

    # The built-in local user ships with migration 0019 and is not this account.
    assert session.execute(select(UserRow.sub)).scalars().all() == ["local"]
    assert session.execute(select(SavedPaperRow.paper_id)).scalars().all() == []
    assert session.execute(select(UserInterestRow.interest)).scalars().all() == []
    assert session.execute(select(EventRow.id)).scalars().all() == []
    # The paper is corpus, not account data: it stays.
    assert session.get(PaperRow, _PAPER_ID) is not None


@pytest.mark.integration
def test_delete_reports_false_for_an_unknown_account(session: Session) -> None:
    assert delete_user(session, "auth0|never-seen") is False


@pytest.mark.integration
def test_summary_counts_what_one_account_holds(session: Session) -> None:
    """The profile page's numbers, each read from the table that owns it."""
    upsert_user(session, _SUB)
    upsert_user(session, "auth0|other")
    other_ids = []
    for index in range(3):
        paper = _paper().model_copy(update={"id": f"arxiv:2401.0001{index}"})
        upsert_paper(session, paper)
        other_ids.append(paper.id)
    upsert_paper(session, _paper())
    session.flush()

    save_paper(session, _SUB, _PAPER_ID)
    save_paper(session, _SUB, other_ids[0])
    update_saved(session, _SUB, other_ids[0], {"status": "done"})
    save_paper(session, "auth0|other", other_ids[1])
    set_interests(session, _SUB, ["agents", "retrieval"])
    account_cache.record_dismissal(session, _SUB, other_ids[2])
    now = datetime.now(UTC)
    session.add_all(
        [
            EventRow(user_sub=_SUB, event="click", paper_id=_PAPER_ID, occurred_at=now),
            EventRow(user_sub=_SUB, event="dwell", paper_id=_PAPER_ID, occurred_at=now),
            EventRow(user_sub=_SUB, event="open_pdf", paper_id=other_ids[0], occurred_at=now),
            # Shown, never opened; and opened before the log's window.
            EventRow(user_sub=_SUB, event="impression", paper_id=other_ids[1], occurred_at=now),
            EventRow(
                user_sub=_SUB,
                event="click",
                paper_id=other_ids[2],
                occurred_at=now - timedelta(days=200),
            ),
            EventRow(user_sub="auth0|other", event="click", paper_id=other_ids[1], occurred_at=now),
        ]
    )
    replace_highlights(
        session,
        _SUB,
        _PAPER_ID,
        [
            HighlightRecord(id=f"m-{n}", page=1, color="amber", text="t", note=None, rects=[])
            for n in range(2)
        ],
    )
    session.flush()

    summary = account_summary(session, _SUB, highlights_synced=True)
    assert summary.member_since is not None
    assert summary.saved == {"to-read": 1, "reading": 0, "done": 1}
    assert summary.interests == 2
    assert (summary.opened, summary.opened_days) == (2, 180)
    assert summary.dismissed == 1
    assert (summary.highlights, summary.highlighted_papers) == (2, 1)

    # Not synced: no number rather than a zero, whatever the table holds.
    local_only = account_summary(session, _SUB)
    assert (local_only.highlights, local_only.highlighted_papers) == (None, None)

    # Someone with nothing reads as zeroes, and an account that was never created as no date.
    empty = account_summary(session, "auth0|nobody")
    assert empty.member_since is None
    assert empty.saved == {"to-read": 0, "reading": 0, "done": 0}
    assert (empty.interests, empty.opened, empty.dismissed) == (0, 0, 0)

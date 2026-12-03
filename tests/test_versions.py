"""The parts of revision tracking that need no database: folding raw payloads and the
revised date the API derives."""

from datetime import UTC, datetime

from researchscout.api.schemas import PaperSummary
from researchscout.schema import Paper
from researchscout.store.versions import _fold, _Seen


def _payload(arxiv: str, *, title: str = "T", summary: str = "A", **extra: object) -> dict:
    return {
        "id": f"http://arxiv.org/abs/{arxiv}",
        "title": title,
        "summary": summary,
        "published": "2026-11-12T10:00:00Z",
        "updated": "2026-11-30T09:00:00Z",
        **extra,
    }


def _folded(*payloads: dict) -> dict[str, dict[int, _Seen]]:
    seen: dict[str, dict[int, _Seen]] = {}
    _fold(seen, payloads)
    return seen


def test_fold_groups_versions_under_the_bare_id() -> None:
    seen = _folded(_payload("2611.04512v1"), _payload("2611.04512v3"), _payload("2611.09999v2"))
    assert sorted(seen) == ["2611.04512", "2611.09999"]
    assert sorted(seen["2611.04512"]) == [1, 3]


def test_fold_keeps_the_first_payload_seen_at_a_version() -> None:
    seen = _folded(
        _payload("2611.04512v2", comment="first fetch"),
        _payload("2611.04512v2", comment="fetched again"),
    )
    assert seen["2611.04512"][2].comment == "first fetch"


def test_fold_skips_payloads_that_name_no_version() -> None:
    assert _folded(_payload("2611.04512"), {"id": None}, {}) == {}


def test_fold_fingerprints_text_with_whitespace_collapsed() -> None:
    seen = _folded(
        _payload("2611.04512v1", summary="We study\n  kernels."),
        _payload("2611.04512v2", summary="We study kernels."),
        _payload("2611.04512v3", summary="We study other kernels."),
    )
    versions = seen["2611.04512"]
    assert versions[1].abstract == versions[2].abstract
    assert versions[2].abstract != versions[3].abstract


def test_fold_parses_the_dates_and_tolerates_bad_ones() -> None:
    seen = _folded(_payload("2611.04512v2", updated="not a date"))
    item = seen["2611.04512"][2]
    assert item.published == datetime(2026, 11, 12, 10, tzinfo=UTC)
    assert item.updated is None


def _paper(**fields: object) -> Paper:
    return Paper.model_validate(
        {
            "id": "arxiv:2611.04512",
            "title": "T",
            "abstract": "A",
            "published_at": datetime(2026, 11, 12, 10, tzinfo=UTC),
            "source": "arxiv",
            **fields,
        }
    )


def test_summary_reports_a_revision_date_only_for_a_revised_paper() -> None:
    published = datetime(2026, 11, 12, 10, tzinfo=UTC)
    revised = datetime(2026, 11, 30, 9, tzinfo=UTC)

    first = PaperSummary.from_paper(_paper(updated_at=published, version=1))
    assert (first.version, first.revised_at) == (1, None)

    later = PaperSummary.from_paper(_paper(updated_at=revised, version=3))
    assert (later.version, later.revised_at) == (3, revised)


def test_summary_reads_revision_from_the_dates_when_the_number_is_unknown() -> None:
    revised = datetime(2026, 11, 30, 9, tzinfo=UTC)
    summary = PaperSummary.from_paper(_paper(updated_at=revised))
    assert summary.version is None
    assert summary.revised_at == revised


def test_summary_has_no_revision_date_without_an_updated_date() -> None:
    assert PaperSummary.from_paper(_paper()).revised_at is None

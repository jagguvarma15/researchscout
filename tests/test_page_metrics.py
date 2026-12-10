from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from researchscout.store.models import PageMetricRow
from researchscout.store.page_metrics import (
    PageTiming,
    page_summary,
    prune_page_metrics,
    record_pages,
)

pytestmark = pytest.mark.integration


def _view(route: str = "/", nav: str = "hard", **timings: int) -> PageTiming:
    return PageTiming(route=route, nav=nav, device="desktop", web="0.31.0", **timings)


def test_record_pages_lands_one_row_per_view(session: Session) -> None:
    stored = record_pages(
        session,
        "abc123def456",
        [
            _view("/", ttfb_ms=120, fcp_ms=300, lcp_ms=450, ready_ms=380, server_ms=90),
            _view("/papers/:id", nav="soft", ready_ms=210, api_ms=35, api_rounds=1),
        ],
    )
    assert stored == 2
    rows = session.execute(select(PageMetricRow).order_by(PageMetricRow.id)).scalars().all()
    assert [row.route for row in rows] == ["/", "/papers/:id"]
    assert rows[0].lcp_ms == 450 and rows[0].api_rounds is None
    # A move inside the site has no first byte or paint of its own.
    assert rows[1].ttfb_ms is None and rows[1].lcp_ms is None and rows[1].ready_ms == 210
    assert rows[0].user_hash == "abc123def456"  # the tag, never the sub
    assert rows[0].recorded_at >= datetime.now(UTC) - timedelta(minutes=1)


def test_summary_groups_by_route_and_kind_busiest_first(session: Session) -> None:
    record_pages(
        session,
        None,
        [_view("/", lcp_ms=lcp, ready_ms=lcp - 50) for lcp in (200, 400, 600, 800, 3000)]
        + [_view("/", nav="soft", ready_ms=ready) for ready in (100, 300)]
        + [_view("/search", ttfb_ms=900)],
    )
    summary = page_summary(session, days=7)
    assert summary.views == 8
    assert [(r.route, r.nav, r.views) for r in summary.routes] == [
        ("/", "hard", 5),
        ("/", "soft", 2),
        ("/search", "hard", 1),
    ]
    home = summary.routes[0]
    assert home.lcp_p50_ms == 600
    assert home.lcp_p95_ms == pytest.approx(2560, abs=1)
    assert home.ready_p50_ms == 550
    # A timing nobody sent is absent, not zero: the percentile skips the empty cells.
    assert home.ttfb_p50_ms is None
    assert summary.routes[1].ready_p50_ms == 200 and summary.routes[1].lcp_p50_ms is None
    assert summary.routes[2].ttfb_p50_ms == 900


def test_summary_is_empty_without_views(session: Session) -> None:
    summary = page_summary(session)
    assert summary.views == 0 and summary.routes == []


def test_summary_and_prune_respect_their_windows(session: Session) -> None:
    record_pages(session, None, [_view("/"), _view("/about"), _view("/topics")])
    now = datetime.now(UTC)
    for route, age in (("/about", 10), ("/topics", 120)):
        session.execute(
            update(PageMetricRow)
            .where(PageMetricRow.route == route)
            .values(recorded_at=now - timedelta(days=age))
        )
    session.flush()

    assert [r.route for r in page_summary(session, days=7).routes] == ["/"]

    prune_page_metrics(session)
    kept = session.execute(select(PageMetricRow.route).order_by(PageMetricRow.route))
    assert kept.scalars().all() == ["/", "/about"]

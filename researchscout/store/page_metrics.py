"""Page load timings, as the readers' own browsers measured them.

One row per page view: the route's template, the kind of navigation, and the timings. The
browser sends them after the page has settled (apps/web/src/lib/vitals.ts), so recording can
never delay a page. Rows carry the hashed owner tag, never the account, and a route template,
never an id or a search. Retention is bounded by :func:`prune_page_metrics`.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.orm import Mapped, Session

from researchscout.store.models import PageMetricRow

# How much history stays; latency samples, not a permanent record.
_KEEP_DAYS = 90
# The status payload lists the busiest routes, not every one a client ever named.
_MAX_ROUTES = 40


@dataclass(frozen=True)
class PageTiming:
    """One page view as the browser reported it. Every timing is optional."""

    route: str
    nav: str
    device: str
    web: str | None = None
    ttfb_ms: int | None = None
    fcp_ms: int | None = None
    lcp_ms: int | None = None
    ready_ms: int | None = None
    server_ms: int | None = None
    api_ms: int | None = None
    api_rounds: int | None = None


@dataclass(frozen=True)
class RouteTimings:
    """One route and navigation kind over the window."""

    route: str
    nav: str
    views: int
    ttfb_p50_ms: int | None
    lcp_p50_ms: int | None
    lcp_p95_ms: int | None
    ready_p50_ms: int | None
    ready_p95_ms: int | None
    server_p50_ms: int | None
    api_p50_ms: int | None


@dataclass(frozen=True)
class PageSummary:
    """Page load timings over a recent window, for the status payload."""

    days: int
    views: int
    routes: list[RouteTimings]


def record_pages(session: Session, user_hash: str | None, pages: Sequence[PageTiming]) -> int:
    """Append one row per page view; returns how many were stored."""
    for page in pages:
        session.add(
            PageMetricRow(
                user_hash=user_hash,
                route=page.route,
                nav=page.nav,
                device=page.device,
                web=page.web,
                ttfb_ms=page.ttfb_ms,
                fcp_ms=page.fcp_ms,
                lcp_ms=page.lcp_ms,
                ready_ms=page.ready_ms,
                server_ms=page.server_ms,
                api_ms=page.api_ms,
                api_rounds=page.api_rounds,
            )
        )
    session.flush()
    return len(pages)


def _whole(value: float | None) -> int | None:
    return int(round(value)) if value is not None else None


def _percentile(fraction: float, column: Mapped[int | None]) -> ColumnElement[Any]:
    return func.percentile_cont(fraction).within_group(column)


def page_summary(session: Session, *, days: int = 7) -> PageSummary:
    """Views and percentiles per route and navigation kind, busiest first."""
    since = datetime.now(UTC) - timedelta(days=days)

    views = func.count().label("views")
    rows = session.execute(
        select(
            PageMetricRow.route,
            PageMetricRow.nav,
            views,
            _percentile(0.5, PageMetricRow.ttfb_ms),
            _percentile(0.5, PageMetricRow.lcp_ms),
            _percentile(0.95, PageMetricRow.lcp_ms),
            _percentile(0.5, PageMetricRow.ready_ms),
            _percentile(0.95, PageMetricRow.ready_ms),
            _percentile(0.5, PageMetricRow.server_ms),
            _percentile(0.5, PageMetricRow.api_ms),
        )
        .where(PageMetricRow.recorded_at >= since)
        .group_by(PageMetricRow.route, PageMetricRow.nav)
        .order_by(views.desc(), PageMetricRow.route, PageMetricRow.nav)
        .limit(_MAX_ROUTES)
    ).all()
    total = session.execute(
        select(func.count()).where(PageMetricRow.recorded_at >= since)
    ).scalar_one()
    return PageSummary(
        days=days,
        views=int(total),
        routes=[
            RouteTimings(
                route=route,
                nav=nav,
                views=int(count),
                ttfb_p50_ms=_whole(ttfb),
                lcp_p50_ms=_whole(lcp),
                lcp_p95_ms=_whole(lcp95),
                ready_p50_ms=_whole(ready),
                ready_p95_ms=_whole(ready95),
                server_p50_ms=_whole(server),
                api_p50_ms=_whole(api),
            )
            for route, nav, count, ttfb, lcp, lcp95, ready, ready95, server, api in rows
        ],
    )


def prune_page_metrics(session: Session, *, keep_days: int = _KEEP_DAYS) -> None:
    """Drop page timing rows older than the retention window."""
    cutoff = datetime.now(UTC) - timedelta(days=keep_days)
    session.execute(delete(PageMetricRow).where(PageMetricRow.recorded_at < cutoff))

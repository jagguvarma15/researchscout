from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

import researchscout.api.routers.metrics as metrics_router
from researchscout.api.auth import User, owner_tag, require_user
from researchscout.api.deps import get_session
from researchscout.api.main import create_app
from researchscout.store.page_metrics import PageTiming

_VIEW: dict[str, Any] = {"route": "/papers/:id", "nav": "hard", "device": "phone"}


def _client() -> TestClient:
    app = create_app()
    app.dependency_overrides[get_session] = lambda: None
    app.dependency_overrides[require_user] = lambda: User(sub="auth0|reader", username="reader")
    return TestClient(app)


def _post(client: TestClient, *views: dict[str, Any]) -> Any:
    return client.post("/v1/metrics/pages", json={"pages": list(views)})


def test_a_batch_is_stored_under_the_hashed_reader(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}

    def fake_record(session: object, user_hash: str | None, pages: list[PageTiming]) -> int:
        seen["user_hash"] = user_hash
        seen["pages"] = pages
        return len(pages)

    monkeypatch.setattr(metrics_router, "record_pages", fake_record)
    response = _post(
        _client(),
        {**_VIEW, "web": "0.31.0", "ttfb_ms": 140, "lcp_ms": 620, "api_rounds": 1},
        {"route": "/", "nav": "soft", "device": "desktop", "ready_ms": 180},
    )
    assert response.status_code == 202
    assert response.json() == {"stored": 2}
    # The tag the rest of the metrics use, and never the account id itself.
    assert seen["user_hash"] == owner_tag("auth0|reader")
    assert "reader" not in str(seen["user_hash"])
    assert seen["pages"][0] == PageTiming(
        route="/papers/:id",
        nav="hard",
        device="phone",
        web="0.31.0",
        ttfb_ms=140,
        lcp_ms=620,
        api_rounds=1,
    )
    assert seen["pages"][1].ready_ms == 180 and seen["pages"][1].ttfb_ms is None


@pytest.mark.parametrize(
    "route",
    [
        "/papers/arxiv:2401.00001",  # a real id: digits and a dot cannot fit the shape
        "/search?q=secret",
        "/Topics",
        "papers",
        "/" + "a" * 60,
        "/topics/42",
    ],
)
def test_a_route_that_is_not_a_template_is_refused(route: str) -> None:
    assert _post(_client(), {**_VIEW, "route": route}).status_code == 422


@pytest.mark.parametrize(
    "change",
    [
        {"nav": "reload"},
        {"device": "tablet"},
        {"lcp_ms": -1},
        {"lcp_ms": 600_001},
        {"api_rounds": 101},
        {"web": "0.31.0-beta+build"},
    ],
)
def test_out_of_range_fields_are_refused(change: dict[str, Any]) -> None:
    assert _post(_client(), {**_VIEW, **change}).status_code == 422


def test_batches_are_bounded() -> None:
    client = _client()
    assert client.post("/v1/metrics/pages", json={"pages": []}).status_code == 422
    assert _post(client, *([_VIEW] * 21)).status_code == 422


def test_switched_off_answers_404_so_the_site_stops_sending(
    monkeypatch: pytest.MonkeyPatch, set_setting: Callable[[str, str], None]
) -> None:
    called: list[object] = []
    monkeypatch.setattr(metrics_router, "record_pages", lambda *args: called.append(args) or 0)
    set_setting("RS_PAGE_METRICS", "false")
    assert _post(_client(), _VIEW).status_code == 404
    assert called == []


def test_every_response_says_how_long_the_api_took() -> None:
    client = _client()
    for path in ("/healthz", "/v1/no-such-route"):
        header = client.get(path).headers["server-timing"]
        name, _, duration = header.partition(";dur=")
        assert name == "app"
        assert 0 <= float(duration) < 5000


def test_search_timing_names_each_part_that_ran() -> None:
    from researchscout.api.timing import search_timing

    timings = {
        "embed_ms": 11.24,
        "legs_ms": 9.0,
        "vector_ms": 2.4,
        "lexical_ms": 0.86,
        "hydrate_ms": 4.0,
        "signals_ms": 1.7,
        "rerank_ms": 0.0,
    }
    assert search_timing(timings) == (
        "embed;dur=11.2, vector;dur=2.4, lexical;dur=0.9, hydrate;dur=4.0, signals;dur=1.7"
    )
    assert search_timing({}) == ""

"""The API compresses large JSON and leaves small bodies and event streams alone."""

import gzip
import json
from datetime import UTC, datetime

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import researchscout.api.routers.chat as chat_router
import researchscout.api.routers.saved as saved_router
from researchscout.answer import Answer, StreamDelta, StreamMeta
from researchscout.api.auth import User, require_user
from researchscout.api.deps import get_embedder, get_llm, get_session
from researchscout.api.main import create_app
from researchscout.retrieve.search import ScoredPaper
from researchscout.schema import Author, Paper
from researchscout.store.saved import SavedEntry


def _paper(pid: str) -> Paper:
    return Paper(
        id=pid,
        title="A long enough title to repeat well under compression",
        abstract="An abstract. " * 40,
        authors=[Author(name="X")],
        categories=["cs.LG"],
        published_at=datetime(2024, 1, 1, tzinfo=UTC),
        source="arxiv",
    )


def _client() -> TestClient:
    app = create_app()
    app.dependency_overrides[get_session] = lambda: None
    app.dependency_overrides[get_embedder] = lambda: None
    app.dependency_overrides[get_llm] = lambda: None
    app.dependency_overrides[require_user] = lambda: User(sub="user-1", username="demo")
    return TestClient(app)


def _library(count: int) -> list[SavedEntry]:
    return [
        SavedEntry(
            paper=_paper(f"arxiv:2401.{index:05d}"),
            status="to-read",
            tags=[],
            note=None,
            saved_at=datetime(2026, 8, 1, tzinfo=UTC),
        )
        for index in range(count)
    ]


def test_a_large_listing_is_gzipped(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "list_saved", lambda *a, **k: _library(20))
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: [])
    monkeypatch.setattr(saved_router, "saved_counts", lambda *a, **k: {})
    client = _client()
    with client.stream("GET", "/v1/me/saved", headers={"accept-encoding": "gzip"}) as response:
        assert response.status_code == 200
        assert response.headers["content-encoding"] == "gzip"
        raw = b"".join(response.iter_raw())
    body = json.loads(gzip.decompress(raw))
    assert len(body["items"]) == 20
    # The point of the exercise: the wire carries a fraction of the document.
    assert len(raw) < len(json.dumps(body)) / 4


def test_a_caller_that_does_not_ask_for_gzip_gets_plain_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(saved_router, "list_saved", lambda *a, **k: _library(20))
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: [])
    monkeypatch.setattr(saved_router, "saved_counts", lambda *a, **k: {})
    response = _client().get("/v1/me/saved", headers={"accept-encoding": "identity"})
    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert len(response.json()["items"]) == 20


def test_a_small_body_is_left_alone() -> None:
    response = _client().get("/healthz", headers={"accept-encoding": "gzip"})
    assert response.status_code == 200
    assert "content-encoding" not in response.headers


def test_the_chat_stream_is_never_compressed(monkeypatch: pytest.MonkeyPatch) -> None:
    """Compression buffers; a buffered event stream would hold tokens back from the reader."""
    paper = _paper("arxiv:2401.00001")
    used = [ScoredPaper(paper=paper, score=1.0, distance=0.0)]

    def fake_stream(*a: object, **k: object):
        yield StreamMeta(retrieved=1, used=used)
        # Well past the compression threshold, so only the content type keeps it plain.
        for _ in range(60):
            yield StreamDelta(text="a token long enough to add up quickly ")
        yield Answer(text="done", cited=[], hallucinated=[], used=used)

    def no_limit(key: str, *, limit: int, window_seconds: int) -> None:
        if False:  # pragma: no cover - the signature is what matters
            raise HTTPException(status_code=429)

    monkeypatch.setattr(chat_router, "answer_stream", fake_stream)
    monkeypatch.setattr(chat_router, "check_rate_limit", no_limit)
    monkeypatch.setattr(chat_router, "record_metrics", lambda **kw: None)
    response = _client().post(
        "/v1/chat", json={"question": "q"}, headers={"accept-encoding": "gzip"}
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert "content-encoding" not in response.headers
    assert response.text.count("event: token") == 60

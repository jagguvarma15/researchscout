from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

import researchscout.api.routers.saved as saved_router
from researchscout.api.auth import User, require_user
from researchscout.api.deps import get_session
from researchscout.api.main import create_app
from researchscout.schema import Author, Paper
from researchscout.store.saved import SavedState


def _paper(pid: str = "arxiv:2401.00001") -> Paper:
    return Paper(
        id=pid,
        title="T",
        abstract="A",
        authors=[Author(name="X")],
        categories=["cs.LG"],
        published_at=datetime(2024, 1, 1, tzinfo=UTC),
        source="arxiv",
    )


@pytest.fixture(autouse=True)
def _no_counts(monkeypatch: pytest.MonkeyPatch) -> None:
    """These tests stub the store; the counts read gets the same treatment by default."""
    monkeypatch.setattr(
        saved_router, "saved_counts", lambda *a, **k: {"to-read": 0, "reading": 0, "done": 0}
    )


def _client() -> TestClient:
    app = create_app()
    app.dependency_overrides[get_session] = lambda: None
    app.dependency_overrides[require_user] = lambda: User(sub="user-1", username="demo")
    return TestClient(app)


def test_save_returns_saved_and_invalidates(monkeypatch: pytest.MonkeyPatch) -> None:
    invalidated: list[str] = []
    monkeypatch.setattr(saved_router, "get_paper", lambda *a: _paper())
    monkeypatch.setattr(saved_router, "save_paper", lambda *a: True)
    monkeypatch.setattr(saved_router, "invalidate", lambda sub: invalidated.append(sub))
    response = _client().post("/v1/papers/arxiv:2401.00001/save")
    assert response.status_code == 200
    assert response.json() == {"saved": True}
    assert invalidated == ["user-1"]  # the save rebuilds the profile next request


def test_saved_ids_returns_the_id_list(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "saved_paper_ids", lambda s, sub: ["arxiv:1", "arxiv:2"])
    response = _client().get("/v1/me/saved/ids")
    assert response.status_code == 200
    assert response.json() == {"ids": ["arxiv:1", "arxiv:2"]}


def test_resave_is_idempotent(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "get_paper", lambda *a: _paper())
    monkeypatch.setattr(saved_router, "save_paper", lambda *a: False)
    response = _client().post("/v1/papers/arxiv:2401.00001/save")
    assert response.status_code == 200
    assert response.json() == {"saved": True}


def test_save_unknown_paper_is_404(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "get_paper", lambda *a: None)
    assert _client().post("/v1/papers/arxiv:0000.00000/save").status_code == 404


def test_unsave_returns_unsaved_and_invalidates(monkeypatch: pytest.MonkeyPatch) -> None:
    invalidated: list[str] = []
    monkeypatch.setattr(saved_router, "unsave_paper", lambda *a: True)
    monkeypatch.setattr(saved_router, "invalidate", lambda sub: invalidated.append(sub))
    response = _client().delete("/v1/papers/arxiv:2401.00001/save")
    assert response.status_code == 200
    assert response.json() == {"saved": False}
    assert invalidated == ["user-1"]


def _entry(pid: str = "arxiv:2401.00001") -> object:
    from datetime import UTC as _UTC
    from datetime import datetime as _dt

    from researchscout.store.saved import SavedEntry

    return SavedEntry(
        paper=_paper(pid),
        status="reading",
        tags=["rl"],
        note="half read",
        saved_at=_dt(2026, 8, 1, tzinfo=_UTC),
    )


def test_my_saved_lists_the_library(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "list_saved", lambda *a, **k: [_entry()])
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: ["rl"])
    response = _client().get("/v1/me/saved")
    assert response.status_code == 200
    body = response.json()
    assert [p["id"] for p in body["items"]] == ["arxiv:2401.00001"]
    assert body["items"][0]["status"] == "reading"
    assert body["items"][0]["tags"] == ["rl"]
    assert body["items"][0]["note"] == "half read"
    assert body["tags"] == ["rl"]


def test_my_saved_passes_a_limit_through(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, object] = {}

    def fake_list(session: object, sub: str, **kwargs: object) -> list[object]:
        seen.update(kwargs)
        return [_entry()]

    monkeypatch.setattr(saved_router, "list_saved", fake_list)
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: ["rl", "theory"])
    response = _client().get("/v1/me/saved", params={"limit": 5})
    assert response.status_code == 200
    assert seen["limit"] == 5
    # The vocabulary is the reader's whole set even when the page of items is trimmed.
    assert response.json()["tags"] == ["rl", "theory"]


def test_my_saved_counts_follow_the_tag_and_search_but_not_the_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, object] = {}

    def fake_counts(session: object, sub: str, **kwargs: object) -> dict[str, int]:
        seen.update(kwargs)
        return {"to-read": 4, "reading": 1, "done": 9}

    monkeypatch.setattr(saved_router, "list_saved", lambda *a, **k: [])
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: [])
    monkeypatch.setattr(saved_router, "saved_counts", fake_counts)
    response = _client().get("/v1/me/saved", params={"status": "done", "tag": "rl", "q": "x"})
    assert response.json()["counts"] == {"to-read": 4, "reading": 1, "done": 9}
    assert seen == {"tag": "rl", "query": "x"}


def test_my_saved_takes_the_queue_order(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, object] = {}

    def fake_list(session: object, sub: str, **kwargs: object) -> list[object]:
        seen.update(kwargs)
        return []

    monkeypatch.setattr(saved_router, "list_saved", fake_list)
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: [])
    assert _client().get("/v1/me/saved", params={"sort": "queue", "limit": 1}).status_code == 200
    assert (seen["sort"], seen["limit"]) == ("queue", 1)
    assert _client().get("/v1/me/saved", params={"sort": "random"}).status_code == 422


def test_my_saved_is_unlimited_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, object] = {}

    def fake_list(session: object, sub: str, **kwargs: object) -> list[object]:
        seen.update(kwargs)
        return []

    monkeypatch.setattr(saved_router, "list_saved", fake_list)
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: [])
    assert _client().get("/v1/me/saved").status_code == 200
    assert seen["limit"] is None


@pytest.mark.parametrize("bad", ["0", "-1", "201", "many"])
def test_my_saved_rejects_an_out_of_range_limit(bad: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "list_saved", lambda *a, **k: [])
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: [])
    assert _client().get("/v1/me/saved", params={"limit": bad}).status_code == 422


def test_patch_applies_only_provided_fields(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, object] = {}

    def fake_update(session: object, sub: str, pid: str, changes: dict) -> bool:
        seen.update(changes)
        return True

    monkeypatch.setattr(saved_router, "update_saved", fake_update)
    response = _client().patch(
        "/v1/papers/arxiv:2401.00001/save", json={"status": "done", "note": None}
    )
    assert response.status_code == 200
    # note was carried explicitly (a clear); tags never was, so it must not appear.
    assert seen == {"status": "done", "note": None}


def test_patch_unsaved_paper_is_404(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "update_saved", lambda *a, **k: False)
    response = _client().patch("/v1/papers/arxiv:2401.00001/save", json={"status": "done"})
    assert response.status_code == 404


def test_saved_paper_answers_for_a_paper_in_the_list(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[str, str]] = []

    def state(session: object, sub: str, paper_id: str) -> SavedState:
        seen.append((sub, paper_id))
        return SavedState(
            status="reading",
            tags=["rl"],
            note="read again",
            saved_at=datetime(2024, 2, 1, tzinfo=UTC),
        )

    monkeypatch.setattr(saved_router, "saved_state", state)
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: ["nlp", "rl"])
    # A DOI carries a slash; the path converter has to hand the whole id through.
    response = _client().get("/v1/me/saved/paper/doi:10.1145/3576915")
    assert response.status_code == 200
    body = response.json()
    assert seen == [("user-1", "doi:10.1145/3576915")]
    assert body["saved"] is True
    assert (body["status"], body["tags"], body["note"]) == ("reading", ["rl"], "read again")
    assert body["vocabulary"] == ["nlp", "rl"]


def test_saved_paper_says_not_saved_rather_than_404(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "saved_state", lambda *a: None)
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: ["nlp"])
    response = _client().get("/v1/me/saved/paper/arxiv:2401.00001")
    assert response.status_code == 200
    assert response.json() == {
        "saved": False,
        "status": "to-read",
        "tags": [],
        "note": None,
        "saved_at": None,
        "vocabulary": ["nlp"],
    }


def test_saved_paper_does_not_shadow_the_list_or_its_siblings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(saved_router, "saved_paper_ids", lambda s, sub: ["arxiv:1"])
    monkeypatch.setattr(saved_router, "list_saved", lambda *a, **k: [])
    monkeypatch.setattr(saved_router, "saved_tags", lambda *a: [])
    client = _client()
    assert client.get("/v1/me/saved/ids").json() == {"ids": ["arxiv:1"]}
    assert client.get("/v1/me/saved").json()["items"] == []


def test_export_bibtex_and_csv(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(saved_router, "list_saved", lambda *a, **k: [_entry()])
    client = _client()
    bib = client.get("/v1/me/saved/export")
    assert bib.status_code == 200
    assert "@article{arxiv-2401-00001," in bib.text
    assert "attachment" in bib.headers["content-disposition"]
    sheet = client.get("/v1/me/saved/export", params={"format": "csv"})
    assert sheet.status_code == 200
    assert sheet.text.splitlines()[0].startswith("id,title,authors")
    assert "arxiv:2401.00001" in sheet.text


def test_saved_requires_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RS_OIDC_ISSUER", "http://localhost:8080/realms/researchscout")
    app = create_app()
    app.dependency_overrides[get_session] = lambda: None
    client = TestClient(app)
    assert client.post("/v1/papers/arxiv:2401.00001/save").status_code == 401
    assert client.get("/v1/me/saved").status_code == 401

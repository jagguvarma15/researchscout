from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

import researchscout.api.routers.me as me_router
from researchscout.api.auth import User, require_user
from researchscout.api.deps import get_session
from researchscout.api.main import create_app
from researchscout.identity import IdentityDeletionUnavailable
from researchscout.store.models import UserRow
from researchscout.store.users import AccountSummary

_VERSION = "2026-08-01"


class _Store:
    """Stands in for the users store: the router's logic is what is under test here."""

    def __init__(self, row: UserRow | None = None) -> None:
        self.row = row
        self.accepted: list[tuple[str, str]] = []
        self.deleted: list[str] = []

    def get_user(self, session: object, sub: str) -> UserRow | None:
        return self.row

    def upsert_user(self, session: object, sub: str, **claims: Any) -> None:
        if self.row is None:
            self.row = UserRow(sub=sub)

    def accept_terms(self, session: object, sub: str, version: str) -> UserRow:
        self.accepted.append((sub, version))
        row = self.row or UserRow(sub=sub)
        row.tos_version = version
        self.row = row
        return row

    def delete_user(self, session: object, sub: str) -> bool:
        self.deleted.append(sub)
        return True

    def export_user_data(self, session: object, sub: str) -> dict[str, Any]:
        return {"account": {"sub": sub}, "saved_papers": [], "interests": [], "reading_events": []}


class _FakeSession:
    """Just enough session for routes that flush after mutating a row."""

    def flush(self) -> None:
        return None


def _client(
    monkeypatch: pytest.MonkeyPatch, store: _Store, *, signed_in: bool = False
) -> TestClient:
    monkeypatch.setenv("RS_TERMS_VERSION", _VERSION)
    for name in ("get_user", "upsert_user", "accept_terms", "delete_user", "export_user_data"):
        monkeypatch.setattr(me_router, name, getattr(store, name))
    app = create_app()
    app.dependency_overrides[get_session] = _FakeSession
    if signed_in:
        # Token validation has its own tests; here we only care what the route does with an
        # identity it already trusts.
        app.dependency_overrides[require_user] = lambda: User(sub="auth0|abc", username="abc")
    return TestClient(app)


def test_me_reports_terms_outstanding(monkeypatch: pytest.MonkeyPatch) -> None:
    body = _client(monkeypatch, _Store()).get("/v1/me").json()
    assert body["sub"] == "local"
    assert body["terms_required"] == _VERSION
    assert body["terms_accepted_version"] is None
    assert body["terms_accepted"] is False


def test_me_reports_terms_settled(monkeypatch: pytest.MonkeyPatch) -> None:
    row = UserRow(sub="local", email="a@example.com", display_name="Ada", tos_version=_VERSION)
    body = _client(monkeypatch, _Store(row)).get("/v1/me").json()
    assert (body["email"], body["display_name"]) == ("a@example.com", "Ada")
    assert body["terms_accepted"] is True


def test_stale_acceptance_reads_as_outstanding(monkeypatch: pytest.MonkeyPatch) -> None:
    """A terms bump has to bring everyone back through the dialog."""
    row = UserRow(sub="local", tos_version="2020-01-01")
    body = _client(monkeypatch, _Store(row)).get("/v1/me").json()
    assert body["terms_accepted"] is False


def test_accepting_the_current_version_records_it(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store()
    response = _client(monkeypatch, store).post("/v1/me/terms", json={"version": _VERSION})
    assert response.status_code == 200
    assert response.json()["terms_accepted"] is True
    assert store.accepted == [("local", _VERSION)]


def test_accepting_a_different_version_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store()
    response = _client(monkeypatch, store).post("/v1/me/terms", json={"version": "2020-01-01"})
    assert response.status_code == 409
    assert store.accepted == []


def test_display_name_updates(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store()
    body = _client(monkeypatch, store).patch("/v1/me", json={"display_name": "  Ada  "}).json()
    assert body["display_name"] == "Ada"


def test_me_echoes_a_stored_avatar(monkeypatch: pytest.MonkeyPatch) -> None:
    row = UserRow(sub="local", avatar="cook")
    body = _client(monkeypatch, _Store(row)).get("/v1/me").json()
    assert body["avatar"] == "cook"


def test_avatar_updates(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store()
    body = _client(monkeypatch, store).patch("/v1/me", json={"avatar": "captain"}).json()
    assert body["avatar"] == "captain"


def test_avatar_clears_with_an_empty_string(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store(UserRow(sub="local", avatar="cook"))
    body = _client(monkeypatch, store).patch("/v1/me", json={"avatar": ""}).json()
    assert body["avatar"] is None


@pytest.mark.parametrize("bad", ["Captain", "straw hat", "x" * 33])
def test_avatar_rejects_malformed_slugs(monkeypatch: pytest.MonkeyPatch, bad: str) -> None:
    response = _client(monkeypatch, _Store()).patch("/v1/me", json={"avatar": bad})
    assert response.status_code == 422


def test_avatar_patch_leaves_the_display_name(monkeypatch: pytest.MonkeyPatch) -> None:
    """The update is partial: absent fields must stay untouched in both directions."""
    store = _Store(UserRow(sub="local", display_name="Ada", avatar=None))
    body = _client(monkeypatch, store).patch("/v1/me", json={"avatar": "navigator"}).json()
    assert (body["display_name"], body["avatar"]) == ("Ada", "navigator")


def test_prefs_are_stored_and_echoed(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store(UserRow(sub="local", display_name="Ada"))
    envelope = {"v": 2, "at": 1000, "view": "table", "fontSize": "large", "rail": "collapsed"}
    body = _client(monkeypatch, store).patch("/v1/me", json={"prefs": envelope}).json()
    # The web app's own key names come back, defaults left out, and nothing else moved.
    assert body["prefs"] == envelope
    assert body["display_name"] == "Ada"


def test_the_preview_pane_is_kept_only_when_it_was_turned_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _client(monkeypatch, _Store(UserRow(sub="local")))
    off = client.patch("/v1/me", json={"prefs": {"v": 2, "at": 1000, "split": "off"}}).json()
    assert off["prefs"] == {"v": 2, "at": 1000, "split": "off"}
    # A page loaded before the pane became the default still says "on": the default.
    on = client.patch("/v1/me", json={"prefs": {"v": 2, "at": 2000, "split": "on"}}).json()
    assert on["prefs"] == {"v": 2, "at": 2000}
    bad = client.patch("/v1/me", json={"prefs": {"v": 2, "at": 3000, "split": "maybe"}})
    assert bad.status_code == 422


def test_turning_off_the_opened_mark_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(monkeypatch, _Store(UserRow(sub="local")))
    off = client.patch("/v1/me", json={"prefs": {"v": 2, "at": 1000, "opened": "off"}}).json()
    assert off["prefs"] == {"v": 2, "at": 1000, "opened": "off"}
    # Only the departure from the default has a value; anything else is refused.
    bad = client.patch("/v1/me", json={"prefs": {"v": 2, "at": 2000, "opened": "on"}})
    assert bad.status_code == 422


def test_an_older_prefs_envelope_does_not_replace_a_newer_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held = {"v": 2, "at": 2000, "view": "cards"}
    store = _Store(UserRow(sub="local", prefs=held))
    client = _client(monkeypatch, store)
    stale = client.patch("/v1/me", json={"prefs": {"v": 2, "at": 1500, "view": "table"}}).json()
    assert stale["prefs"] == held
    fresh = client.patch("/v1/me", json={"prefs": {"v": 2, "at": 2500}}).json()
    # An envelope with every choice at its default is still a choice: it resets the others.
    assert fresh["prefs"] == {"v": 2, "at": 2500}


def test_prefs_clear_with_an_explicit_null(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store(UserRow(sub="local", prefs={"v": 2, "at": 2000, "view": "cards"}))
    client = _client(monkeypatch, store)
    assert client.patch("/v1/me", json={"prefs": None}).json()["prefs"] is None
    # Absent is not null: a name change leaves whatever is stored.
    store.row = UserRow(sub="local", prefs={"v": 2, "at": 2000})
    assert client.patch("/v1/me", json={"display_name": "Ada"}).json()["prefs"] == {
        "v": 2,
        "at": 2000,
    }


@pytest.mark.parametrize(
    "bad",
    [
        {"v": 1, "at": 1},
        {"v": 2},
        {"v": 2, "at": -1},
        {"v": 2, "at": 1, "view": "mosaic"},
        {"v": 2, "at": 1, "accent": "<script>"},
        {"v": 2, "at": 1, "unknown": "x"},
        {"v": 2, "at": 9_999_999_999_999_999},
    ],
)
def test_prefs_reject_anything_outside_the_known_choices(
    monkeypatch: pytest.MonkeyPatch, bad: dict[str, Any]
) -> None:
    response = _client(monkeypatch, _Store()).patch("/v1/me", json={"prefs": bad})
    assert response.status_code == 422


def test_display_name_patch_leaves_the_avatar(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store(UserRow(sub="local", display_name="Ada", avatar="cook"))
    body = _client(monkeypatch, store).patch("/v1/me", json={"display_name": "Grace"}).json()
    assert (body["display_name"], body["avatar"]) == ("Grace", "cook")


def _summary(**overrides: Any) -> AccountSummary:
    values: dict[str, Any] = {
        "member_since": datetime(2026, 8, 3, 14, 0, tzinfo=UTC),
        "saved": {"to-read": 4, "reading": 1, "done": 12},
        "interests": 4,
        "opened": 86,
        "opened_days": 180,
        "dismissed": 3,
        "highlights": None,
        "highlighted_papers": None,
    }
    return AccountSummary(**{**values, **overrides})


def test_summary_reports_the_account_in_numbers(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[tuple[str, bool]] = []

    def summary(session: object, sub: str, *, highlights_synced: bool) -> AccountSummary:
        asked.append((sub, highlights_synced))
        return _summary()

    monkeypatch.setattr(me_router, "account_summary", summary)
    body = _client(monkeypatch, _Store(), signed_in=True).get("/v1/me/summary").json()
    assert asked == [("auth0|abc", False)]
    assert body["member_since"].startswith("2026-08-03T14:00:00")
    assert body["saved"] == {"to-read": 4, "reading": 1, "done": 12}
    assert (body["interests"], body["opened"], body["opened_days"]) == (4, 86, 180)
    assert body["dismissed"] == 3
    # Not synced: the marks live in the browser, so the server gives no number, not a zero.
    assert body["highlights"] is None
    assert body["highlighted_papers"] is None


def test_summary_counts_highlights_when_they_are_synced(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked: list[bool] = []

    def summary(session: object, sub: str, *, highlights_synced: bool) -> AccountSummary:
        asked.append(highlights_synced)
        return _summary(highlights=23, highlighted_papers=9)

    monkeypatch.setenv("RS_HIGHLIGHTS_SYNC", "true")
    monkeypatch.setattr(me_router, "account_summary", summary)
    body = _client(monkeypatch, _Store()).get("/v1/me/summary").json()
    assert asked == [True]
    assert (body["highlights"], body["highlighted_papers"]) == (23, 9)


def test_summary_needs_an_account(monkeypatch: pytest.MonkeyPatch) -> None:
    """With an issuer set a token is required: these are one person's own figures."""
    monkeypatch.setenv("RS_OIDC_ISSUER", "https://example.us.auth0.com/")
    monkeypatch.setenv("RS_OIDC_AUDIENCE", "api")
    monkeypatch.setattr(me_router, "account_summary", lambda *a, **k: _summary())
    assert _client(monkeypatch, _Store()).get("/v1/me/summary").status_code == 401


def test_export_returns_the_stored_shape(monkeypatch: pytest.MonkeyPatch) -> None:
    body = _client(monkeypatch, _Store()).get("/v1/me/export").json()
    assert set(body) == {"account", "saved_papers", "interests", "reading_events"}


def test_delete_refuses_in_local_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    """There is no account to delete without an issuer, and the built-in user must survive."""
    store = _Store()
    monkeypatch.setenv("RS_OIDC_ISSUER", "")
    assert _client(monkeypatch, store).delete("/v1/me").status_code == 403
    assert store.deleted == []


def test_delete_refuses_when_the_provider_is_not_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Half a deletion - rows gone, login left behind - would make the privacy page false."""
    store = _Store()
    monkeypatch.setenv("RS_OIDC_ISSUER", "https://example.auth0.com/")
    monkeypatch.setattr(me_router, "identity_deletion_configured", lambda: False)
    assert _client(monkeypatch, store, signed_in=True).delete("/v1/me").status_code == 503
    assert store.deleted == []


def test_delete_refuses_when_the_provider_call_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store()
    monkeypatch.setenv("RS_OIDC_ISSUER", "https://example.auth0.com/")
    monkeypatch.setattr(me_router, "identity_deletion_configured", lambda: True)

    def boom(sub: str) -> None:
        raise IdentityDeletionUnavailable("provider returned 500")

    monkeypatch.setattr(me_router, "delete_identity", boom)
    assert _client(monkeypatch, store, signed_in=True).delete("/v1/me").status_code == 502
    assert store.deleted == []


def test_delete_removes_the_login_before_the_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store()
    order: list[str] = []
    monkeypatch.setenv("RS_OIDC_ISSUER", "https://example.auth0.com/")
    monkeypatch.setattr(me_router, "identity_deletion_configured", lambda: True)
    client = _client(monkeypatch, store, signed_in=True)

    def delete_rows(session: object, sub: str) -> bool:
        order.append("rows")
        return store.delete_user(session, sub)

    # After _client, which installs the store's own functions.
    monkeypatch.setattr(me_router, "delete_identity", lambda sub: order.append("identity"))
    monkeypatch.setattr(me_router, "delete_user", delete_rows)
    response = client.delete("/v1/me")

    assert response.status_code == 200
    assert response.json() == {"deleted": True}
    assert order == ["identity", "rows"]
    assert store.deleted == ["auth0|abc"]

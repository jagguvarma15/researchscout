"""The saved views routes: listing, the refusal codes and the revision check."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from researchscout.api.auth import User, require_user
from researchscout.api.deps import get_session
from researchscout.api.main import create_app
from researchscout.store.models import UserRow

pytestmark = pytest.mark.integration


def _client(session: Session, sub: str = "local") -> TestClient:
    app = create_app()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[require_user] = lambda: User(sub=sub, username=sub)
    return TestClient(app)


def test_an_account_starts_with_no_views_and_is_told_the_limit(session: Session) -> None:
    body = _client(session).get("/v1/me/views").json()
    assert body == {"items": [], "limit": 12}


def test_create_then_list_in_order(session: Session) -> None:
    client = _client(session)

    created = client.post(
        "/v1/me/views",
        json={
            "name": "RL radar",
            "query_string": "topic=rl&days=14&sort=activity&page=2",
            "layout": {"view": "table"},
        },
    )
    assert created.status_code == 201
    view = created.json()
    assert view["name"] == "RL radar"
    assert view["query_string"] == "topic=rl&days=14&sort=activity"
    assert view["layout"] == {"view": "table", "split": None}
    assert (view["position"], view["revision"]) == (1, 1)

    client.post("/v1/me/views", json={"name": "Weekend"})
    names = [item["name"] for item in client.get("/v1/me/views").json()["items"]]
    assert names == ["RL radar", "Weekend"]


def test_a_view_keeps_the_preview_pane_only_when_it_is_off(session: Session) -> None:
    client = _client(session)
    off = client.post("/v1/me/views", json={"name": "No pane", "layout": {"split": "off"}})
    assert off.json()["layout"] == {"view": None, "split": "off"}
    # "on" is the default spelled out, so there is no layout to keep.
    on = client.post("/v1/me/views", json={"name": "Pane", "layout": {"split": "on"}})
    assert on.json()["layout"] is None
    bad = client.post("/v1/me/views", json={"name": "x", "layout": {"split": "x"}})
    assert bad.status_code == 422


def test_a_taken_name_and_a_full_shelf_are_conflicts_with_codes(session: Session) -> None:
    client = _client(session)
    client.post("/v1/me/views", json={"name": "RL radar"})

    taken = client.post("/v1/me/views", json={"name": "rl radar"})
    assert taken.status_code == 409
    assert taken.json()["detail"]["code"] == "name_taken"

    for index in range(11):
        assert client.post("/v1/me/views", json={"name": f"v{index}"}).status_code == 201
    full = client.post("/v1/me/views", json={"name": "thirteenth"})
    assert full.status_code == 409
    assert full.json()["detail"]["code"] == "limit_reached"


def test_bad_input_is_unprocessable(session: Session) -> None:
    client = _client(session)

    blank = client.post("/v1/me/views", json={"name": "   "})
    assert blank.status_code == 422
    assert blank.json()["detail"]["code"] == "name_invalid"

    assert client.post("/v1/me/views", json={"name": ""}).status_code == 422
    window = client.post("/v1/me/views", json={"name": "x", "layout": {"rail": "collapsed"}})
    assert window.status_code == 422


def test_patch_applies_named_fields_against_the_held_revision(session: Session) -> None:
    client = _client(session)
    view = client.post(
        "/v1/me/views", json={"name": "RL radar", "layout": {"view": "table"}}
    ).json()

    renamed = client.patch(
        f"/v1/me/views/{view['id']}", json={"revision": 1, "name": "RL watch"}
    ).json()
    assert (renamed["name"], renamed["revision"]) == ("RL watch", 2)
    assert renamed["layout"]["view"] == "table"

    cleared = client.patch(
        f"/v1/me/views/{view['id']}", json={"revision": 2, "layout": None}
    ).json()
    assert cleared["layout"] is None


def test_a_stale_patch_is_a_conflict_carrying_the_current_view(session: Session) -> None:
    client = _client(session)
    view = client.post("/v1/me/views", json={"name": "RL radar"}).json()
    client.patch(f"/v1/me/views/{view['id']}", json={"revision": 1, "name": "RL watch"})

    stale = client.patch(f"/v1/me/views/{view['id']}", json={"revision": 1, "name": "Mine"})

    assert stale.status_code == 409
    detail = stale.json()["detail"]
    assert detail["code"] == "stale"
    assert (detail["current"]["name"], detail["current"]["revision"]) == ("RL watch", 2)


def test_moving_reorders_the_list(session: Session) -> None:
    client = _client(session)
    ids = [client.post("/v1/me/views", json={"name": name}).json()["id"] for name in "abc"]

    client.patch(f"/v1/me/views/{ids[2]}", json={"revision": 1, "position": 1})

    items = client.get("/v1/me/views").json()["items"]
    assert [(item["name"], item["position"]) for item in items] == [("c", 1), ("a", 2), ("b", 3)]


def test_delete_needs_the_current_revision(session: Session) -> None:
    client = _client(session)
    view = client.post("/v1/me/views", json={"name": "RL radar"}).json()

    assert client.delete(f"/v1/me/views/{view['id']}").status_code == 422
    assert client.delete(f"/v1/me/views/{view['id']}", params={"revision": 5}).status_code == 409
    assert client.delete(f"/v1/me/views/{view['id']}", params={"revision": 1}).status_code == 204
    assert client.get("/v1/me/views").json()["items"] == []


def test_one_account_cannot_see_or_touch_anothers_view(session: Session) -> None:
    session.add(UserRow(sub="other"))
    session.flush()
    theirs = _client(session, "other").post("/v1/me/views", json={"name": "private"}).json()
    mine = _client(session)

    assert mine.get("/v1/me/views").json()["items"] == []
    patched = mine.patch(f"/v1/me/views/{theirs['id']}", json={"revision": 1, "name": "x"})
    assert patched.status_code == 404
    assert patched.json()["detail"]["code"] == "not_found"
    assert mine.delete(f"/v1/me/views/{theirs['id']}", params={"revision": 1}).status_code == 404

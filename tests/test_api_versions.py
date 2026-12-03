"""The version fields on paper responses, the history endpoint and the revised filter."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from researchscout.api.deps import get_embedder, get_session
from researchscout.api.main import create_app
from researchscout.embed.base import Embedder
from researchscout.schema import Author, Paper
from researchscout.store.papers import upsert_paper

pytestmark = pytest.mark.integration

PUBLISHED = datetime.now(UTC).replace(microsecond=0) - timedelta(days=3)
REVISED = PUBLISHED + timedelta(days=2)


class MockEmbedder(Embedder):
    model_id = "mock-v1"
    dim = 384

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [[0.0] * self.dim for _ in texts]

    def embed_query(self, text: str) -> list[float]:
        return [0.0] * self.dim


def _paper(arxiv: str, *, version: int | None, updated_at: datetime | None, **fields: str) -> Paper:
    return Paper(
        id=f"arxiv:{arxiv}",
        external_ids={"arxiv": arxiv},
        title=fields.get("title", f"T {arxiv}"),
        abstract=fields.get("abstract", "A"),
        authors=[Author(name="X")],
        categories=["cs.LG"],
        published_at=PUBLISHED,
        updated_at=updated_at,
        version=version,
        source="arxiv",
    )


def _client(session: Session) -> TestClient:
    app = create_app()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_embedder] = lambda: MockEmbedder()
    return TestClient(app)


def test_history_lists_recorded_versions_newest_first(session: Session) -> None:
    upsert_paper(session, _paper("2611.04512", version=1, updated_at=PUBLISHED))
    upsert_paper(session, _paper("2611.04512", version=3, updated_at=REVISED, abstract="B"))
    session.commit()

    body = _client(session).get("/v1/papers/arxiv:2611.04512/versions").json()

    assert body["current"] == 3
    assert [item["version"] for item in body["items"]] == [3, 1]
    newest, first = body["items"]
    assert newest["abstract_changed"] is True
    assert newest["title_changed"] is False
    assert newest["url"] == "https://arxiv.org/abs/2611.04512v3"
    assert first["url"] == "https://arxiv.org/abs/2611.04512v1"
    assert first["title_changed"] is None
    assert datetime.fromisoformat(first["submitted_at"]) == PUBLISHED
    assert datetime.fromisoformat(newest["submitted_at"]) == REVISED


def test_history_is_empty_for_a_paper_without_a_recorded_version(session: Session) -> None:
    upsert_paper(session, _paper("2611.04512", version=None, updated_at=PUBLISHED))
    session.commit()

    response = _client(session).get("/v1/papers/arxiv:2611.04512/versions")

    assert response.status_code == 200
    assert response.json() == {"current": None, "items": []}


def test_history_of_an_unknown_paper_is_not_found(session: Session) -> None:
    assert _client(session).get("/v1/papers/arxiv:0000.00000/versions").status_code == 404


def test_the_history_route_does_not_shadow_the_detail_route(session: Session) -> None:
    upsert_paper(session, _paper("2611.04512", version=2, updated_at=REVISED))
    session.commit()

    detail = _client(session).get("/v1/papers/arxiv:2611.04512").json()

    assert detail["id"] == "arxiv:2611.04512"
    assert detail["version"] == 2
    assert datetime.fromisoformat(detail["revised_at"]) == REVISED


def test_list_items_carry_the_version_and_revision_date(session: Session) -> None:
    upsert_paper(session, _paper("2611.00001", version=1, updated_at=PUBLISHED))
    upsert_paper(session, _paper("2611.00002", version=2, updated_at=REVISED))
    session.commit()

    items = {item["id"]: item for item in _client(session).get("/v1/papers").json()["items"]}

    assert items["arxiv:2611.00001"]["version"] == 1
    assert items["arxiv:2611.00001"]["revised_at"] is None
    assert items["arxiv:2611.00002"]["version"] == 2
    assert items["arxiv:2611.00002"]["revised_at"] is not None


def test_the_revised_filter_narrows_the_feed_and_its_total(session: Session) -> None:
    upsert_paper(session, _paper("2611.00001", version=1, updated_at=PUBLISHED))
    upsert_paper(session, _paper("2611.00002", version=2, updated_at=REVISED))
    upsert_paper(session, _paper("2611.00003", version=None, updated_at=REVISED))
    session.commit()
    client = _client(session)

    revised = client.get("/v1/papers", params={"revised": "true"}).json()
    assert {item["id"] for item in revised["items"]} == {"arxiv:2611.00002", "arxiv:2611.00003"}
    assert revised["total"] == 2

    # False is "no filter", not "only unrevised": the toggle has one meaning.
    assert client.get("/v1/papers", params={"revised": "false"}).json()["total"] == 3
    assert client.get("/v1/papers").json()["total"] == 3

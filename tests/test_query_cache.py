"""Recent query vectors are remembered per embedder."""

from researchscout.embed import query_cache
from researchscout.embed.base import Embedder
from researchscout.embed.query_cache import (
    QUERY_CACHE_CAP,
    cached_query_vector,
    clear_query_cache,
)


class CountingEmbedder(Embedder):
    model_id = "counting-v1"
    dim = 2

    def __init__(self, scale: float = 1.0) -> None:
        self.scale = scale
        self.asked: list[str] = []

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [self.embed_query(text) for text in texts]

    def embed_query(self, text: str) -> list[float]:
        self.asked.append(text)
        return [float(len(text)) * self.scale, self.scale]


def test_the_same_query_is_embedded_once() -> None:
    embedder = CountingEmbedder()
    first = cached_query_vector(embedder, "graph neural networks")
    second = cached_query_vector(embedder, "graph neural networks")
    assert first == second == [21.0, 1.0]
    assert embedder.asked == ["graph neural networks"]


def test_a_different_query_is_embedded() -> None:
    embedder = CountingEmbedder()
    cached_query_vector(embedder, "diffusion")
    cached_query_vector(embedder, "Diffusion")
    assert embedder.asked == ["diffusion", "Diffusion"]


def test_two_embedders_with_one_model_id_do_not_share_vectors() -> None:
    one, other = CountingEmbedder(scale=1.0), CountingEmbedder(scale=2.0)
    assert cached_query_vector(one, "q") == [1.0, 1.0]
    assert cached_query_vector(other, "q") == [2.0, 2.0]
    assert other.asked == ["q"]


def test_the_oldest_query_is_forgotten_past_the_cap() -> None:
    embedder = CountingEmbedder()
    cached_query_vector(embedder, "kept warm")
    for i in range(QUERY_CACHE_CAP - 1):
        cached_query_vector(embedder, f"filler {i}")
    # Reading it again moves it to the fresh end, so the next new query evicts "filler 0".
    cached_query_vector(embedder, "kept warm")
    cached_query_vector(embedder, "one more")
    embedder.asked.clear()
    cached_query_vector(embedder, "kept warm")
    assert embedder.asked == []
    cached_query_vector(embedder, "filler 0")
    assert embedder.asked == ["filler 0"]
    assert len(query_cache._caches[embedder]) == QUERY_CACHE_CAP


def test_clearing_forgets_everything() -> None:
    embedder = CountingEmbedder()
    cached_query_vector(embedder, "q")
    clear_query_cache()
    cached_query_vector(embedder, "q")
    assert embedder.asked == ["q", "q"]

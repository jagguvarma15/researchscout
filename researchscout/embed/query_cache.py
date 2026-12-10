"""Remember the vectors of recent search queries.

Embedding the query is the largest single step of a search, and the same text is embedded
again and again: the site fetches a results page when a reader hovers its link and fetches it
again on the click, every filter change re-runs the query under it, and a popular word is
typed by more than one reader. The model gives the same vector each time, so the second ask
can be answered from memory.

One cache per embedder instance, held weakly. The API has a single embedder for its whole
life, so in practice there is one cache; keying on the instance rather than on ``model_id``
means two embedders that share a name (test doubles do) can never read each other's vectors.
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from weakref import WeakKeyDictionary

from researchscout.embed.base import Embedder

#: Queries remembered per embedder. A vector is a few kilobytes as Python floats, so this
#: bounds the cache at a megabyte or three.
QUERY_CACHE_CAP = 256

_lock = threading.Lock()
_caches: WeakKeyDictionary[Embedder, OrderedDict[str, list[float]]] = WeakKeyDictionary()


def cached_query_vector(embedder: Embedder, text: str) -> list[float]:
    """The query's vector, from memory when this embedder has embedded the same text lately.

    The returned list is shared with the cache: read it, do not change it.
    """
    with _lock:
        cache = _caches.get(embedder)
        if cache is not None and text in cache:
            cache.move_to_end(text)
            return cache[text]
    # Outside the lock: the forward pass is the slow part, and two requests embedding the
    # same new text at once is harmless - both get the same vector and the second store wins.
    vector = embedder.embed_query(text)
    with _lock:
        cache = _caches.setdefault(embedder, OrderedDict())
        cache[text] = vector
        cache.move_to_end(text)
        while len(cache) > QUERY_CACHE_CAP:
            cache.popitem(last=False)
    return vector


def clear_query_cache() -> None:
    """Forget every remembered vector (tests)."""
    with _lock:
        _caches.clear()

"""Say how long the API itself took, on every response.

The site renders a page by asking this API for several things at once and waiting for the
slowest. From the site's side that wait is one number - network and API together - and when a
page is slow it cannot tell which to blame. ``Server-Timing: app;dur=...`` on each response is
the API's share: the time from the request arriving to the first byte of the answer leaving.

Plain ASGI on purpose. Starlette's BaseHTTPMiddleware runs the app in a second task, which
is one more hop for every request and a known hazard for streamed responses; adding a header
needs neither.
"""

from __future__ import annotations

import time
from collections.abc import Awaitable, Callable, Mapping, MutableMapping
from typing import Any

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
App = Callable[[Scope, Receive, Send], Awaitable[None]]


#: The parts of a search, in the order they happen. Each is a key ``retrieve()`` fills in its
#: timings (with ``_ms`` on the end) and an entry name in the header.
SEARCH_LEGS = ("embed", "vector", "lexical", "chunks", "hydrate", "signals")


def search_timing(timings: Mapping[str, float]) -> str:
    """A Server-Timing value naming how long each part of a search took.

    ``embed;dur=11.2, vector;dur=2.4, ...`` - the middleware below adds the request's total
    as ``app`` in a header line of its own, so a slow search can be read off one response:
    which part, and how much of the whole it was. Parts that did not run are left out.
    """
    return ", ".join(
        f"{leg};dur={timings[f'{leg}_ms']:.1f}" for leg in SEARCH_LEGS if f"{leg}_ms" in timings
    )


class ServerTimingMiddleware:
    """Append ``app;dur=<ms>`` to the Server-Timing header of every HTTP response."""

    def __init__(self, app: App) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = time.perf_counter()

        async def timed(message: Message) -> None:
            if message["type"] == "http.response.start":
                elapsed_ms = (time.perf_counter() - started) * 1000
                headers = list(message.get("headers") or [])
                headers.append((b"server-timing", f"app;dur={elapsed_ms:.1f}".encode("ascii")))
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, timed)

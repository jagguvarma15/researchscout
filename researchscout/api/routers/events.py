"""Implicit feedback: batched interaction events in, and the reader's own trail back out."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from researchscout.api.auth import User, require_user
from researchscout.api.deps import get_session
from researchscout.api.schemas import EventAck, EventBatch, SeenIdList
from researchscout.retrieve.profile_cache import invalidate
from researchscout.store.events import EventInput, append_events, opened_paper_ids

router = APIRouter(tags=["events"])


@router.post("/events", status_code=202)
def ingest_events(
    body: EventBatch,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> EventAck:
    """Store a batch of interaction events; unknown paper ids are dropped, never errors."""
    stored = append_events(
        session,
        user.sub,
        [
            EventInput(
                event=item.event,
                paper_id=item.paper_id,
                rank=item.rank,
                value=item.value,
                surface=item.surface,
            )
            for item in body.events
        ],
    )
    # Positive events (impressions, clicks) are high-volume and only drift the profile - the
    # cache TTL covers them. A dismiss is rare and a hard negative, so rebuild on it.
    if any(item.event == "dismiss" for item in body.events):
        invalidate(user.sub)
    return EventAck(stored=stored)


@router.get("/me/seen/ids")
def my_seen_ids(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> SeenIdList:
    """The papers this reader opened in the last month, most recent first.

    Ids only, like the saved id set: a list page asks for this next to its papers and marks
    the rows the reader has already been to.
    """
    return SeenIdList(ids=opened_paper_ids(session, user.sub))

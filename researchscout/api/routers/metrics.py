"""Page load timings in, from the readers' own browsers."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from researchscout.api.auth import User, owner_tag, require_user
from researchscout.api.deps import get_session
from researchscout.api.schemas import PageTimingAck, PageTimingBatch
from researchscout.config import get_settings
from researchscout.store.page_metrics import PageTiming, record_pages

router = APIRouter(tags=["metrics"])


@router.post("/metrics/pages", status_code=202)
def record_page_timings(
    body: PageTimingBatch,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> PageTimingAck:
    """Store a batch of page views. 404 when the log is switched off, so the site stops asking.

    The reader is kept as the hashed owner tag: enough to tell one browser's slow afternoon
    from everyone's, and not the account.
    """
    if not get_settings().page_metrics:
        raise HTTPException(status_code=404, detail="page metrics are not enabled")
    stored = record_pages(
        session,
        owner_tag(user.sub),
        [PageTiming(**page.model_dump()) for page in body.pages],
    )
    return PageTimingAck(stored=stored)

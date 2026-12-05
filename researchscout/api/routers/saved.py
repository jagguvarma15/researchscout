"""The authenticated reading list: save, curate, filter and export what you saved."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import PlainTextResponse
from sqlalchemy.orm import Session

from researchscout.api.auth import User, require_user
from researchscout.api.deps import get_session
from researchscout.api.schemas import (
    SavedIdList,
    SavedList,
    SavedPaperItem,
    SavedPaperState,
    SavedUpdate,
)
from researchscout.export import bibtex_export, csv_export
from researchscout.retrieve.profile_cache import invalidate
from researchscout.store.papers import get_paper
from researchscout.store.saved import (
    list_saved,
    save_paper,
    saved_counts,
    saved_paper_ids,
    saved_state,
    saved_tags,
    unsave_paper,
    update_saved,
)

router = APIRouter(tags=["saved"])


@router.post("/papers/{paper_id:path}/save")
def save(
    paper_id: str,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> dict[str, bool]:
    """Add a paper to the caller's reading list (idempotent)."""
    if get_paper(session, paper_id) is None:
        raise HTTPException(status_code=404, detail=f"unknown paper id: {paper_id}")
    save_paper(session, user.sub, paper_id)
    invalidate(user.sub)  # the profile leans on saves; rebuild it on the next feed request
    return {"saved": True}


@router.patch("/papers/{paper_id:path}/save")
def update(
    paper_id: str,
    body: SavedUpdate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> dict[str, bool]:
    """Change a saved row's status, tags or note.

    Only fields the request actually carried are applied - ``model_fields_set`` is what
    keeps "absent" and "clear this" distinct, which a plain None check cannot.
    """
    changes = {field: getattr(body, field) for field in body.model_fields_set}
    if not update_saved(session, user.sub, paper_id, changes):
        raise HTTPException(status_code=404, detail=f"not in the reading list: {paper_id}")
    return {"saved": True}


@router.delete("/papers/{paper_id:path}/save")
def unsave(
    paper_id: str,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> dict[str, bool]:
    """Remove a paper from the caller's reading list (idempotent)."""
    unsave_paper(session, user.sub, paper_id)
    invalidate(user.sub)
    return {"saved": False}


@router.get("/me/saved/ids")
def my_saved_ids(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> SavedIdList:
    """Just the saved paper ids - what the feed pages need without the whole library."""
    return SavedIdList(ids=saved_paper_ids(session, user.sub))


@router.get("/me/saved/paper/{paper_id:path}")
def my_saved_paper(
    paper_id: str,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> SavedPaperState:
    """Whether one paper is in the caller's list, and what they keep with it.

    Under /me rather than beside the save routes: a GET at /papers/<id>/save would be
    swallowed by the paper detail route, whose path converter takes the suffix as part of
    the id. Declared before /me/saved for the same reason export is.
    """
    state = saved_state(session, user.sub, paper_id)
    vocabulary = saved_tags(session, user.sub)
    if state is None:
        return SavedPaperState(saved=False, vocabulary=vocabulary)
    return SavedPaperState(
        saved=True,
        status=state.status,
        tags=state.tags,
        note=state.note,
        saved_at=state.saved_at,
        vocabulary=vocabulary,
    )


@router.get("/me/saved/export")
def export_saved(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
    format: Annotated[Literal["bibtex", "csv"], Query()] = "bibtex",
) -> PlainTextResponse:
    """The whole library as a downloadable file. Declared before /me/saved's siblings so
    nothing ever reads "export" as data."""
    entries = list_saved(session, user.sub)
    if format == "csv":
        return PlainTextResponse(
            csv_export(entries),
            media_type="text/csv",
            headers={"Content-Disposition": 'attachment; filename="reading-list.csv"'},
        )
    return PlainTextResponse(
        bibtex_export(entries),
        media_type="application/x-bibtex",
        headers={"Content-Disposition": 'attachment; filename="reading-list.bib"'},
    )


@router.get("/me/saved")
def my_saved(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
    status: Annotated[Literal["to-read", "reading", "done"] | None, Query()] = None,
    tag: Annotated[str | None, Query(max_length=40)] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    sort: Annotated[Literal["saved", "published", "title", "queue"], Query()] = "saved",
    limit: Annotated[int | None, Query(ge=1, le=200)] = None,
) -> SavedList:
    """The caller's reading list with its library fields, filtered and ordered.

    ``limit`` trims to the first rows of the chosen order; ``tags`` is always the reader's
    whole vocabulary, so a trimmed page still draws every chip, and ``counts`` is the
    number in each reading status under the same tag and search, whatever the limit and
    whichever status is showing.
    """
    entries = list_saved(session, user.sub, status=status, tag=tag, query=q, sort=sort, limit=limit)
    items = []
    for entry in entries:
        item = SavedPaperItem.from_paper(entry.paper)
        item.status = entry.status
        item.tags = entry.tags
        item.note = entry.note
        item.saved_at = entry.saved_at
        items.append(item)
    return SavedList(
        items=items,
        tags=saved_tags(session, user.sub),
        counts=saved_counts(session, user.sub, tag=tag, query=q),
    )

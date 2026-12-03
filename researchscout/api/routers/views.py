"""Saved views: the named feed states an account keeps.

Every refusal carries a ``code`` beside its message so the menu can act on it without
parsing prose: ``name_taken``, ``limit_reached``, ``name_invalid``, ``not_found``, and
``stale`` - an edit made against an older revision, answered with the view as it stands so
the client can show what changed and try again.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from researchscout.api.auth import User, require_user
from researchscout.api.deps import get_session
from researchscout.api.schemas import (
    SavedViewCreate,
    SavedViewInfo,
    SavedViewList,
    SavedViewUpdate,
    ViewLayout,
)
from researchscout.store import views

router = APIRouter(tags=["account"])


def _info(view: views.SavedView) -> SavedViewInfo:
    return SavedViewInfo(
        id=view.id,
        name=view.name,
        query_string=view.query_string,
        layout=ViewLayout.model_validate(view.layout) if view.layout else None,
        position=view.position,
        revision=view.revision,
        updated_at=view.updated_at,
    )


def _refuse(error: views.ViewError) -> HTTPException:
    """The HTTP form of a refused write: 404 for a missing view, 422 for a bad name, and
    409 for everything that is a disagreement with the stored state."""
    detail: dict[str, Any] = {"code": error.code, "message": str(error)}
    if isinstance(error, views.ViewStale):
        detail["current"] = _info(error.current).model_dump(mode="json")
    if isinstance(error, views.ViewNotFound):
        return HTTPException(status_code=404, detail=detail)
    if isinstance(error, views.ViewNameInvalid):
        return HTTPException(status_code=422, detail=detail)
    return HTTPException(status_code=409, detail=detail)


def _listing(session: Session, sub: str) -> SavedViewList:
    items = [_info(view) for view in views.list_views(session, sub)]
    return SavedViewList(items=items, limit=views.MAX_VIEWS)


@router.get("/me/views")
def my_views(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> SavedViewList:
    """This account's saved views, in its chosen order."""
    return _listing(session, user.sub)


@router.post("/me/views", status_code=201)
def create_view(
    body: SavedViewCreate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> SavedViewInfo:
    """Save a view at the end of the list. The query string is reduced to the feed's own
    parameters; the name must be unused, case aside."""
    try:
        view = views.create_view(
            session,
            user.sub,
            name=body.name,
            query_string=body.query_string,
            layout=body.layout.stored() if body.layout else None,
        )
    except views.ViewError as error:
        raise _refuse(error) from error
    return _info(view)


@router.patch("/me/views/{view_id}")
def update_view(
    view_id: int,
    body: SavedViewUpdate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
) -> SavedViewInfo:
    """Rename, re-point, re-arrange or move a view, against the revision the caller holds."""
    changes: dict[str, Any] = {}
    present = body.model_fields_set
    if "name" in present and body.name is not None:
        changes["name"] = body.name
    if "query_string" in present:
        changes["query_string"] = body.query_string or ""
    if "layout" in present:
        changes["layout"] = body.layout.stored() if body.layout else None
    if "position" in present and body.position is not None:
        changes["position"] = body.position
    try:
        view = views.update_view(
            session, user.sub, view_id, revision=body.revision, changes=changes
        )
    except views.ViewError as error:
        raise _refuse(error) from error
    return _info(view)


@router.delete("/me/views/{view_id}", status_code=204)
def delete_view(
    view_id: int,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[Session, Depends(get_session)],
    revision: Annotated[int, Query(ge=1)],
) -> Response:
    """Delete a view, against the revision the caller holds."""
    try:
        views.delete_view(session, user.sub, view_id, revision=revision)
    except views.ViewError as error:
        raise _refuse(error) from error
    return Response(status_code=204)

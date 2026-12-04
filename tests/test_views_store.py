"""Saved views over real rows: the cap, names, ordering and revision checks."""

import pytest
from sqlalchemy.orm import Session

from researchscout.store import account, views
from researchscout.store.models import UserRow
from researchscout.store.users import delete_user

pytestmark = pytest.mark.integration

SUB = "local"


def _names(session: Session, sub: str = SUB) -> list[str]:
    return [view.name for view in views.list_views(session, sub)]


def _positions(session: Session, sub: str = SUB) -> list[int]:
    return [view.position for view in views.list_views(session, sub)]


def test_a_new_view_goes_to_the_end_at_revision_one(session: Session) -> None:
    first = views.create_view(session, SUB, name="RL radar", query_string="topic=rl&page=4")
    second = views.create_view(session, SUB, name="Weekend", layout={"view": "cards"})

    assert (first.position, first.revision) == (1, 1)
    assert first.query_string == "topic=rl"
    assert first.layout is None
    assert (second.position, second.layout) == (2, {"view": "cards"})
    assert _names(session) == ["RL radar", "Weekend"]


def test_names_are_unique_per_account_whatever_the_case(session: Session) -> None:
    session.add(UserRow(sub="other"))
    session.flush()
    views.create_view(session, SUB, name="RL radar")

    with pytest.raises(views.ViewNameTaken):
        views.create_view(session, SUB, name="  rl   RADAR ")
    # Another account is another namespace.
    views.create_view(session, "other", name="RL radar")
    assert _names(session, "other") == ["RL radar"]


def test_an_account_keeps_at_most_a_dozen(session: Session) -> None:
    for index in range(views.MAX_VIEWS):
        views.create_view(session, SUB, name=f"view {index}")

    with pytest.raises(views.ViewLimitReached):
        views.create_view(session, SUB, name="one too many")
    assert len(views.list_views(session, SUB)) == views.MAX_VIEWS


def test_an_update_applies_only_what_it_names_and_bumps_the_revision(session: Session) -> None:
    view = views.create_view(
        session, SUB, name="RL radar", query_string="topic=rl", layout={"view": "table"}
    )

    renamed = views.update_view(session, SUB, view.id, revision=1, changes={"name": "RL watch"})
    assert (renamed.name, renamed.query_string, renamed.layout) == (
        "RL watch",
        "topic=rl",
        {"view": "table"},
    )
    assert renamed.revision == 2

    repointed = views.update_view(
        session,
        SUB,
        view.id,
        revision=2,
        changes={"query_string": "topic=nlp&days=7&view=9", "layout": None},
    )
    assert (repointed.query_string, repointed.layout, repointed.revision) == (
        "topic=nlp&days=7",
        None,
        3,
    )


def test_a_view_can_keep_its_own_name_through_a_rename(session: Session) -> None:
    view = views.create_view(session, SUB, name="RL radar")
    views.create_view(session, SUB, name="Weekend")

    same = views.update_view(session, SUB, view.id, revision=1, changes={"name": "rl radar"})
    assert same.name == "rl radar"
    with pytest.raises(views.ViewNameTaken):
        views.update_view(session, SUB, view.id, revision=2, changes={"name": "WEEKEND"})


def test_an_edit_against_an_old_revision_is_refused_with_the_current_row(
    session: Session,
) -> None:
    view = views.create_view(session, SUB, name="RL radar")
    views.update_view(session, SUB, view.id, revision=1, changes={"name": "RL watch"})

    with pytest.raises(views.ViewStale) as refused:
        views.update_view(session, SUB, view.id, revision=1, changes={"name": "Mine wins"})
    assert (refused.value.current.name, refused.value.current.revision) == ("RL watch", 2)
    assert _names(session) == ["RL watch"]

    with pytest.raises(views.ViewStale):
        views.delete_view(session, SUB, view.id, revision=1)
    assert _names(session) == ["RL watch"]


def test_moving_a_view_keeps_positions_dense(session: Session) -> None:
    a, b, c, d = (views.create_view(session, SUB, name=name) for name in "abcd")

    moved = views.update_view(session, SUB, d.id, revision=1, changes={"position": 2})
    assert moved.position == 2
    assert _names(session) == ["a", "d", "b", "c"]
    assert _positions(session) == [1, 2, 3, 4]

    views.update_view(session, SUB, a.id, revision=1, changes={"position": 99})
    assert _names(session) == ["d", "b", "c", "a"]
    assert _positions(session) == [1, 2, 3, 4]

    # Moving one view does not make the others stale: their own content did not change.
    untouched = {view.name: view.revision for view in views.list_views(session, SUB)}
    assert (untouched["b"], untouched["c"]) == (1, 1)
    assert (b.id, c.id) != (a.id, d.id)


def test_deleting_a_view_closes_the_gap(session: Session) -> None:
    views.create_view(session, SUB, name="a")
    b = views.create_view(session, SUB, name="b")
    views.create_view(session, SUB, name="c")

    views.delete_view(session, SUB, b.id, revision=1)

    assert _names(session) == ["a", "c"]
    assert _positions(session) == [1, 2]
    # And the freed name can be used again.
    assert views.create_view(session, SUB, name="b").position == 3


def test_another_accounts_view_reads_as_missing(session: Session) -> None:
    session.add(UserRow(sub="other"))
    session.flush()
    theirs = views.create_view(session, "other", name="private")

    with pytest.raises(views.ViewNotFound):
        views.update_view(session, SUB, theirs.id, revision=1, changes={"name": "mine now"})
    with pytest.raises(views.ViewNotFound):
        views.delete_view(session, SUB, theirs.id, revision=1)
    with pytest.raises(views.ViewNotFound):
        views.delete_view(session, SUB, 10_000, revision=1)
    assert _names(session, "other") == ["private"]


def test_views_are_in_the_export_and_go_with_the_account(session: Session) -> None:
    session.add(UserRow(sub="other"))
    session.flush()
    views.create_view(
        session, "other", name="RL radar", query_string="topic=rl", layout={"split": "off"}
    )

    [exported] = account.export(session, "other")["saved_views"]  # type: ignore[misc]
    assert exported["name"] == "RL radar"
    assert exported["query_string"] == "topic=rl"
    assert exported["layout"] == {"split": "off"}

    assert delete_user(session, "other") is True
    session.flush()
    assert views.list_views(session, "other") == []


def test_forget_drops_the_views_of_one_account_only(session: Session) -> None:
    session.add(UserRow(sub="other"))
    session.flush()
    views.create_view(session, SUB, name="mine")
    views.create_view(session, "other", name="theirs")

    account.forget(session, "other")

    assert _names(session) == ["mine"]
    assert _names(session, "other") == []

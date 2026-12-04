"""The parts of saved views that need no database: what a view may hold."""

import pytest
from pydantic import ValidationError

from researchscout.api.schemas import SavedViewUpdate, ViewLayout
from researchscout.store.views import (
    MAX_NAME_LENGTH,
    ViewNameInvalid,
    clean_name,
    normalize_query,
)


def test_normalize_keeps_feed_parameters_in_order_with_repeats() -> None:
    raw = "topic=rl&topic=nlp&days=14&sort=activity&revised=1"
    assert normalize_query(raw) == raw


def test_normalize_drops_what_a_view_does_not_hold() -> None:
    # A view opens at its first page, does not point at a view, and carries no stray keys.
    assert normalize_query("?page=3&view=7&topic=rl&utm_source=x&q=attention") == "topic=rl"


def test_normalize_drops_blank_values_and_cuts_long_ones() -> None:
    assert normalize_query("author=&venue=NeurIPS") == "venue=NeurIPS"
    assert normalize_query("author=" + "a" * 500) == "author=" + "a" * 200


def test_normalize_re_encodes_so_the_result_is_only_ever_a_query() -> None:
    assert normalize_query("author=a b&venue=x%26y%3Dz") == "author=a+b&venue=x%26y%3Dz"
    assert normalize_query("javascript:alert(1)") == ""
    assert normalize_query("") == ""


def test_clean_name_collapses_whitespace() -> None:
    assert clean_name("  RL   radar \n") == "RL radar"


@pytest.mark.parametrize("raw", ["", "   ", "x" * (MAX_NAME_LENGTH + 1)])
def test_clean_name_refuses_empty_and_over_long(raw: str) -> None:
    with pytest.raises(ViewNameInvalid):
        clean_name(raw)


def test_layout_keeps_only_the_choices_made() -> None:
    assert ViewLayout(view="table", split="off").stored() == {"view": "table", "split": "off"}
    # "on" is the default spelled out by an older page: nothing to keep.
    assert ViewLayout(view="table", split="on").stored() == {"view": "table"}
    assert ViewLayout(split="on").stored() is None
    assert ViewLayout(view="cards").stored() == {"view": "cards"}
    # The plain list is the absence of a layout, not an empty one.
    assert ViewLayout().stored() is None


def test_layout_refuses_window_preferences_and_unknown_values() -> None:
    with pytest.raises(ValidationError):
        ViewLayout.model_validate({"rail": "collapsed"})
    with pytest.raises(ValidationError):
        ViewLayout.model_validate({"view": "mosaic"})


def test_an_update_tells_a_cleared_layout_from_an_untouched_one() -> None:
    untouched = SavedViewUpdate.model_validate({"revision": 1, "name": "x"})
    cleared = SavedViewUpdate.model_validate({"revision": 1, "layout": None})
    assert "layout" not in untouched.model_fields_set
    assert "layout" in cleared.model_fields_set and cleared.layout is None

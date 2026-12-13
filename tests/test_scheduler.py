"""Unit tests for the refresh scheduler's mechanics (no DB, no network)."""

from contextlib import nullcontext
from datetime import datetime, time, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from researchscout.config import Settings
from researchscout.scheduler import Scheduler, Task, build_tasks

NY = ZoneInfo("America/New_York")


def test_task_due_compares_against_deadline() -> None:
    wall = datetime(2026, 8, 4, 12, 0, tzinfo=NY)
    task = Task("t", 10.0, lambda: None, next_at=100.0)
    assert not task.due(99.0, wall)
    assert task.due(100.0, wall)
    assert task.due(101.0, wall)


def test_run_pass_runs_every_task_in_order() -> None:
    calls: list[str] = []
    tasks = [
        Task("a", 1.0, lambda: calls.append("a")),
        Task("b", 1.0, lambda: calls.append("b")),
    ]
    ran = Scheduler(tasks, clock=lambda: 0.0).run_pass()
    assert ran == ["a", "b"]
    assert calls == ["a", "b"]


def test_failing_task_does_not_stop_the_others() -> None:
    calls: list[str] = []

    def boom() -> None:
        raise RuntimeError("nope")

    tasks = [
        Task("bad", 1.0, boom),
        Task("good", 1.0, lambda: calls.append("good")),
    ]
    ran = Scheduler(tasks, clock=lambda: 0.0).run_pass()
    assert ran == ["bad", "good"]
    assert calls == ["good"]


def test_run_due_respects_intervals() -> None:
    calls: list[str] = []
    now = {"t": 1000.0}
    task = Task("x", 60.0, lambda: calls.append("x"))
    sched = Scheduler([task], clock=lambda: now["t"])

    assert sched.run_due(now["t"]) == ["x"]  # cold start: next_at 0 -> due
    assert sched.run_due(now["t"]) == []  # just ran, rescheduled ~1060
    now["t"] += 61.0
    assert sched.run_due(now["t"]) == ["x"]  # interval elapsed
    assert calls == ["x", "x"]


def test_run_forever_stops_when_asked() -> None:
    calls: list[str] = []
    ticks = {"n": 0}

    def stop() -> bool:
        ticks["n"] += 1
        return ticks["n"] > 5

    sched = Scheduler(
        [Task("x", 0.0, lambda: calls.append("x"))],
        tick_sec=0.0,
        clock=lambda: 0.0,
        sleep=lambda _: None,
    )
    sched.run_forever(stop)
    assert calls  # ran at least once before the stop signal


def test_build_tasks_maps_settings_intervals() -> None:
    settings = Settings(
        scheduler_catalog_interval_sec=333,
        scheduler_digest_interval_sec=444,
        scheduler_topics_interval_sec=555,
        scheduler_report_interval_sec=666,
        scheduler_health_interval_sec=777,
    )
    tasks = build_tasks(settings)
    assert [t.name for t in tasks] == ["catalog", "digest", "topics", "report", "health"]
    assert [t.interval_sec for t in tasks] == [333, 444, 555, 666, 777]


def test_tasks_are_on_intervals_unless_times_are_configured() -> None:
    # The default has to be exactly the old behaviour, so a local checkout notices nothing.
    for task in build_tasks(Settings()):
        assert task.at == ()


def test_configured_times_move_the_named_tasks_onto_the_clock() -> None:
    settings = Settings(
        scheduler_batch_pipeline=True,
        scheduler_pipeline_at="05:00,10:00,14:00,17:00",
        scheduler_daily_at="17:00",
        scheduler_timezone="America/New_York",
    )
    by_name = {task.name: task for task in build_tasks(settings)}
    assert by_name["ingest"].at == (time(5, 0), time(10, 0), time(14, 0), time(17, 0))
    # Unset, the signal and citation groups follow the pipeline times.
    assert by_name["signals"].at == by_name["ingest"].at
    assert by_name["citations"].at == by_name["ingest"].at
    assert by_name["catalog"].at == (time(17, 0),)
    assert by_name["report"].at == (time(17, 0),)  # unset report times stay with the daily set
    assert by_name["ingest"].zone.key == "America/New_York"
    assert by_name["health"].at == ()  # the health task stays on its interval everywhere


def test_signal_and_citation_groups_take_their_own_times() -> None:
    settings = Settings(
        scheduler_batch_pipeline=True,
        scheduler_pipeline_at="00:30",
        scheduler_signals_at="08:00,18:00",
        scheduler_citations_at="06:00",
        scheduler_daily_at="17:00",
        scheduler_report_at="07:00",
    )
    by_name = {task.name: task for task in build_tasks(settings)}
    assert by_name["ingest"].at == (time(0, 30),)
    assert by_name["signals"].at == (time(8, 0), time(18, 0))
    assert by_name["citations"].at == (time(6, 0),)
    assert by_name["report"].at == (time(7, 0),)


def test_the_report_can_run_on_its_own_clock() -> None:
    # It describes the day's announcement, so the deployment runs it after the evening fetch
    # while the rest of the daily set keeps its afternoon slot.
    settings = Settings(
        scheduler_batch_pipeline=True,
        scheduler_daily_at="17:00",
        scheduler_report_at="21:00",
    )
    by_name = {task.name: task for task in build_tasks(settings)}
    assert by_name["report"].at == (time(21, 0),)
    assert by_name["digest"].at == (time(17, 0),)
    assert by_name["catalog"].at == (time(17, 0),)


def test_a_wall_clock_task_waits_for_its_next_slot() -> None:
    # Starting at 15:02 must not fire the 14:00 run: on a restart loop that would mean a fetch
    # every time the process came up.
    calls: list[str] = []
    task = Task(
        "x",
        60.0,
        lambda: calls.append("x"),
        at=(time(14, 0), time(17, 0)),
        zone=NY,
    )
    now = {"wall": datetime(2026, 8, 4, 15, 2, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    assert task.next_wall == datetime(2026, 8, 4, 17, 0, tzinfo=NY)
    assert sched.run_due(0.0) == []  # not due: the next slot is 17:00
    assert calls == []
    now["wall"] = datetime(2026, 8, 4, 17, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    assert calls == ["x"]


def test_a_wall_clock_task_reschedules_onto_the_following_slot() -> None:
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    task = Task("x", 60.0, lambda: None, at=(time(14, 0), time(17, 0)), zone=NY)
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    assert task.next_wall == datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # Having just run at 14:00, the next deadline is 17:00 rather than 14:00 again.
    assert task.next_wall == datetime(2026, 8, 4, 17, 0, tzinfo=NY)


def test_a_slot_slept_over_fires_once_on_wake() -> None:
    # The host slept from before 05:00 until 10:38, freezing the monotonic clock; on wake the
    # 05:00 deadline is in the past. Exactly one catch-up run, then onto the 14:00 slot -
    # judged by monotonic time instead, the deadline would still be hours away.
    calls: list[str] = []
    slots = (time(5, 0), time(10, 0), time(14, 0), time(17, 0))
    task = Task("x", 60.0, lambda: calls.append("x"), at=slots, zone=NY)
    now = {"wall": datetime(2026, 8, 6, 4, 0, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    assert task.next_wall == datetime(2026, 8, 6, 5, 0, tzinfo=NY)
    now["wall"] = datetime(2026, 8, 6, 10, 38, tzinfo=NY)  # asleep through 05:00 and 10:00
    assert sched.run_due(0.0) == ["x"]  # the monotonic clock never moved
    assert calls == ["x"]
    assert task.next_wall == datetime(2026, 8, 6, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == []  # one catch-up covers the backlog, not one per slot


def test_a_failed_wall_clock_run_retries_after_the_delay() -> None:
    outcomes = {"fail": True}

    def run() -> None:
        if outcomes["fail"]:
            raise RuntimeError("upstream down")

    task = Task("x", 60.0, run, at=(time(14, 0), time(17, 0)), zone=NY)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # Failed: re-armed half an hour out instead of conceding the day to 17:00.
    assert task.next_wall == datetime(2026, 8, 4, 14, 30, tzinfo=NY)
    assert task.retries_left == task.max_retries - 1

    outcomes["fail"] = False
    now["wall"] = datetime(2026, 8, 4, 14, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # Succeeded: onto the real slot, with the retry budget reset for it.
    assert task.next_wall == datetime(2026, 8, 4, 17, 0, tzinfo=NY)
    assert task.retries_left == task.max_retries


def test_the_retry_never_passes_the_next_slot() -> None:
    def run() -> None:
        raise RuntimeError("still down")

    task = Task("x", 60.0, run, at=(time(14, 0), time(15, 0)), zone=NY, retry_delay_sec=7200.0)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # A two-hour delay would land at 16:00, past the 15:00 slot: capped at the slot, so
    # a retry can only ever move work earlier than the schedule already would.
    assert task.next_wall == datetime(2026, 8, 4, 15, 0, tzinfo=NY)


def test_retries_exhaust_onto_the_following_slot() -> None:
    def run() -> None:
        raise RuntimeError("still down")

    task = Task("x", 60.0, run, at=(time(14, 0), time(17, 0)), zone=NY, max_retries=1)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    assert task.next_wall == datetime(2026, 8, 4, 14, 30, tzinfo=NY)

    now["wall"] = datetime(2026, 8, 4, 14, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # Budget spent: the next deadline is the real slot, and the budget resets with it.
    assert task.next_wall == datetime(2026, 8, 4, 17, 0, tzinfo=NY)
    assert task.retries_left == 1


def test_a_quota_failure_concedes_the_slot() -> None:
    """A spent daily cap does not come back in half an hour; retrying only builds a streak."""

    class _Quota(Exception):
        status_code = 429

    def run() -> None:
        raise _Quota("Error code: 429 - Rate limit exceeded: free-models-per-day")

    task = Task("x", 60.0, run, at=(time(14, 0), time(17, 0)), zone=NY)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # Straight onto the next real slot, with the retry budget untouched for it.
    assert task.next_wall == datetime(2026, 8, 4, 17, 0, tzinfo=NY)
    assert task.retries_left == task.max_retries


def _down() -> None:
    raise RuntimeError("arxiv: fetched=0 new=0, stopped early: 403 Forbidden from export.arxiv.org")


_CATCH_UP = (time(8, 0), time(18, 0))


def test_a_conceded_slot_takes_the_next_catch_up_time() -> None:
    """One slot a day and an upstream down for the night: the next try is not a day away."""
    task = Task("ingest", 60.0, _down, at=(time(0, 30),), zone=NY, catch_up_at=_CATCH_UP)
    now = {"wall": datetime(2026, 12, 1, 23, 0, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    # The slot and both of its retries fail before anything is conceded.
    for minute in (30, 60, 90):
        assert not task.catching_up
        now["wall"] = datetime(2026, 12, 2, 0, 0, tzinfo=NY) + timedelta(minutes=minute)
        assert sched.run_due(0.0) == ["ingest"]
    assert task.next_wall == datetime(2026, 12, 2, 8, 0, tzinfo=NY)
    assert task.catching_up
    assert task.retries_left == task.max_retries  # a catch-up is a full attempt


def test_a_catch_up_that_fails_moves_to_the_next_one_then_back_to_the_slot() -> None:
    task = Task(
        "ingest", 60.0, _down, at=(time(0, 30),), zone=NY, catch_up_at=_CATCH_UP, max_retries=0
    )
    now = {"wall": datetime(2026, 12, 1, 23, 0, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 12, 2, 0, 30, tzinfo=NY)
    sched.run_due(0.0)
    assert task.next_wall == datetime(2026, 12, 2, 8, 0, tzinfo=NY)
    now["wall"] = task.next_wall
    sched.run_due(0.0)
    assert task.next_wall == datetime(2026, 12, 2, 18, 0, tzinfo=NY)
    now["wall"] = task.next_wall
    sched.run_due(0.0)
    # No catch-up time is left before the task's own slot, so the slot it is.
    assert task.next_wall == datetime(2026, 12, 3, 0, 30, tzinfo=NY)
    assert not task.catching_up


def test_a_catch_up_never_passes_the_tasks_own_next_slot() -> None:
    task = Task(
        "x", 60.0, _down, at=(time(14, 0), time(17, 0)), zone=NY, catch_up_at=(time(18, 0),),
        max_retries=0,
    )  # fmt: skip
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    sched.run_due(0.0)
    assert task.next_wall == datetime(2026, 8, 4, 17, 0, tzinfo=NY)
    assert not task.catching_up


def test_a_catch_up_that_lands_brings_the_rest_of_the_pipeline_forward() -> None:
    """What the catch-up fetched should not sit unprocessed until the next night."""
    outcomes = {"fail": True}
    ran: list[str] = []

    def ingest() -> None:
        if outcomes["fail"]:
            _down()
        ran.append("ingest")
        now["wall"] += timedelta(minutes=4)  # a walk takes a while

    pipeline = (time(0, 30),)
    tasks = [
        Task(
            "ingest",
            60.0,
            ingest,
            at=pipeline,
            zone=NY,
            catch_up_at=_CATCH_UP,
            max_retries=0,
            followers=("index", "fulltext", "absent"),
        ),  # fmt: skip
        Task("index", 60.0, lambda: ran.append("index"), at=pipeline, zone=NY),
        Task("fulltext", 60.0, lambda: ran.append("fulltext"), at=pipeline, zone=NY),
        Task("digest", 60.0, lambda: ran.append("digest"), at=(time(17, 0),), zone=NY),
    ]
    now = {"wall": datetime(2026, 12, 1, 23, 0, tzinfo=NY)}
    sched = Scheduler(tasks, clock=lambda: 0.0, wall=lambda: now["wall"])

    # The night the upstream is down: ingest fails, the others run on nothing.
    now["wall"] = datetime(2026, 12, 2, 0, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["ingest", "index", "fulltext"]
    ran.clear()

    outcomes["fail"] = False
    now["wall"] = datetime(2026, 12, 2, 8, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["ingest"]
    # The followers are due from the moment the walk ended and run on the next tick, in
    # pipeline order; a task outside the pipeline set is left on its own clock.
    assert sched.run_due(0.0) == ["index", "fulltext"]
    assert ran == ["ingest", "index", "fulltext"]
    # Everyone is back on the real slot afterwards.
    slot = datetime(2026, 12, 3, 0, 30, tzinfo=NY)
    assert [t.next_wall for t in tasks[:3]] == [slot, slot, slot]
    assert not tasks[0].catching_up


def test_an_ordinary_success_brings_nothing_forward() -> None:
    ran: list[str] = []
    pipeline = (time(0, 30),)
    tasks = [
        Task(
            "ingest",
            60.0,
            lambda: ran.append("ingest"),
            at=pipeline,
            zone=NY,
            catch_up_at=_CATCH_UP,
            followers=("index",),
        ),  # fmt: skip
        Task("index", 60.0, lambda: ran.append("index"), at=pipeline, zone=NY),
    ]
    now = {"wall": datetime(2026, 12, 1, 23, 0, tzinfo=NY)}
    sched = Scheduler(tasks, clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 12, 2, 0, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["ingest", "index"]
    now["wall"] = datetime(2026, 12, 2, 0, 31, tzinfo=NY)
    assert sched.run_due(0.0) == []
    assert ran == ["ingest", "index"]


def test_a_spent_quota_earns_no_catch_up() -> None:
    class _Quota(Exception):
        status_code = 429

    def run() -> None:
        raise _Quota("Error code: 429 - Rate limit exceeded: free-models-per-day")

    task = Task("topics", 60.0, run, at=(time(0, 30),), zone=NY, catch_up_at=_CATCH_UP)
    now = {"wall": datetime(2026, 12, 1, 23, 0, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 12, 2, 0, 30, tzinfo=NY)
    sched.run_due(0.0)
    assert task.next_wall == datetime(2026, 12, 3, 0, 30, tzinfo=NY)
    assert not task.catching_up


def test_a_catch_up_owed_at_start_up_is_read_from_the_ledger(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A deploy between the lost slot and the catch-up time must not cost the catch-up."""
    owed = Task(
        "ingest", 60.0, lambda: None, at=(time(0, 30),), zone=NY, catch_up_at=_CATCH_UP,
        last_failed=lambda: True,
    )  # fmt: skip
    settled = Task(
        "revisions", 60.0, lambda: None, at=(time(1, 30),), zone=NY, catch_up_at=_CATCH_UP,
        last_failed=lambda: False,
    )  # fmt: skip
    started = datetime(2026, 12, 2, 16, 1, tzinfo=NY)
    with caplog.at_level("INFO", logger="researchscout.scheduler"):
        sched = Scheduler([owed, settled], clock=lambda: 0.0, wall=lambda: started)

    # Armed for the named time, never run on start-up: a restart loop fetches nothing.
    assert sched.run_due(0.0) == []
    assert owed.next_wall == datetime(2026, 12, 2, 18, 0, tzinfo=NY)
    assert owed.catching_up
    assert settled.next_wall == datetime(2026, 12, 3, 1, 30, tzinfo=NY)
    assert not settled.catching_up
    summary = "\n".join(caplog.messages)
    assert "ingest at 00:30 America/New_York, next 2026-12-02 18:00 (catch-up)" in summary
    assert "revisions at 01:30 America/New_York, next 2026-12-03 01:30;" not in summary
    assert "revisions at 01:30 America/New_York, next 2026-12-03 01:30" in summary


def test_the_ingest_catch_up_is_off_unless_configured() -> None:
    tasks = {t.name: t for t in build_tasks(Settings(scheduler_batch_pipeline=True))}
    assert tasks["ingest"].catch_up_at == ()
    assert tasks["ingest"].followers == ()
    assert tasks["ingest"].last_failed is None

    clocked = Settings(scheduler_batch_pipeline=True, scheduler_pipeline_at="00:30")
    assert {t.name: t for t in build_tasks(clocked)}["ingest"].catch_up_at == ()


def test_configured_catch_up_times_reach_the_ingest_task_only() -> None:
    settings = Settings(
        scheduler_batch_pipeline=True,
        scheduler_pipeline_at="00:30",
        scheduler_revisions_at="01:30",
        scheduler_ingest_catch_up_at="18:00, 08:00",
        retention_days=10,
    )
    tasks = {t.name: t for t in build_tasks(settings)}
    ingest = tasks["ingest"]
    assert ingest.catch_up_at == (time(8, 0), time(18, 0))
    assert ingest.followers == ("retention", "categorize", "index", "fulltext", "topics")
    assert ingest.last_failed is not None
    assert all(not t.catch_up_at for name, t in tasks.items() if name != "ingest")

    no_retention = settings.model_copy(update={"retention_days": 0})
    assert "topics" not in {t.name: t for t in build_tasks(no_retention)}["ingest"].followers

    # On intervals there is no slot to lose, so the times are carried but inert.
    intervals = Settings(scheduler_batch_pipeline=True, scheduler_ingest_catch_up_at="08:00")
    loose = {t.name: t for t in build_tasks(intervals)}["ingest"]
    assert loose.followers == () and loose.last_failed is None


def test_the_last_run_is_read_from_the_ledger_and_never_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import researchscout.scheduler as scheduler_mod

    rows: dict[str, object] = {
        "ingest": SimpleNamespace(ok=False),
        "index": SimpleNamespace(ok=True),
    }
    monkeypatch.setattr("researchscout.store.db.session_scope", lambda: nullcontext(None))
    monkeypatch.setattr(
        "researchscout.store.runs.last_finished", lambda session, task: rows.get(task)
    )
    assert scheduler_mod._last_run_failed("ingest") is True
    assert scheduler_mod._last_run_failed("index") is False
    assert scheduler_mod._last_run_failed("never-ran") is False

    def broken() -> object:
        raise RuntimeError("database is starting up")

    monkeypatch.setattr("researchscout.store.db.session_scope", broken)
    assert scheduler_mod._last_run_failed("ingest") is False


def test_an_absorbed_retry_does_not_reach_the_error_reporter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only the failure that concedes the slot reports; absorbed attempts stay in the ledger."""
    captured: list[BaseException] = []
    monkeypatch.setattr("researchscout.scheduler.observe.capture_exception", captured.append)

    def run() -> None:
        raise RuntimeError("upstream down")

    task = Task("x", 60.0, run, at=(time(14, 0),), zone=NY)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    assert captured == []  # first attempt: a retry is armed, nothing reported
    now["wall"] = datetime(2026, 8, 4, 14, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    assert captured == []  # second attempt: the last retry, still absorbed
    now["wall"] = datetime(2026, 8, 4, 15, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    assert len(captured) == 1  # budget spent: the conceding failure is the one report


def test_an_interval_task_failure_reaches_the_error_reporter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No retry budget to absorb it, so an interval task's failure reports at once."""
    captured: list[BaseException] = []
    monkeypatch.setattr("researchscout.scheduler.observe.capture_exception", captured.append)

    def run() -> None:
        raise RuntimeError("nope")

    Scheduler([Task("x", 60.0, run)], clock=lambda: 0.0).run_pass()
    assert len(captured) == 1


def test_a_quota_concession_is_not_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    """A spent daily cap is a documented operating state, not an incident."""
    captured: list[BaseException] = []
    monkeypatch.setattr("researchscout.scheduler.observe.capture_exception", captured.append)

    class _Quota(Exception):
        status_code = 429

    def run() -> None:
        raise _Quota("Error code: 429 - Rate limit exceeded: free-models-per-day")

    task = Task("x", 60.0, run, at=(time(14, 0), time(17, 0)), zone=NY)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    assert captured == []


def test_a_throttle_shaped_failure_waits_twice_as_long() -> None:
    """An upstream that asked for a pause is not helped by knocking again in half an hour."""

    def run() -> None:
        raise RuntimeError("stopped early: Client error '429 Unknown Error' for url 'x'")

    task = Task("x", 60.0, run, at=(time(14, 0), time(17, 0)), zone=NY)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # Twice the plain retry delay: a full hour out instead of thirty minutes.
    assert task.next_wall == datetime(2026, 8, 4, 15, 0, tzinfo=NY)


def test_the_doubled_throttle_wait_still_never_passes_the_next_slot() -> None:
    def run() -> None:
        raise RuntimeError("429 from upstream")

    task = Task("x", 60.0, run, at=(time(14, 0), time(14, 45)), zone=NY)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([task], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["x"]
    # An hour would land at 15:00, past the 14:45 slot: capped at the slot as ever.
    assert task.next_wall == datetime(2026, 8, 4, 14, 45, tzinfo=NY)


def _throttle() -> None:
    raise RuntimeError("stopped early: Client error '429 Unknown Error' for url 'x'")


def test_a_throttled_task_holds_its_upstream_for_the_others() -> None:
    """The night of 2026-10-17: ingest's retry landed on the revisions slot, both walked
    arXiv back to back into one block. Now revisions waits out the same pause."""
    calls: list[str] = []
    outcome = {"ingest": "throttle"}

    def ingest() -> None:
        calls.append("ingest")
        if outcome["ingest"] == "throttle":
            _throttle()

    ingest_task = Task("ingest", 60.0, ingest, at=(time(0, 30),), zone=NY, upstream="arxiv")
    revisions = Task(
        "revisions",
        60.0,
        lambda: calls.append("revisions"),
        at=(time(1, 30),),
        zone=NY,
        upstream="arxiv",
    )
    now = {"wall": datetime(2026, 10, 17, 0, 0, tzinfo=NY)}
    sched = Scheduler([ingest_task, revisions], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 10, 17, 0, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["ingest"]
    assert ingest_task.next_wall == datetime(2026, 10, 17, 1, 30, tzinfo=NY)

    # 01:30: ingest's retry and the revisions slot are both due. Ingest goes first, is
    # throttled again, and revisions is pushed to the new end of the pause, unrun.
    now["wall"] = datetime(2026, 10, 17, 1, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["ingest"]
    assert revisions.next_wall == datetime(2026, 10, 17, 2, 30, tzinfo=NY)
    assert revisions.retries_left == revisions.max_retries  # a deferral spends no retry
    assert calls == ["ingest", "ingest"]

    # 02:30: arXiv answers ingest, which lifts the pause, so revisions runs right behind.
    outcome["ingest"] = "ok"
    now["wall"] = datetime(2026, 10, 17, 2, 30, tzinfo=NY)
    assert sched.run_due(0.0) == ["ingest", "revisions"]
    assert revisions.next_wall == datetime(2026, 10, 18, 1, 30, tzinfo=NY)


def test_a_deferral_never_passes_the_tasks_own_next_slot() -> None:
    first = Task("a", 60.0, _throttle, at=(time(14, 0),), zone=NY, upstream="arxiv")
    second = Task(
        "b", 60.0, lambda: None, at=(time(14, 0), time(14, 20)), zone=NY, upstream="arxiv"
    )
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([first, second], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["a"]
    # The pause runs to 15:00, but b's own 14:20 slot comes first.
    assert second.next_wall == datetime(2026, 8, 4, 14, 20, tzinfo=NY)


def test_a_plain_failure_holds_nobody_back() -> None:
    def down() -> None:
        raise RuntimeError("The read operation timed out")

    first = Task("a", 60.0, down, at=(time(14, 0),), zone=NY, upstream="arxiv")
    second = Task("b", 60.0, lambda: None, at=(time(14, 0),), zone=NY, upstream="arxiv")
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([first, second], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["a", "b"]


def test_a_throttle_on_one_upstream_leaves_other_tasks_alone() -> None:
    first = Task("a", 60.0, _throttle, at=(time(14, 0),), zone=NY, upstream="arxiv")
    other = Task("b", 60.0, lambda: None, at=(time(14, 0),), zone=NY, upstream="s2")
    plain = Task("c", 60.0, lambda: None, at=(time(14, 0),), zone=NY)
    now = {"wall": datetime(2026, 8, 4, 13, 59, tzinfo=NY)}
    sched = Scheduler([first, other, plain], clock=lambda: 0.0, wall=lambda: now["wall"])

    now["wall"] = datetime(2026, 8, 4, 14, 0, tzinfo=NY)
    assert sched.run_due(0.0) == ["a", "b", "c"]


def test_the_arxiv_walks_share_one_upstream() -> None:
    settings = Settings(scheduler_batch_pipeline=True, scheduler_revisions_at="01:30")
    upstreams = {t.name: t.upstream for t in build_tasks(settings)}
    assert upstreams["ingest"] == "arxiv"
    assert upstreams["revisions"] == "arxiv"
    assert upstreams["citations"] is None  # Semantic Scholar is its own pool


def test_retention_runs_after_ingest_and_topics_close_the_pipeline() -> None:
    settings = Settings(
        scheduler_batch_pipeline=True,
        scheduler_pipeline_at="00:30",
        scheduler_daily_at="17:00",
        retention_days=10,
    )
    tasks = build_tasks(settings)
    names = [t.name for t in tasks]
    assert names.index("retention") == names.index("ingest") + 1
    assert names.index("topics") == names.index("fulltext") + 1
    assert names.count("topics") == 1
    topics = tasks[names.index("topics")]
    assert topics.at == (time(0, 30), time(17, 0))


def test_without_retention_the_pipeline_is_unchanged() -> None:
    settings = Settings(
        scheduler_batch_pipeline=True,
        scheduler_pipeline_at="00:30",
        scheduler_daily_at="17:00",
    )
    tasks = build_tasks(settings)
    names = [t.name for t in tasks]
    assert "retention" not in names
    assert names.index("topics") > names.index("digest")
    assert tasks[names.index("topics")].at == (time(17, 0),)


def test_the_retention_task_reports_off_without_a_window() -> None:
    import researchscout.scheduler as scheduler_mod

    assert scheduler_mod._retention(Settings(retention_days=0)) == "off"


def test_an_interval_task_still_starts_due() -> None:
    task = Task("x", 60.0, lambda: None)
    Scheduler([task], clock=lambda: 1000.0, wall=lambda: datetime(2026, 8, 4, 15, 2, tzinfo=NY))
    assert task.next_at == 0.0  # untouched: a fresh process does interval work at once


def test_run_pass_ignores_the_clock_entirely() -> None:
    # --once is a cron entry point: it runs everything whatever the schedule says.
    calls: list[str] = []
    task = Task("x", 60.0, lambda: calls.append("x"), at=(time(17, 0),), zone=NY)
    sched = Scheduler(
        [task], clock=lambda: 0.0, wall=lambda: datetime(2026, 8, 4, 15, 2, tzinfo=NY)
    )
    assert sched.run_pass() == ["x"]
    assert calls == ["x"]


def test_the_stream_owns_the_pipeline_by_default() -> None:
    """Adding these where the stream already runs means two processes on one address."""
    assert "ingest" not in [t.name for t in build_tasks(Settings())]


def test_batch_pipeline_adds_the_work_the_stream_would_do() -> None:
    """An install without the stream would otherwise never see another paper."""
    settings = Settings(
        scheduler_batch_pipeline=True,
        scheduler_ingest_interval_sec=11,
        scheduler_categorize_interval_sec=15,
        scheduler_index_interval_sec=22,
        scheduler_fulltext_interval_sec=33,
        scheduler_signals_interval_sec=44,
    )
    tasks = build_tasks(settings)
    assert [t.name for t in tasks] == [
        "ingest",
        "categorize",
        "index",
        "fulltext",
        "signals",
        "citations",
        "catalog",
        "digest",
        "topics",
        "report",
        "health",
    ]
    assert [t.interval_sec for t in tasks[:5]] == [11, 15, 22, 33, 44]


def test_the_revisions_sweep_needs_its_own_slot() -> None:
    """Unset means not scheduled at all - an interval default would re-walk hourly."""
    on = Settings(scheduler_batch_pipeline=True, scheduler_revisions_at="01:30")
    assert "revisions" in [t.name for t in build_tasks(on)]
    off = Settings(scheduler_batch_pipeline=True)
    assert "revisions" not in [t.name for t in build_tasks(off)]


def _patch_source_run(
    monkeypatch: pytest.MonkeyPatch, sources: list[object], fake_run_ingest: object
) -> None:
    from datetime import UTC, datetime

    monkeypatch.setattr("researchscout.sources.enabled_sources", lambda kind=None: sources)
    monkeypatch.setattr("researchscout.ingest.pipeline.run_ingest", fake_run_ingest)
    monkeypatch.setattr(
        "researchscout.ingest.pipeline.window_start",
        lambda session, name, **kwargs: datetime(2026, 8, 1, tzinfo=UTC),
    )
    monkeypatch.setattr("researchscout.store.db.session_scope", lambda: nullcontext(None))


class _Source:
    def __init__(self, name: str) -> None:
        self.name = name


def test_one_failing_source_does_not_stop_the_others(monkeypatch: pytest.MonkeyPatch) -> None:
    """A rate-limited upstream is normal; it must not cost the others their turn — but the
    aggregate still raises so the ledger row names the failure."""
    import httpx

    import researchscout.scheduler as scheduler_mod

    seen: list[str] = []

    def fake_run_ingest(session: object, source: object, since: object, **kwargs: object) -> object:
        name = getattr(source, "name", "?")
        seen.append(name)
        if name == "broken":
            raise httpx.HTTPError("429 from upstream")
        return SimpleNamespace(
            source=name,
            fetched=1,
            new_papers=1,
            signals=0,
            skipped=0,
            stopped_early=None,
            stopped_by_error=False,
            out_of_window=0,
        )

    _patch_source_run(monkeypatch, [_Source("broken"), _Source("fine")], fake_run_ingest)

    with pytest.raises(RuntimeError) as excinfo:
        scheduler_mod._ingest(Settings())
    assert seen == ["broken", "fine"]
    # The note names the broken source and still carries the healthy one's outcome.
    assert "broken: failed" in str(excinfo.value)
    assert "fine: fetched=1" in str(excinfo.value)


def test_an_error_stop_fails_the_ledger_row(monkeypatch: pytest.MonkeyPatch) -> None:
    """A walk that lands a page then rate-limits out must not read as success - the pages
    it committed stand, but repeated truncation quietly thins coverage."""
    import researchscout.scheduler as scheduler_mod

    def fake_run_ingest(session: object, source: object, since: object, **kwargs: object) -> object:
        return SimpleNamespace(
            source="arxiv",
            fetched=100,
            new_papers=93,
            signals=0,
            skipped=0,
            stopped_early="429 from upstream",
            stopped_by_error=True,
            out_of_window=0,
        )

    _patch_source_run(monkeypatch, [_Source("arxiv")], fake_run_ingest)

    with pytest.raises(RuntimeError) as excinfo:
        scheduler_mod._ingest(Settings())
    # The note still carries what landed before the stop.
    assert "fetched=100" in str(excinfo.value)
    assert "stopped early: 429" in str(excinfo.value)


def test_a_non_http_failure_is_isolated_too(monkeypatch: pytest.MonkeyPatch) -> None:
    """A parse or database error in one source must not cost the sources after it."""
    import researchscout.scheduler as scheduler_mod

    seen: list[str] = []

    def fake_run_ingest(session: object, source: object, since: object, **kwargs: object) -> object:
        name = getattr(source, "name", "?")
        seen.append(name)
        if name == "broken":
            raise ValueError("malformed payload")
        return SimpleNamespace(
            source=name,
            fetched=0,
            new_papers=0,
            signals=3,
            skipped=0,
            stopped_early=None,
            stopped_by_error=False,
            out_of_window=0,
        )

    _patch_source_run(monkeypatch, [_Source("broken"), _Source("fine")], fake_run_ingest)

    with pytest.raises(RuntimeError):
        scheduler_mod._signals(Settings())
    assert seen == ["broken", "fine"]


def test_signals_excludes_the_citation_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    """Citations belong to the walker task; the fast poll must not double-fetch them."""
    import researchscout.scheduler as scheduler_mod

    seen: list[str] = []

    def fake_run_ingest(session: object, source: object, since: object, **kwargs: object) -> object:
        seen.append(getattr(source, "name", "?"))
        return SimpleNamespace(
            source="x",
            fetched=0,
            new_papers=0,
            signals=0,
            skipped=0,
            stopped_early=None,
            stopped_by_error=False,
            out_of_window=0,
        )

    sources = [_Source("semantic_scholar"), _Source("hf_trending"), _Source("openalex")]
    _patch_source_run(monkeypatch, sources, fake_run_ingest)

    scheduler_mod._signals(Settings())
    assert seen == ["hf_trending"]


def test_recorded_wrapper_writes_the_ledger_in_two_phases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A row opens before the task runs and completes after — a hang leaves the open row."""
    import researchscout.scheduler as scheduler_mod

    events: list[tuple[str, object]] = []

    def fake_started(session: object, task: str, *, started_at: object) -> int:
        events.append(("open", task))
        return 7

    def fake_finished(
        session: object, run_id: int, *, finished_at: object, ok: bool, note: str = ""
    ) -> None:
        events.append(("finish", (run_id, ok, note)))

    monkeypatch.setattr("researchscout.store.runs.record_task_started", fake_started)
    monkeypatch.setattr("researchscout.store.runs.record_task_finished", fake_finished)
    monkeypatch.setattr("researchscout.store.db.session_scope", lambda: nullcontext(None))

    scheduler_mod._recorded("fine", lambda: "did the thing")()

    def boom() -> str:
        raise RuntimeError("no")

    with pytest.raises(RuntimeError):
        scheduler_mod._recorded("broken", boom)()

    assert events == [
        ("open", "fine"),
        ("finish", (7, True, "did the thing")),
        ("open", "broken"),
        ("finish", (7, False, "no")),
    ]


def test_recorded_falls_back_to_a_single_write_when_the_open_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bookkeeping trouble must not stop the task, and the run still lands in the ledger."""
    import researchscout.scheduler as scheduler_mod

    entries: list[tuple[str, bool, str]] = []

    def fake_record(name: str, started: object, *, ok: bool, note: str = "") -> None:
        entries.append((name, ok, note))

    def broken_started(session: object, task: str, *, started_at: object) -> int:
        raise RuntimeError("ledger down")

    monkeypatch.setattr("researchscout.store.runs.record_task_started", broken_started)
    monkeypatch.setattr("researchscout.store.db.session_scope", lambda: nullcontext(None))
    monkeypatch.setattr(scheduler_mod, "_record_safely", fake_record)

    scheduler_mod._recorded("fine", lambda: "note")()
    assert entries == [("fine", True, "note")]


def _patch_health(
    monkeypatch: pytest.MonkeyPatch, *, failing: bool, previous_note: str | None
) -> str:
    """Stub the health task's collaborators; return the summary its checks produce."""
    from researchscout.health import HealthCheck, summarize

    detail = "failing repeatedly: topics (429)"
    checks = [HealthCheck("task_streaks", "fail" if failing else "ok", detail)]
    previous = None if previous_note is None else SimpleNamespace(note=previous_note)
    monkeypatch.setattr("researchscout.store.db.session_scope", lambda: nullcontext(None))
    monkeypatch.setattr("researchscout.health.run_health_checks", lambda session, settings: checks)
    monkeypatch.setattr("researchscout.store.runs.last_finished", lambda session, task: previous)
    return summarize(checks)


def test_health_raises_on_a_new_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    import researchscout.scheduler as scheduler_mod

    note = _patch_health(monkeypatch, failing=True, previous_note=None)
    with pytest.raises(RuntimeError, match="task_streaks=fail"):
        scheduler_mod._health(Settings())
    assert "topics" in note


def test_health_repeats_an_unchanged_failure_quietly(monkeypatch: pytest.MonkeyPatch) -> None:
    import researchscout.scheduler as scheduler_mod

    note = _patch_health(monkeypatch, failing=True, previous_note=None)
    _patch_health(monkeypatch, failing=True, previous_note=note)
    assert scheduler_mod._health(Settings()) == "still failing: " + note


def test_health_stays_quiet_behind_its_own_suppressed_note(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import researchscout.scheduler as scheduler_mod

    note = _patch_health(monkeypatch, failing=True, previous_note=None)
    _patch_health(monkeypatch, failing=True, previous_note="still failing: " + note)
    assert scheduler_mod._health(Settings()) == "still failing: " + note


def test_health_raises_again_when_the_failure_changes(monkeypatch: pytest.MonkeyPatch) -> None:
    import researchscout.scheduler as scheduler_mod

    _patch_health(monkeypatch, failing=True, previous_note="task_streaks=fail(something else)")
    with pytest.raises(RuntimeError, match="task_streaks=fail"):
        scheduler_mod._health(Settings())


def test_health_stays_quiet_while_only_the_numbers_move(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An outage's age grows every run; that is the same failure, not a new one."""
    import researchscout.scheduler as scheduler_mod
    from researchscout.health import HealthCheck, summarize

    def checks_at(hours: str) -> list[HealthCheck]:
        return [HealthCheck("pipeline_runs", "fail", f"last successful ingest {hours}h ago")]

    previous = "still failing: " + summarize(checks_at("26.4"))
    current = checks_at("26.9")
    monkeypatch.setattr("researchscout.store.db.session_scope", lambda: nullcontext(None))
    monkeypatch.setattr("researchscout.health.run_health_checks", lambda session, settings: current)
    monkeypatch.setattr(
        "researchscout.store.runs.last_finished",
        lambda session, task: SimpleNamespace(note=previous),
    )
    assert scheduler_mod._health(Settings()) == "still failing: " + summarize(current)


def test_health_matches_a_previous_note_the_ledger_truncated() -> None:
    import researchscout.scheduler as scheduler_mod

    note = "task_streaks=fail(" + "fetched=2000 refreshed=2000 " * 30 + ")"
    stored = ("still failing: " + note.replace("2000", "0"))[:400]
    assert scheduler_mod._same_failure(stored, note)


def test_health_still_sees_a_different_check_failing() -> None:
    import researchscout.scheduler as scheduler_mod

    before = "pipeline_runs=fail(last successful ingest 26.4h ago) storage=ok"
    after = "pipeline_runs=ok storage=fail(raw rows 600000 over 500000)"
    assert not scheduler_mod._same_failure(before, after)


def test_health_returns_the_plain_summary_when_all_ok(monkeypatch: pytest.MonkeyPatch) -> None:
    import researchscout.scheduler as scheduler_mod

    note = _patch_health(monkeypatch, failing=False, previous_note=None)
    assert scheduler_mod._health(Settings()) == note


def test_the_heartbeat_ticks_around_tasks() -> None:
    """The healthcheck file must move even while a slot runs several tasks back to back."""
    beats: list[int] = []
    tasks = [Task("a", 1.0, lambda: None), Task("b", 1.0, lambda: None)]
    sched = Scheduler(tasks, clock=lambda: 0.0, heartbeat=lambda: beats.append(1))
    sched.run_due(0.0)
    # One beat after each task plus one for the tick itself.
    assert len(beats) == 3


def test_record_started_writes_the_scheduler_row(monkeypatch: pytest.MonkeyPatch) -> None:
    """The start-up row is what lets deploy-verify tell a young ledger from a stalled loop."""
    import researchscout.scheduler as scheduler_mod

    entries: list[tuple[str, bool, str]] = []

    def fake_record(name: str, started: object, *, ok: bool, note: str = "") -> None:
        entries.append((name, ok, note))

    monkeypatch.setattr(scheduler_mod, "_record_safely", fake_record)
    scheduler_mod.record_started(8)
    assert entries == [("scheduler", True, "started: 8 task(s)")]


def test_the_start_up_summary_names_every_task_and_its_next_run(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A scheduler that says nothing on start-up hides the case where it schedules no work."""
    tasks = [
        Task("ingest", 60.0, lambda: None, at=(time(5, 0), time(17, 0)), zone=NY),
        Task("digest", 3600.0, lambda: None),
    ]
    with caplog.at_level("INFO", logger="researchscout.scheduler"):
        Scheduler(tasks, clock=lambda: 0.0, wall=lambda: datetime(2026, 8, 4, 15, 2, tzinfo=NY))

    summary = "\n".join(caplog.messages)
    assert "2 task(s)" in summary
    # The wall-clock task reports its times, its zone and the slot it will actually take.
    assert "ingest at 05:00, 17:00 America/New_York, next 2026-08-04 17:00" in summary
    # The interval task says so rather than reporting a time it does not have.
    assert "digest every 3600s, first run now" in summary


def test_a_scheduler_with_nothing_fetching_papers_says_so(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The deployment sat for weeks looking healthy with a corpus that never moved."""
    with caplog.at_level("WARNING", logger="researchscout.scheduler"):
        build_tasks(Settings(scheduler_batch_pipeline=False))
    assert "no fetch tasks scheduled" in "\n".join(caplog.messages)

    caplog.clear()
    with caplog.at_level("WARNING", logger="researchscout.scheduler"):
        build_tasks(Settings(scheduler_batch_pipeline=True))
    assert caplog.messages == []


def test_announce_stays_silent_and_safe(monkeypatch: pytest.MonkeyPatch) -> None:
    from researchscout.config import get_settings
    from researchscout.scheduler import _announce

    called: list[str] = []

    def forbidden(**kwargs: object) -> int:
        called.append("sent")
        return 1

    monkeypatch.setattr("researchscout.deliver.notify_new_issue", forbidden)
    # Off (the default): the seam is never reached.
    _announce(get_settings(), title="Digest", url="/digests/x")
    assert called == []

    # On: it is reached, and a delivery failure never escapes to fail the publish.
    monkeypatch.setenv("RS_PUSH_ENABLED", "true")
    get_settings.cache_clear()

    def blowing_up(**kwargs: object) -> int:
        raise RuntimeError("push service down")

    monkeypatch.setattr("researchscout.deliver.notify_new_issue", blowing_up)
    _announce(get_settings(), title="Digest", url="/digests/x")


def test_announce_threads_the_summary_body(monkeypatch: pytest.MonkeyPatch) -> None:
    from researchscout.config import get_settings
    from researchscout.scheduler import _announce

    monkeypatch.setenv("RS_PUSH_ENABLED", "true")
    get_settings.cache_clear()
    seen: list[str] = []

    def recorder(**kwargs: object) -> int:
        seen.append(str(kwargs["body"]))
        return 1

    monkeypatch.setattr("researchscout.deliver.notify_new_issue", recorder)
    _announce(get_settings(), title="Digest", url="/digests/x", body="5 arrivals; 5 must-reads.")
    _announce(get_settings(), title="Digest", url="/digests/x")
    _announce(get_settings(), title="Digest", url="/digests/x", body="")
    # No summary (or an empty one) falls back to the generic notice.
    assert seen == [
        "5 arrivals; 5 must-reads.",
        "Fresh reading is ready.",
        "Fresh reading is ready.",
    ]


def test_the_report_slot_prunes_the_metric_ledgers(monkeypatch: pytest.MonkeyPatch) -> None:
    import researchscout.scheduler as scheduler_mod

    pruned: list[str] = []

    class _Scope:
        def __enter__(self) -> object:
            return object()

        def __exit__(self, *args: object) -> None:
            return None

    monkeypatch.setattr("researchscout.store.db.session_scope", lambda: _Scope())
    monkeypatch.setattr("researchscout.report.build_daily_report", lambda session, zone: None)
    monkeypatch.setattr("researchscout.store.lineage.prune_lineage", lambda session: 0)
    monkeypatch.setattr("researchscout.store.raw.prune_raw_items", lambda session, keep_days: 0)
    monkeypatch.setattr(
        "researchscout.store.ask_metrics.prune_ask_metrics",
        lambda session: pruned.append("ask"),
    )
    monkeypatch.setattr(
        "researchscout.store.llm_usage.prune_llm_usage",
        lambda session: pruned.append("llm"),
    )
    monkeypatch.setattr(
        "researchscout.store.feed_metrics.prune_feed_metrics",
        lambda session: pruned.append("feed"),
    )
    monkeypatch.setattr(
        "researchscout.store.page_metrics.prune_page_metrics",
        lambda session: pruned.append("pages"),
    )
    monkeypatch.setattr(
        "researchscout.store.events.prune_events",
        lambda session: pruned.append("events") or 0,
    )

    note = scheduler_mod._report(Settings())
    assert note == "window empty"
    assert pruned == ["ask", "llm", "feed", "pages", "events"]


def test_the_warm_task_exists_only_with_a_site_and_an_interval() -> None:
    assert "warm" not in [t.name for t in build_tasks(Settings())]
    assert "warm" not in [t.name for t in build_tasks(Settings(scheduler_warm_interval_sec=300))]
    assert "warm" not in [t.name for t in build_tasks(Settings(site_url="https://site.example"))]
    tasks = build_tasks(Settings(scheduler_warm_interval_sec=300, site_url="https://site.example"))
    warm = tasks[-1]
    assert warm.name == "warm" and warm.interval_sec == 300 and warm.at == ()


def test_warming_asks_for_the_public_page_and_writes_no_ledger_row(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    import httpx

    import researchscout.scheduler as scheduler_mod

    asked: list[tuple[str, str]] = []

    def fake_get(url: str, *, headers: dict[str, str], timeout: float) -> httpx.Response:
        asked.append((url, headers["User-Agent"]))
        return httpx.Response(200)

    def no_ledger(*args: object, **kwargs: object) -> None:
        raise AssertionError("the warm task must not write to the run ledger")

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr(scheduler_mod, "_record_safely", no_ledger)
    monkeypatch.setattr("researchscout.store.db.session_scope", no_ledger)
    settings = Settings(scheduler_warm_interval_sec=300, site_url="https://site.example/")
    warm = build_tasks(settings)[-1]
    with caplog.at_level("INFO", logger="researchscout.scheduler"):
        warm.run()
    assert [url for url, _ in asked] == ["https://site.example/welcome"]
    assert asked[0][1].startswith("researchscout/")
    assert "answered 200" in caplog.text


def test_a_site_that_does_not_answer_is_logged_not_raised(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    import httpx

    import researchscout.scheduler as scheduler_mod

    def down(url: str, **kwargs: object) -> httpx.Response:
        raise httpx.ConnectTimeout("no route")

    monkeypatch.setattr(httpx, "get", down)
    with caplog.at_level("WARNING", logger="researchscout.scheduler"):
        scheduler_mod._warm(Settings(site_url="https://site.example"))
    assert "did not answer: ConnectTimeout" in caplog.text

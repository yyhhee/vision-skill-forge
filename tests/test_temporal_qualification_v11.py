"""Strict window qualification with explicit irregular observation times."""
from pathlib import Path

import pytest

from core.context import ConditionSet, Event, EventSet, ExecutionServices, Frame, FrameSet, TimedValue
from operators.pattern import temporal_qualify
from operators.temporal_v2 import event_to_condition, temporal_qualify_strict


def qualify(rows, *, mode="cumulative", duration=2.0, window=5.0,
            ratio=1.0, timeline=None, scope="source", trigger="once"):
    condition = ConditionSet([
        TimedValue(key, timestamp, value, index, {"track_id": key})
        for index, (key, timestamp, value) in enumerate(rows)
    ])
    params = {"mode": mode, "duration_seconds": duration, "allowed_gap_seconds": 0.0,
              "window_seconds": window, "required_ratio": ratio,
              "trigger_mode": trigger, "identity_scope": scope}
    service = ExecutionServices(None, Path("."), {"sample_timeline": list(enumerate(timeline or []))})
    return temporal_qualify_strict({"condition": condition}, params, service, "strict")


def test_no_last_sample_tail_or_future_duration_is_added():
    rows = [("a", 0.0, True), ("a", 1.0, True)]
    assert qualify(rows, duration=2).items == []
    event = qualify(rows, duration=1).items[0]
    assert event.metadata["true_duration_seconds"] == 1
    assert event.metadata["trigger_time"] == 1
    assert event.metadata["observation_timestamps"] == [0, 1]


def test_irregular_timestamps_are_integrated_not_counted_as_frames():
    rows = [("a", 0.0, True), ("a", 0.3, False), ("a", 2.4, True), ("a", 3.0, True)]
    assert qualify(rows, duration=1).items == []
    event = qualify(rows, duration=0.9).items[0]
    assert event.metadata["true_duration_seconds"] == pytest.approx(0.9)
    assert event.end_time == 3


def test_missing_scheduled_identity_does_not_accrue_unknown_interval():
    rows = [("a", 0.0, True), ("a", 3.0, True)]
    assert qualify(rows, duration=2, timeline=[0, 1, 2, 3]).items == []
    event = qualify(rows, duration=1, timeline=[0, 1, 2, 3]).items[0]
    assert event.metadata["true_duration_seconds"] == 1
    # Without a declared schedule there is no evidence of missing observations.
    assert qualify(rows, duration=3).items[0].metadata["true_duration_seconds"] == 3


def test_ratio_requires_a_complete_window_even_when_threshold_already_met():
    rows = [("a", 0.0, True), ("a", 1.0, True), ("a", 2.0, True)]
    assert qualify(rows, mode="ratio", duration=0, window=3, ratio=0.1).items == []
    event = qualify([*rows, ("a", 3.0, False)], mode="ratio", duration=0, window=3, ratio=1).items[0]
    assert event.end_time == 3
    assert event.metadata["true_duration_seconds"] == 3


def test_ratio_complete_window_does_not_turn_missing_samples_into_truth():
    rows = [("a", 0.0, True), ("a", 3.0, True)]
    assert qualify(rows, mode="ratio", duration=0, window=3, ratio=0.5, timeline=[0, 1, 2, 3]).items == []
    event = qualify(rows, mode="ratio", duration=0, window=3, ratio=1 / 3, timeline=[0, 1, 2, 3]).items[0]
    assert event.metadata["true_duration_seconds"] == 1


def test_sliding_window_clips_interval_crossing_the_left_boundary():
    rows = [("a", 0.0, True), ("a", 2.0, False), ("a", 4.0, True), ("a", 5.0, False)]
    events = qualify(rows, mode="ratio", duration=0, window=3, ratio=0, trigger="continuous").items
    assert [event.end_time for event in events] == [4, 5]
    assert [event.start_time for event in events] == [1, 2]
    assert [event.metadata["true_duration_seconds"] for event in events] == [1, 1]
    assert events[0].metadata["observation_timestamps"] == [0, 2, 4]


def test_cumulative_can_finish_before_window_is_full_without_fabricating_time():
    rows = [("a", 0.0, True), ("a", 1.5, False)]
    event = qualify(rows, duration=1.5, window=10).items[0]
    assert event.end_time == 1.5 and event.metadata["true_duration_seconds"] == 1.5


def test_zero_duration_requires_a_true_sample_and_adds_no_time():
    assert qualify([("a", 0.0, False)], duration=0).items == []
    event = qualify([("a", 0.0, True)], duration=0).items[0]
    assert event.start_time == event.end_time == 0
    assert event.metadata["true_duration_seconds"] == 0


def test_zero_ratio_still_requires_full_window():
    assert qualify([("a", 0.0, False)], mode="ratio", duration=0, window=2, ratio=0).items == []
    event = qualify([("a", 0.0, False), ("a", 2.0, False)], mode="ratio", duration=0, window=2, ratio=0).items[0]
    assert event.metadata["true_duration_seconds"] == 0 and event.end_time == 2


def test_keys_have_independent_observation_windows_and_typed_identity():
    rows = [("a", 0.0, True), ("a", 1.0, True), ("b", 1.0, True), ("a", 2.0, True), ("b", 2.0, True)]
    events = qualify(rows, mode="ratio", duration=0, window=2, ratio=1, scope="track").items
    assert len(events) == 1 and events[0].entity_id == "a"
    assert events[0].metadata["track_id"] == "a"


def test_once_retains_first_qualification_per_key_and_continuous_emits_each_match():
    rows = [("a", float(index), True) for index in range(4)]
    assert [event.end_time for event in qualify(rows, duration=1).items] == [1]
    assert [event.end_time for event in qualify(rows, duration=1, trigger="continuous").items] == [1, 2, 3]


def test_strict_operator_never_mutates_input_or_changes_old_version():
    condition = ConditionSet([TimedValue("a", 0, True, 0), TimedValue("a", 1, True, 1)])
    params = {"mode": "cumulative", "duration_seconds": 2, "allowed_gap_seconds": 0,
              "window_seconds": 5, "required_ratio": 1, "trigger_mode": "once", "identity_scope": "source"}
    assert len(temporal_qualify({"condition": condition}, params, None, "old").items) == 1
    assert temporal_qualify_strict({"condition": condition}, params, None, "new").items == []
    assert [sample.timestamp for sample in condition.items] == [0, 1]
    assert all(sample.metadata == {} for sample in condition.items)


@pytest.mark.parametrize("mode,window", [("cumulative", None), ("ratio", 0)])
def test_windowed_modes_require_a_positive_declared_window(mode, window):
    with pytest.raises(ValueError, match="window_seconds"):
        qualify([("a", 0.0, True)], mode=mode, window=window)


def test_continuous_qualification_records_actual_causal_observations():
    rows = [("a", 0.0, True), ("a", 0.4, True), ("a", 1.7, True)]
    event = qualify(rows, mode="continuous", duration=1.7, window=None, timeline=[0, 0.4, 1.7]).items[0]
    assert event.start_time == event.end_time == 1.7
    assert event.metadata["observation_timestamps"] == [0, 0.4, 1.7]
    assert event.metadata["qualification_start_time"] == 0


def project(events, timestamps=(0, 1, 2), scope="global"):
    # Projection uses frame timestamps/indices only, no image access.
    frames = FrameSet([Frame(None, (100, 100), frame_index=index, timestamp=float(timestamp))
                       for index, timestamp in enumerate(timestamps)])
    return event_to_condition({"events": EventSet(events), "frames": frames}, {"scope": scope}, None, "projection")


def test_event_projection_uses_actual_duration_and_never_qualifies_early():
    event = Event("e", "event", "track_1", 0, 2, {"trigger_time": 1, "track_id": "track_1"})
    assert [(sample.timestamp, sample.value) for sample in project([event]).items] == [(0, False), (1, True), (2, True)]
    assert [sample.frame_index for sample in project([event]).items] == [0, 1, 2]
    assert [sample.value for sample in project([event], timestamps=(0, 0.9, 1.1, 2.1)).items] == [False, False, True, False]


def test_event_projection_obeys_qualified_time_and_event_start_independently():
    event = Event("e", "event", "track_1", 1, 3, {"trigger_time": 0, "qualified_time": 2})
    assert [sample.value for sample in project([event], timestamps=(0, 1, 2, 3, 4)).items] == [False, False, True, True, False]


def test_event_projection_supports_instant_image_event_and_empty_global():
    event = Event("e", "event", "global", 0, 0)
    assert [sample.value for sample in project([event], timestamps=(0,)).items] == [True]
    assert [sample.value for sample in project([], timestamps=(0, 1, 2)).items] == [False, False, False]
    assert project([], scope="entity").items == []


def test_event_projection_by_entity_keeps_different_real_identities():
    events = [Event("a", "event", "track_A", 1, 2, {"track_id": "track_A", "object_id": "track_A"}),
              Event("b", "event", "track_B", 0, 1, {"track_id": "track_B", "object_id": "track_B"})]
    output = project(events, scope="entity")
    grouped = {key: [sample for sample in output.items if sample.key == key] for key in ("track_A", "track_B")}
    assert [sample.value for sample in grouped["track_A"]] == [False, True, True]
    assert [sample.value for sample in grouped["track_B"]] == [True, True, False]
    for key, samples in grouped.items():
        assert all(sample.metadata["track_id"] == sample.metadata["object_id"] == key for sample in samples)
    assert grouped["track_A"][0].metadata["source_event_ids"] == []
    assert grouped["track_A"][1].metadata["source_event_ids"] == ["a"]


def test_event_projection_without_typed_identity_does_not_guess_track_from_name():
    output = project([Event("e", "event", "track_looking_name", 0, 2)], scope="entity")
    assert all(sample.key == "track_looking_name" for sample in output.items)
    assert all("track_id" not in sample.metadata for sample in output.items)


def test_event_projection_rejects_invalid_future_qualification_or_missing_identity():
    with pytest.raises(ValueError, match="qualification"):
        project([Event("e", "event", "x", 0, 1, {"trigger_time": 2})])
    with pytest.raises(ValueError, match="entity_id"):
        project([Event("e", "event", "", 0, 2)], scope="entity")

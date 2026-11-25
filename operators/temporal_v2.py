"""Versioned causal qualification over observed sampling intervals.

Windowed modes use a left sample's value only up to the next observation (or
the next scheduled frame when that identity is missing). No last-sample tail
is invented. A ratio needs a complete window since the identity first appeared.
`once` deliberately retains @1.0's first qualification per identity for these
windowed modes; it is not a per-cycle/cooldown policy.
"""
from __future__ import annotations

from bisect import bisect_right
from copy import deepcopy
from math import isfinite

from core.context import ConditionSet, Event, EventSet, TimedValue

from .condition_identity import bind_condition_identity, merge_condition_metadata
from .temporal import temporal_persist


_EPSILON = 1e-9


def _nonnegative(value, name):
    number = float(value)
    if not isfinite(number) or number < 0:
        raise ValueError(f"{name} must be a finite nonnegative number")
    return number


def _schedule(services):
    timeline = services.state.get("sample_timeline", []) if services else []
    values = {float(timestamp) for _, timestamp in timeline}
    if not all(isfinite(value) for value in values):
        raise ValueError("sample_timeline must contain finite timestamps")
    return sorted(values)


def _distinct_samples(items):
    grouped = {}
    for item in items:
        if not isfinite(float(item.timestamp)):
            raise ValueError("condition must contain finite timestamps")
        grouped.setdefault(float(item.timestamp), []).append(item)
    return [TimedValue(
        samples[0].key, timestamp, any(bool(item.value) for item in samples),
        min((item.frame_index for item in samples if item.frame_index is not None), default=None),
        merge_condition_metadata(samples),
    ) for timestamp, samples in sorted(grouped.items())]


def _integral(samples, schedule):
    """Return the cumulative confirmed true duration at any past timestamp."""
    segments = []
    for left, right in zip(samples, samples[1:]):
        if not bool(left.value):
            continue
        end = right.timestamp
        next_index = bisect_right(schedule, left.timestamp + _EPSILON)
        if next_index < len(schedule):
            end = min(end, schedule[next_index])
        if end > left.timestamp:
            segments.append((left.timestamp, end))
    starts, totals = [], [0.0]
    for start, end in segments:
        starts.append(start)
        totals.append(totals[-1] + end - start)

    def at(timestamp):
        index = bisect_right(starts, timestamp) - 1
        if index < 0:
            return 0.0
        start, end = segments[index]
        return totals[index] + max(0.0, min(timestamp, end) - start)

    return at


def temporal_qualify_strict(inputs, params, services, node_id):
    """Implement temporal.qualify@1.1 with the same public ports as @1.0."""
    mode = params["mode"]
    if mode not in {"immediate", "continuous", "cumulative", "ratio"}:
        raise ValueError(f"unsupported qualification mode: {mode}")
    duration = _nonnegative(params["duration_seconds"], "duration_seconds")
    gap = _nonnegative(params["allowed_gap_seconds"], "allowed_gap_seconds")
    ratio = _nonnegative(params["required_ratio"], "required_ratio")
    if ratio > 1:
        raise ValueError("required_ratio must be between zero and one")
    trigger = params["trigger_mode"]
    if trigger not in {"once", "continuous"}:
        raise ValueError(f"unsupported trigger_mode: {trigger}")
    condition = bind_condition_identity(inputs["condition"], params.get("identity_scope", "source"))
    schedule = _schedule(services)
    if mode in {"immediate", "continuous"}:
        output = temporal_persist(
            {**inputs, "condition": condition},
            {"seconds": 0.0 if mode == "immediate" else duration,
             "gap_tolerance_seconds": gap, "trigger_mode": trigger},
            services, node_id,
        )
        # Include only this event's actual observations, preserving typed IDs.
        by_key = {}
        for sample in condition.items:
            by_key.setdefault(sample.key, []).append(sample)
        for event in output.items:
            start = event.metadata.get("qualification_start_time", event.start_time)
            observations = sorted({float(sample.timestamp) for sample in by_key.get(event.entity_id, [])
                                   if start <= sample.timestamp <= event.end_time})
            event.metadata.update(qualification_mode=mode, observation_timestamps=observations,
                                  qualification_version="1.1")
        return output

    window_value = params.get("window_seconds")
    if window_value is None:
        raise ValueError("window_seconds is required for cumulative and ratio")
    window = _nonnegative(window_value, "window_seconds")
    if window <= 0:
        raise ValueError("window_seconds must be greater than zero")
    if gap:
        raise ValueError("windowed qualification does not support allowed_gap_seconds")
    grouped = {}
    for item in condition.items:
        grouped.setdefault(item.key, []).append(item)
    events = []
    for key, raw_samples in sorted(grouped.items(), key=lambda pair: str(pair[0])):
        samples = _distinct_samples(raw_samples)
        if not samples:
            continue
        integral = _integral(samples, schedule)
        times = [sample.timestamp for sample in samples]
        first = times[0]
        for sample in samples:
            end, start = sample.timestamp, max(first, sample.timestamp - window)
            true_duration = max(0.0, integral(end) - integral(start))
            qualified = (
                true_duration + _EPSILON >= duration and (duration > 0 or bool(sample.value))
                if mode == "cumulative"
                else end - first + _EPSILON >= window and true_duration + _EPSILON >= ratio * window
            )
            if not qualified:
                continue
            evidence_start = max(0, bisect_right(times, start) - 1)
            evidence_end = bisect_right(times, end)
            events.append(Event(
                f"{node_id}_{key}_{len(events) + 1}", "event", key, start, end,
                {**sample.metadata, "qualification_mode": mode, "qualification_version": "1.1",
                 "qualification_start_time": start, "trigger_time": end,
                 "true_duration_seconds": true_duration, "window_seconds": window,
                 "required_duration_seconds": duration, "required_ratio": ratio,
                 "observation_timestamps": times[evidence_start:evidence_end]},
            ))
            if trigger == "once":
                break
    return EventSet(events)


def event_to_condition(inputs, params, services, node_id):
    """Project an event's qualified closed interval onto actual input frames.

    Global scope emits one true/false sample per frame. Entity scope emits
    those samples only for identities actually present in the EventSet;
    typed identity metadata comes from the events, never from an ID guess.
    """
    scope = params["scope"]
    if scope not in {"global", "entity"}:
        raise ValueError("scope must be global or entity")
    spans = []
    grouped = {}
    for event in inputs["events"].items:
        start, end = float(event.start_time), float(event.end_time)
        if not isfinite(start) or not isfinite(end) or end < start:
            raise ValueError("event requires finite ordered start_time/end_time")
        metadata = dict(event.metadata)
        for field in ("trigger_time", "qualified_time"):
            if metadata.get(field) is not None:
                value = float(metadata[field])
                if not isfinite(value):
                    raise ValueError(f"{field} must be a finite timestamp")
                start = max(start, value)
        if start > end + _EPSILON:
            raise ValueError("event qualification time cannot exceed end_time")
        span = (event, start, end)
        spans.append(span)
        if scope == "entity":
            if event.entity_id is None or event.entity_id == "":
                raise ValueError("entity projection requires an actual event.entity_id")
            grouped.setdefault(event.entity_id, []).append(span)
    frames = sorted(inputs["frames"].items, key=lambda frame: (frame.timestamp, frame.frame_index or 0))
    output = []
    for frame in frames:
        timestamp = float(frame.timestamp)
        if not isfinite(timestamp):
            raise ValueError("frames must contain finite timestamps")
        candidates = {"global": spans} if scope == "global" else grouped
        for key, items in candidates.items():
            active = [event for event, start, end in items if start - _EPSILON <= timestamp <= end + _EPSILON]
            evidence = active or ([event for event, _, _ in items] if scope == "entity" else [])
            metadata = merge_condition_metadata(evidence)
            metadata.update(source_event_ids=[event.id for event in active])
            output.append(TimedValue(key, timestamp, bool(active), frame.frame_index, metadata))
    return ConditionSet(output)


def event_union(inputs, params, services, node_id):
    sets = inputs["events"]
    if not isinstance(sets, list) or not sets:
        raise ValueError("event union needs explicit sources")
    output = []
    for source in sets:
        for event in source.items:
            copied = deepcopy(event)
            copied.id = f"{node_id}_{len(output) + 1}"
            copied.label = params["label"]
            copied.metadata["source_event_ids"] = [event.id]
            output.append(copied)
    return EventSet(output)


__all__ = ["temporal_qualify_strict", "event_to_condition", "event_union"]

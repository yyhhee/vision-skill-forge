"""Controlled compiled execution proves count media never borrows alarm subjects.

Only input decoding and final encoding are substituted. Detection batching,
business logic, qualification, evidence extraction and PIL annotation are real.
These are execution/annotation regressions, not Rex accuracy measurements.
"""
from __future__ import annotations

from copy import deepcopy
from unittest.mock import patch

import pytest
from PIL import Image

from core.context import (
    Event,
    EventSet,
    ExecutionServices,
    Frame,
    FrameSet,
    ObjectSet,
    VectorSet,
    VisualObject,
)
from core.executor import ExecutionEngine
from core.registry import build_default_registry
from operators import build_default_implementations
from operators.output import _annotate
from tests.test_authoring_traffic_region_matrix import compile_document, traffic_draft

VEHICLE = (.10, .30, .20, .50)
BAG = (.60, .30, .70, .50)


def _count(key, source, threshold=1):
    return {
        "key": key, "name": key, "capability_id": "measure.count",
        "parameters": {"source": f"condition:{source}", "scope": "resource:zones",
                       "group_by": "region", "operator": ">=", "threshold": threshold},
    }


def _bag_input():
    return {
        "key": "bag_input", "name": "bag input", "role": "support",
        "capability_id": "target.detect", "parameters": {"targets": ["bag"]},
    }


def _count_output(key, condition):
    return {"key": key, "name": key, "source_ref": f"condition:{condition}", "result_kind": "count"}


def _execute(document, observations, tmp_path):
    before = deepcopy(document)
    report = compile_document(document)
    assert report.status == "compiled", report.issues
    assert document == before
    artifact = report.artifact
    assert artifact is not None
    frames = FrameSet([
        Frame(Image.new("RGB", (1000, 1000)), (1000, 1000), i, float(i))
        for i in range(len(observations))
    ], source_kind="video", source_fps=1)
    calls = []

    class Detector:
        def detect(self, image, phrases, **kwargs):
            rows = observations[len(calls)]
            calls.append(tuple(phrases))
            return [{"phrase": phrase, "bbox": box}
                    for phrase in phrases for box in rows.get(phrase, [])]

    draws = {}

    def render(inputs, params, services, node_id):
        directions = inputs.get("directions")
        if isinstance(directions, list):
            directions = VectorSet([item for source in directions for item in source.items])
        draws[node_id] = {
            "inputs": inputs,
            "images": [_annotate(frame, inputs.get("objects"), inputs.get("regions"),
                                 directions, inputs.get("measurements"),
                                 inputs.get("events"), params, inputs.get("evidence"))
                       for frame in inputs["frames"].items],
        }

    implementations = build_default_implementations()
    implementations["media.video_bound@1.0"] = lambda *_: frames
    implementations["video.sample@1.1"] = lambda inputs, *_: inputs["video"]
    implementations["output.draw@1.0"] = render
    implementations["output.draw@1.1"] = render
    services = ExecutionServices(Detector(), tmp_path, {
        "sample_timeline": [(frame.frame_index, frame.timestamp) for frame in frames.items],
    })
    result = ExecutionEngine(build_default_registry(), implementations, services).execute(artifact.spec, None)
    assert len(calls) == len(observations)
    assert document == before
    bindings = {item["key"]: item for item in artifact.output_bindings}
    return artifact, result, bindings, draws, calls


def _media(binding, draws):
    return draws[binding["render_node_id"]]


def _assert_ambiguous_event_has_no_count_boxes(binding, draws, point=(100, 300)):
    assert binding.get("annotation_note")
    media = _media(binding, draws)
    assert media["inputs"].get("evidence") is None
    assert media["inputs"].get("objects") is None
    # The business event/region remains visible, but no ancestral object is
    # colored as an alarm subject at its exact box edge.
    assert media["images"][-1].getpixel(point) == (0, 0, 0)


def test_or_true_vehicle_false_bag_keeps_event_but_excludes_false_alarm_subjects(tmp_path):
    data = traffic_draft(1)
    branch = data["branches"][0]
    branch["logic"] = "OR"
    branch["conditions"][1]["parameters"]["threshold"] = 1
    branch["conditions"] += [_bag_input(), _count("bag_count", "bag_input", 2)]
    data["results"].append(_count_output("bag_data", "bag_count"))
    _, result, bindings, draws, calls = _execute(
        data, [{"vehicle": [VEHICLE], "bag": [BAG]}] * 2, tmp_path,
    )
    assert all(set(call) == {"vehicle", "bag"} for call in calls)
    assert len(result.values[bindings["events_0"]["node_id"]].items) == 1
    assert [sample.value for sample in result.values[bindings["bag_data"]["node_id"]].items] == [1, 1]
    _assert_ambiguous_event_has_no_count_boxes(bindings["events_0"], draws)
    _assert_ambiguous_event_has_no_count_boxes(bindings["events_0"], draws, (600, 300))
    # Independent count views still expose real members, including the bag
    # count that failed its own threshold, without calling it an alarm.
    for key, point in [("data_0", (100, 300)), ("bag_data", (600, 300))]:
        assert not bindings[key].get("annotation_note")
        assert _media(bindings[key], draws)["images"][-1].getpixel(point) == (255, 0, 0)


def test_one_false_count_or_true_direction_is_not_mistaken_for_count_causality(tmp_path):
    data = traffic_draft(1, direction=True)
    branch = data["branches"][0]
    branch["logic"] = "OR"
    branch["time"] = {"mode": "continuous", "duration_seconds": 1,
                      "identity_scope": "region", "identity_source_ref": "resource:zones"}
    branch["conditions"].append(_count("false_count", "detect", 2))
    data["results"].append(_count_output("count_data", "false_count"))
    # Same track moves opposite the downward reference; the count stays1<2.
    observations = [{"vehicle": [(.4, y, .5, y + .2)]} for y in [.50, .45, .40]]
    artifact, result, bindings, draws, _ = _execute(data, observations, tmp_path)
    assert sum(node.op == "measure.region_count@1.2" for node in artifact.spec.nodes) == 1
    assert len(result.values[bindings["events_0"]["node_id"]].items) == 1
    assert [sample.value for sample in result.values[bindings["count_data"]["node_id"]].items] == [1, 1, 1]
    _assert_ambiguous_event_has_no_count_boxes(bindings["events_0"], draws, (400, 400))
    assert _media(bindings["count_data"], draws)["images"][-1].getpixel((400, 400)) == (255, 0, 0)


@pytest.mark.parametrize("nested", [False, True])
def test_negated_count_keeps_business_truth_and_count_view_without_alarm_object_guess(nested, tmp_path):
    data = traffic_draft(1)
    condition = data["branches"][0]["conditions"][1]
    condition["parameters"]["threshold"] = 2
    if nested:
        data["branches"][0]["conditions"][1] = {
            "key": "not_group", "name": "not count", "operator": "NOT", "children": [condition],
        }
    else:
        condition["negated"] = True
        # A negated condition itself is boolean, so keep the explicitly
        # requested count readout as a separate, unnegated support source.
        readout = deepcopy(condition)
        readout.update(key="count_readout", negated=False, role="support")
        data["branches"][0]["conditions"].append(readout)
        data["results"][1]["source_ref"] = "condition:count_readout"
    _, result, bindings, draws, _ = _execute(data, [{"vehicle": [VEHICLE]}] * 2, tmp_path)
    assert len(result.values[bindings["events_0"]["node_id"]].items) == 1
    _assert_ambiguous_event_has_no_count_boxes(bindings["events_0"], draws)
    assert _media(bindings["data_0"], draws)["images"][-1].getpixel((100, 300)) == (255, 0, 0)


def test_joined_events_do_not_borrow_all_ancestral_count_members(tmp_path):
    data = traffic_draft(1)
    data["branches"][0]["conditions"][1]["parameters"]["threshold"] = 1
    data["branches"].append({
        "key": "bag_branch", "name": "bag branch", "media_type": "video",
        "conditions": [_bag_input(), _count("bag_count", "bag_input")],
        "time": deepcopy(data["branches"][0]["time"]),
    })
    data["final_decision"] = {
        "name": "joined event", "decision_type": "event_decision", "combination": "AND",
        "source_refs": ["branch:branch_0", "branch:bag_branch"],
    }
    data["results"] += [_count_output("bag_data", "bag_count"), {
        "key": "joined", "name": "joined", "source_ref": "final:primary", "result_kind": "events",
    }]
    artifact, result, bindings, draws, _ = _execute(
        data, [{"vehicle": [VEHICLE], "bag": [BAG]}] * 2, tmp_path,
    )
    assert any(node.op == "temporal.join@1.0" for node in artifact.spec.nodes)
    assert len(result.values[bindings["joined"]["node_id"]].items) == 1
    _assert_ambiguous_event_has_no_count_boxes(bindings["joined"], draws)
    _assert_ambiguous_event_has_no_count_boxes(bindings["joined"], draws, (600, 300))
    assert not bindings["events_0"].get("annotation_note")
    assert _media(bindings["events_0"], draws)["images"][-1].getpixel((100, 300)) == (255, 165, 0)


def test_direct_zero_count_confirms_region_without_fabricating_target_boxes(tmp_path):
    data = traffic_draft(1)
    data["branches"][0]["conditions"][1]["parameters"].update(operator="==", threshold=0)
    _, result, bindings, draws, _ = _execute(data, [{}, {}], tmp_path)
    event_binding = bindings["events_0"]
    assert len(result.values[event_binding["node_id"]].items) == 1
    assert not event_binding.get("annotation_note")
    evidence = _media(event_binding, draws)["inputs"]["evidence"]
    assert [item.value for item in evidence.items if item.evidence_type == "count"] == [0, 0]
    assert not any(item.evidence_type == "object" for item in evidence.items)
    image = _media(event_binding, draws)["images"][-1]
    assert image.getpixel((100, 300)) == (0, 0, 0)
    assert image.getpixel((0, 500)) == (255, 165, 0)


def test_direct_per_region_count_still_draws_qualified_members_and_retains_other_count_view(tmp_path):
    data = traffic_draft(2)
    left = [(x, .3, x + .035, .5) for x in [.05, .15, .25, .35]]
    right = [(x, .3, x + .035, .5) for x in [.60, .72, .84]]
    _, result, bindings, draws, _ = _execute(data, [{"vehicle": left + right}] * 2, tmp_path)
    event_binding = bindings["events_0"]
    events = result.values[event_binding["node_id"]].items
    assert len(events) == 1 and events[0].entity_id == "zone_0"
    assert not event_binding.get("annotation_note")
    event_media = _media(event_binding, draws)
    members = [item for item in event_media["inputs"]["evidence"].items if item.evidence_type == "object"]
    assert len(members) == 8 and {item.region_id for item in members} == {"zone_0"}
    assert event_media["images"][0].getpixel((50, 300)) == (255, 0, 0)
    assert event_media["images"][1].getpixel((50, 300)) == (255, 165, 0)
    assert event_media["images"][1].getpixel((600, 300)) == (0, 0, 0)
    count_media = _media(bindings["data_0"], draws)
    assert count_media["images"][1].getpixel((600, 300)) == (255, 0, 0)


@pytest.mark.parametrize("mode", ["cumulative", "ratio"])
def test_windowed_event_annotation_starts_at_actual_trigger_and_keeps_legacy_renderer(mode, tmp_path):
    data = traffic_draft(1)
    data["branches"][0]["conditions"][1]["parameters"]["threshold"] = 1
    data["branches"][0]["time"] = {
        "mode": mode, "duration_seconds": None if mode == "ratio" else 2, "observation_window_seconds": 2,
        "required_ratio": 1, "identity_scope": "region", "identity_source_ref": "resource:zones",
    }
    artifact, result, bindings, draws, _ = _execute(
        data, [{"vehicle": [VEHICLE]}] * 3, tmp_path,
    )
    binding = bindings["events_0"]
    events = result.values[binding["node_id"]].items
    assert len(events) == 1
    event = events[0]
    # Business intervals represent the qualification window. The new renderer
    # must respect its later trigger without rewriting that immutable event.
    assert (event.start_time, event.metadata["trigger_time"], event.end_time) == (0, 2, 2)
    event_before = deepcopy(event)
    assert not binding.get("annotation_note")
    inputs = _media(binding, draws)["inputs"]
    node = next(node for node in artifact.spec.nodes if node.id == binding["render_node_id"])
    images = {}

    def encode(path, frames, fps, size):
        images[path.stem] = [frame.copy() for frame in frames]

    registered = build_default_implementations()
    services = ExecutionServices(None, tmp_path, {})
    with patch("operators.output._write_browser_playable_video", side_effect=encode):
        registered["output.draw@1.1"](inputs, node.params, services, "new")
    assert event == event_before
    assert images["new"][0].getpixel((100, 300)) == (255, 0, 0)
    assert images["new"][1].getpixel((100, 300)) == (255, 0, 0)
    assert images["new"][2].getpixel((100, 300)) == (255, 165, 0)


def test_registered_causal_renderer_does_not_change_legacy_object_event_projection(tmp_path):
    # Version1.0 has objects/events ports, but no new EvidenceSet port. Use that
    # real legacy contract to verify compatibility instead of feeding1.1 inputs.
    frames = FrameSet([
        Frame(Image.new("RGB", (1000, 1000)), (1000, 1000), i, float(i)) for i in range(3)
    ], source_kind="video", source_fps=1)
    objects = ObjectSet([
        VisualObject("target", "vehicle", "vehicle", VEHICLE, i, float(i), "detector")
        for i in range(3)
    ])
    events = EventSet([Event("window", "alarm", "target", 0, 2, {"trigger_time": 2})])
    inputs = {"frames": frames, "objects": objects, "events": events}
    before = deepcopy(events)
    images = {}

    def encode(path, frames, fps, size):
        images[path.stem] = [frame.copy() for frame in frames]

    registered = build_default_implementations()
    services = ExecutionServices(None, tmp_path, {})
    params = build_default_registry().require("output.draw@1.0").defaults
    with patch("operators.output._write_browser_playable_video", side_effect=encode):
        registered["output.draw@1.1"](inputs, params, services, "new")
        registered["output.draw@1.0"](inputs, params, services, "legacy")
    assert events == before
    assert images["new"][0].getpixel((100, 300)) == (255, 0, 0)
    assert images["new"][2].getpixel((100, 300)) == (255, 165, 0)
    assert images["legacy"][0].getpixel((100, 300)) == (255, 165, 0)

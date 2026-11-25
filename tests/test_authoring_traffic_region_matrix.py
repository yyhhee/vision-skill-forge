"""Compiled-plan region semantics with controlled detections; no model service."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path

from PIL import Image
import pytest

from backend.authoring.compilation import compile_draft
from backend.authoring.schema import AuthoringDraft
from core.business_capabilities import build_business_capability_registry
from core.context import ExecutionServices, Frame, FrameSet
from core.executor import ExecutionEngine
from core.registry import build_default_registry
from operators import build_default_implementations


def region_item(key, left, right):
    return {"resource_id": key, "resource_type": "region", "display_name": key,
            "semantic_role": "user_defined", "geometry": {"coordinate_space": "normalized",
            "source_width": 1000, "source_height": 1000,
            "points": [[left, 0], [right, 0], [right, 1], [left, 1]]}}


def traffic_draft(count, *, direction=False, independent=False):
    """Both one named set with N shapes and N deliberately separate sources."""
    resources, collections, branches, results = [], [], [], []
    for index in range(count if independent else 1):
        key = f"zones_{index}" if independent else "zones"
        indices = [index] if independent else range(count)
        resources.append({"key": key, "name": key, "resource_type": "region",
                          "semantic_role": "user_defined", "media_types": ["video"], "minimum_items": 1})
        items = [region_item(f"zone_{i}", i / count, (i + 1) / count) for i in indices]
        collections.append({"requirement_id": key, "completed": True, "items": items})
        if direction:
            arrows = f"arrows_{index}" if independent else "arrows"
            resources.append({"key": arrows, "name": arrows, "resource_type": "direction",
                              "semantic_role": "user_defined", "media_types": ["video"],
                              "minimum_items": 1, "paired_region_key": key})
            collections.append({"requirement_id": arrows, "completed": True, "items": [
                {"resource_id": f"arrow_{i}", "resource_type": "direction", "display_name": f"arrow_{i}",
                 "semantic_role": "user_defined", "paired_resource_id": f"zone_{i}",
                 "geometry": {"coordinate_space": "normalized", "source_width": 1000, "source_height": 1000,
                              "points": [[(i + .5) / count, .2 if i % 2 == 0 else .8],
                                         [(i + .5) / count, .8 if i % 2 == 0 else .2]]}}
                for i in indices]})
        conditions = []
        if index == 0:
            conditions.append({"key": "detect", "name": "detect", "role": "support",
                               "capability_id": "target.detect", "parameters": {"targets": ["vehicle"]}})
            if direction:
                conditions.append({"key": "tracks", "name": "tracks", "role": "support",
                                   "capability_id": "motion.track", "parameters": {"source": "condition:detect"}})
        condition_key = f"judgment_{index}"
        conditions.append({"key": condition_key, "name": condition_key,
            "capability_id": "motion.direction" if direction else "measure.count",
            "parameters": ({"source": "condition:tracks", "scope": f"resource:{key}",
                            "reference": f"resource:{arrows}", "relation": "opposite", "angle": 120}
                           if direction else {"source": "condition:detect", "scope": f"resource:{key}",
                                              "group_by": "region", "operator": ">=", "threshold": 4})})
        branches.append({"key": f"branch_{index}", "name": f"branch_{index}", "media_type": "video",
                         "conditions": conditions, "time": {"mode": "continuous", "duration_seconds": 1,
                         "identity_scope": "track" if direction else "region",
                         "identity_source_ref": "condition:tracks" if direction else f"resource:{key}"}})
        results.extend([
            {"key": f"events_{index}", "name": f"events_{index}", "source_ref": f"branch:branch_{index}", "result_kind": "events"},
            {"key": f"data_{index}", "name": f"data_{index}", "source_ref": f"condition:{condition_key}", "result_kind": "boolean" if direction else "count"},
        ])
    return {"display_name": "Controlled regional task", "media_requirement": "video",
        "resources": resources, "branches": branches, "results": results,
        "scene_profiles": [{"scene_profile_id": "scene", "display_name": "source.avi", "media_fingerprint": "a" * 64,
            "collections": collections, "source_video": {"video_id": "video_" + "1" * 32, "sha256": "b" * 64,
             "width": 1000, "height": 1000, "fps": 1, "frame_count": 4, "duration": 4, "bytes": 100,
             "preview_frame_index": 0}}]}


def compile_document(data):
    registry = build_default_registry()
    return compile_draft(AuthoringDraft.model_validate(data), registry, build_business_capability_registry(registry))


def execute(data, observations, tmp_path):
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert data == before
    registry = build_default_registry()
    artifact = report.artifact
    assert artifact is not None
    assert sum(n.op == "rex.ground@1.1" for n in artifact.spec.nodes) == 1
    frames = FrameSet([Frame(Image.new("RGB", (1000, 1000)), (1000, 1000), i, float(i))
                       for i in range(len(observations))], source_kind="video", source_fps=1)
    class Detector:
        calls = 0
        def detect(self, image, phrases, **kwargs):
            rows = observations[self.calls]
            self.calls += 1
            return [{"phrase": phrases[0], "bbox": box} for box in rows]
    detector = Detector()
    implementations = build_default_implementations()
    # Exercise the real compiled operators after input decoding; no file model or renderer needed.
    implementations["media.video_bound@1.0"] = lambda *_: frames
    implementations["video.sample@1.1"] = lambda inputs, *_: inputs["video"]
    implementations["output.draw@1.0"] = lambda *_: None
    implementations["output.draw@1.1"] = lambda *_: None
    services = ExecutionServices(detector, tmp_path, {"sample_timeline": [(f.frame_index, f.timestamp) for f in frames.items]})
    result = ExecutionEngine(registry, implementations, services).execute(artifact.spec, None)
    assert detector.calls == len(observations)  # Once per frame, all branches shared.
    return {binding["key"]: result.values[binding["node_id"]] for binding in artifact.output_bindings}


@pytest.mark.parametrize("count", [1, 2, 3])
@pytest.mark.parametrize("independent", [False, True])
def test_region_count_and_duration_are_independent_for_one_two_and_many_sources(tmp_path, count, independent):
    data = traffic_draft(count, independent=independent)
    expected = {f"zone_{i}": (4 if i == 0 else 3 if i == 1 else 0) for i in range(count)}
    boxes = []
    for i in range(count):
        for j in range(expected[f"zone_{i}"]):
            x = (i + .15 + j * .18) / count
            boxes.append([x, .4, x + .03 / count, .6])
    output = execute(data, [boxes] * 4, tmp_path)
    values = [value for key, result in output.items() if key.startswith("data_") for value in result.items]
    assert {(v.key, v.frame_index): v.value for v in values} == {
        (key, frame): value for key, value in expected.items() for frame in range(4)}
    events = [event for key, result in output.items() if key.startswith("events_") for event in result.items]
    assert {event.entity_id for event in events} == {"zone_0"}
    assert all(event.start_time == 1 and event.end_time == 3 for event in events)


@pytest.mark.parametrize("count", [2, 3])
def test_congestion_timing_cannot_splice_different_regions_across_frames(tmp_path, count):
    observations = []
    for frame in range(4):
        lane = frame % count
        observations.append([[(lane + .1 + j * .18) / count, .4,
                              (lane + .13 + j * .18) / count, .6] for j in range(4)])
    output = execute(traffic_draft(count), observations, tmp_path)
    assert output["events_0"].items == []


@pytest.mark.parametrize("count", [2, 3])
def test_counting_overlapping_regions_counts_each_independently_instead_of_first_owner(tmp_path, count):
    data = traffic_draft(count)
    for item in data["scene_profiles"][0]["collections"][0]["items"]:
        item["geometry"]["points"] = [[0, 0], [1, 0], [1, 1], [0, 1]]
    output = execute(data, [[[.2, .2, .3, .3]]] * 4, tmp_path)
    assert {(v.key, v.frame_index): v.value for v in output["data_0"].items} == {
        (f"zone_{lane}", frame): 1 for lane in range(count) for frame in range(4)}


@pytest.mark.parametrize("count", [1, 2, 3])
@pytest.mark.parametrize("independent", [False, True])
def test_direction_uses_each_regions_arrow_without_cross_lane_splicing(tmp_path, count, independent):
    data = traffic_draft(count, direction=True, independent=independent)
    observations = []
    for frame in range(4):
        boxes = []
        for lane in range(count):
            for wrong in (False, True):
                x = (lane + (.3 if wrong else .7)) / count
                down = (lane % 2 == 0) != wrong
                y = .3 + .08 * frame if down else .7 - .08 * frame
                boxes.append([x - .03 / count, y - .12, x + .03 / count, y + .12])
        observations.append(boxes)
    output = execute(data, observations, tmp_path)
    values = [v for key, result in output.items() if key.startswith("data_") for v in result.items]
    for lane in range(count):
        scoped = [v for v in values if v.metadata["region_id"] == f"zone_{lane}"]
        assert {v.value for v in scoped} == {True, False}
        assert len({v.key for v in scoped if v.value}) == 1
        assert len({v.key for v in scoped if not v.value}) == 1
    events = [e for key, result in output.items() if key.startswith("events_") for e in result.items]
    assert len(events) == count
    assert len({e.entity_id for e in events}) == count


@pytest.mark.parametrize("mutation", [
    lambda d: d["scene_profiles"][0]["collections"][1]["items"][0].update(paired_resource_id=None),
    lambda d: d["scene_profiles"][0]["collections"][1]["items"][0].update(paired_resource_id="foreign"),
    lambda d: d["scene_profiles"][0]["collections"][1]["items"][1].update(paired_resource_id="zone_0"),
    lambda d: d["scene_profiles"][0]["collections"][1]["items"].pop(),
    lambda d: d["resources"][1].update(paired_region_key=None),
    lambda d: d["resources"][1].update(paired_region_key="arrows"),
])
def test_incomplete_duplicate_foreign_or_wrong_type_direction_pairs_are_blocked(mutation):
    data = traffic_draft(2, direction=True)
    mutation(data)
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert data == before


def test_wrong_reference_region_group_is_not_silently_accepted():
    data = traffic_draft(2, direction=True, independent=True)
    data["branches"][0]["conditions"][-1]["parameters"]["reference"] = "resource:arrows_1"
    report = compile_document(data)
    assert report.status == "blocked" and any("当前判断的区域集合配对" in issue.message for issue in report.issues)


def test_direction_regions_with_area_overlap_are_locatably_blocked_but_count_overlap_is_supported():
    data = traffic_draft(2, direction=True)
    data["scene_profiles"][0]["collections"][0]["items"][1]["geometry"]["points"] = [[.4, 0], [1, 0], [1, 1], [.4, 1]]
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(issue.target == "judgment_0" and issue.path == "parameters.scope"
               and "zone_0" in issue.message and "zone_1" in issue.message and "面积重叠" in issue.message
               for issue in report.issues)
    assert data == before


@pytest.mark.parametrize("count,expected", [(1, "compiled"), (2, "blocked"), (3, "blocked")])
def test_explicit_full_frame_reference_is_unique_even_when_pair_metadata_is_preserved(count, expected):
    data = traffic_draft(count, direction=True)
    data["branches"][0]["conditions"][-1]["parameters"]["scope"] = "full_frame"
    report = compile_document(data)
    assert report.status == expected, report.issues


def test_saved_traffic_examples_use_scoped_region_and_track_time_without_aggregate_thresholds():
    root = Path(__file__).resolve().parents[1] / "examples/authoring/documents"
    congestion = json.loads((root / "P04_highway_congestion.json").read_text(encoding="utf-8"))["document"]
    rule = congestion["branches"][0]
    assert rule["conditions"][-1]["parameters"]["group_by"] == "region"
    assert rule["conditions"][-1]["parameters"]["threshold"] == 4
    assert rule["time"]["identity_scope"] == "region"
    wrong_way = json.loads((root / "P05_highway_wrong_way.json").read_text(encoding="utf-8"))["document"]
    rule = wrong_way["branches"][0]
    assert rule["time"]["identity_scope"] == "track"
    assert rule["conditions"][-1]["parameters"]["scope"] == "resource:" + wrong_way["resources"][1]["paired_region_key"]

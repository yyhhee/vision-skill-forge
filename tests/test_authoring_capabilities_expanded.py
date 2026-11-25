"""Controlled operator fixtures, not real model/preset effect acceptance."""
from __future__ import annotations

from copy import deepcopy
from pathlib import Path

import pytest
from PIL import Image

from backend.authoring.capability_lowering import lower_capability, lower_timing
from backend.authoring.compilation import ImageLowerer, LoweringBlocked
from backend.authoring.schema import AuthoringDraft, AuthoringTime, AuthoringValidity
from core.business_capabilities import build_business_capability_registry
from core.context import ExecutionServices, Frame, FrameSet, Track, TrackSet, VisualObject
from core.executor import ExecutionEngine
from core.registry import build_default_registry
from core.schema import SkillInput, VisualSkillSpec
from operators import build_default_implementations
from operators.tracking_v2 import measure_heading_ratio


class ExpandedLowerer(ImageLowerer):
    def atom(self, condition, ref):
        definition = self.catalog.require(condition.capability_id)
        params = {item.parameter_id: item.default for item in definition.parameters}
        params.update(condition.parameters)
        result = lower_capability(self, condition, ref, params)
        return super().atom(condition, ref) if result is None else result

    def directions(self, scope, ref):
        assert scope == "resource:direction"
        return self.add("direction.manual_set@1.0", ref, params={"directions": [{"key": "global", "vector": [1.0, 0.0]}]})


def atom(key, capability, **params):
    return {"key": key, "name": key, "capability_id": capability, "parameters": params}


def detector(key, phrase):
    return atom(key, "target.detect", targets=[phrase])


def lower(conditions, output, *, media="image"):
    registry = build_default_registry()
    draft = AuthoringDraft.model_validate({"display_name": "通用测试", "media_requirement": media, "branches": [{"key": "b", "name": "分支", "media_type": media, "conditions": conditions}], "results": [{"key": "o", "name": "结果", "source_ref": f"condition:{output}", "result_kind": "entities"}]})
    before = draft.model_dump(mode="json")
    instance = ExpandedLowerer(draft, registry, build_business_capability_registry(registry))
    value = instance.source(f"condition:{output}")
    assert draft.model_dump(mode="json") == before
    return instance, value


class FakeDetector:
    def __init__(self, observations):
        self.observations, self.calls = observations, []

    def detect(self, image, phrases, **kwargs):
        self.calls.append(list(phrases))
        rows = self.observations[min(len(self.calls) - 1, len(self.observations) - 1)]
        return [{"phrase": phrase, "bbox": box} for phrase, boxes in rows.items() if phrase in phrases for box in boxes]


def execute(instance, value, tmp_path, rows, *, colors=("blue",)):
    images = [Image.new("RGB", (100, 100), color) for color in colors]
    frames = FrameSet([Frame(image, image.size, frame_index=index, timestamp=float(index)) for index, image in enumerate(images)])
    fake = FakeDetector(rows)
    services = ExecutionServices(fake, tmp_path, {"sample_timeline": [(frame.frame_index, frame.timestamp) for frame in frames.items]})
    implementations = build_default_implementations()
    implementations["media.image@1.0"] = lambda *_: frames
    outputs = {"result": f"${value.node_id}"}
    if value.predicate:
        outputs["predicate"] = f"${value.predicate}"
    spec = VisualSkillSpec(version="0.1", name="controlled", display_name="受控算子测试", source_type="manual", input=SkillInput(accept=["image"]), nodes=instance.nodes, outputs=outputs)
    result = ExecutionEngine(instance.registry, implementations, services).execute(spec, images[0])
    return result.outputs["result"], fake, result


@pytest.mark.parametrize("mode,semantic_present,color,expected", [
    ("AND", True, "blue", 0), ("OR", True, "blue", 1),
    ("FRACTION_ONLY", True, "blue", 0), ("SEMANTIC_ONLY", True, "blue", 1),
    ("AND", False, "white", 0), ("OR", False, "white", 1),
    ("FRACTION_ONLY", False, "white", 1), ("SEMANTIC_ONLY", False, "white", 0),
])
def test_independent_color_proofs_use_same_subject_and_one_batched_call(tmp_path, mode, semantic_present, color, expected):
    instance, value = lower([detector("base", "chair"), atom("color", "attribute.color", source="condition:base", color="white", verification_logic=mode)], "color")
    rows = {"chair": [[0.1, 0.1, 0.9, 0.9]], "white chair": [[0.1, 0.1, 0.9, 0.9]] if semantic_present else []}
    output, fake, _ = execute(instance, value, tmp_path, [rows], colors=(color,))
    assert len(output.items) == expected
    assert len(fake.calls) == 1
    assert fake.calls[0] == (["chair"] if mode == "FRACTION_ONLY" else ["chair", "white chair"])
    assert all(item.label == "chair" for item in output.items)


def test_multiple_attribute_proofs_cannot_be_spliced_across_subjects(tmp_path):
    conditions = [detector("base", "machine"), detector("a", "red cover"), detector("b", "closed guard"), atom("joined", "subject.same_attributes", subject="condition:base", attributes=["condition:a", "condition:b"])]
    instance, value = lower(conditions, "joined")
    boxes = [[0.05, 0.05, 0.45, 0.95], [0.55, 0.05, 0.95, 0.95]]
    output, fake, _ = execute(instance, value, tmp_path, [{"machine": boxes, "red cover": [boxes[0]], "closed guard": [boxes[1]]}])
    assert output.items == []
    assert len(fake.calls) == 1


def test_color_evidence_reuses_existing_exact_phrase_without_stealing_its_result(tmp_path):
    conditions = [detector("base", "chair"), atom("color", "attribute.color", source="condition:base", color="white"), detector("semantic", "white chair")]
    instance, value = lower(conditions, "color")
    explicit = instance.source("condition:semantic")
    assert [target["label"] for target in instance.ground_targets] == ["chair", "white chair"]
    # Source remains independently publishable even when encountered after color.
    output, fake, result = execute(instance, value, tmp_path, [{"chair": [[0.1, 0.1, 0.9, 0.9]], "white chair": [[0.1, 0.1, 0.9, 0.9]]}], colors=("white",))
    assert len(output.items) == 1
    assert len(result.values[explicit.node_id].items) == 1
    assert len(fake.calls) == 1


def test_generic_missing_relation_prefers_explicit_semantic_subject_without_wearable_rules(tmp_path):
    conditions = [detector("base", "machine"), detector("guard", "guard"), atom("missing", "subject.missing_equipment", subject="condition:base", equipment="condition:guard", positive_semantic_phrase="machine with attached guard")]
    instance, value = lower(conditions, "missing")
    left, right = [0.05, 0.05, 0.45, 0.95], [0.55, 0.05, 0.95, 0.95]
    output, fake, _ = execute(instance, value, tmp_path, [{"machine": [left, right], "guard": [left], "machine with attached guard": [right]}])
    assert len(output.items) == 1 and list(output.items[0].bbox) == left
    assert len(fake.calls) == 1 and "machine with attached guard" in fake.calls[0]
    assert not any(node.params.get("relation") == "center_in_subject_region" for node in instance.nodes)


def test_missing_relation_never_guesses_auto_location_or_negative_positive_evidence():
    base = [detector("base", "machine"), detector("guard", "guard")]
    with pytest.raises(LoweringBlocked, match="明确关联位置"):
        lower([*base, atom("missing", "subject.missing_equipment", subject="condition:base", equipment="condition:guard", verification_mode="仅关系复核")], "missing")
    with pytest.raises(LoweringBlocked, match="正向可见语义"):
        lower([*base, atom("missing", "subject.missing_equipment", subject="condition:base", equipment="condition:guard", positive_semantic_phrase="machine without guard")], "missing")


def test_association_projects_matching_subjects_instead_of_leaking_pairs(tmp_path):
    instance, value = lower([detector("s", "container"), detector("o", "material"), atom("relation", "spatial.association", subject="condition:s", object="condition:o", relation="contains", threshold=70)], "relation")
    output, _, _ = execute(instance, value, tmp_path, [{"container": [[0.05, 0.05, 0.45, 0.95], [0.55, 0.05, 0.95, 0.95]], "material": [[0.1, 0.2, 0.3, 0.6]]}])
    assert len(output.items) == 1 and output.items[0].label == "container"


def test_bidirectional_matching_requires_both_coverages_not_just_ios(tmp_path):
    instance, value = lower([detector("s", "container"), detector("o", "component"), atom("relation", "spatial.association", subject="condition:s", object="condition:o", relation="bidirectional", threshold=70)], "relation")
    output, _, _ = execute(instance, value, tmp_path, [{"container": [[0.05, 0.05, 0.95, 0.95]], "component": [[0.1, 0.1, 0.2, 0.2]]}])
    assert output.items == []


@pytest.mark.parametrize("threshold,expected", [(30, 0), (80, 1)])
def test_explicit_body_region_still_honors_declared_association_threshold(tmp_path, threshold, expected):
    instance, value = lower([detector("s", "unit"), detector("o", "guard"), atom("missing", "subject.missing_equipment", subject="condition:s", equipment="condition:o", verification_mode="仅关系复核", wear_location="head", association=threshold)], "missing")
    output, _, _ = execute(instance, value, tmp_path, [{"unit": [[0.2, 0.1, 0.8, 0.9]], "guard": [[0, 0, 0.5, 0.3]]}])
    assert len(output.items) == expected


def test_geometry_requires_meaningful_feature_and_preserves_subject_labels(tmp_path):
    instance, value = lower([detector("base", "panel"), atom("geometry", "attribute.geometry", source="condition:base", dimension="position", value="left")], "geometry")
    output, _, _ = execute(instance, value, tmp_path, [{"panel": [[0.05, 0.1, 0.25, 0.8], [0.6, 0.1, 0.9, 0.8]]}])
    assert len(output.items) == 1 and output.items[0].bbox[0] == 0.05
    with pytest.raises(LoweringBlocked, match="明确选择"):
        lower([detector("base", "panel"), atom("geometry", "attribute.geometry", source="condition:base", dimension="position")], "geometry")


def tracked_conditions():
    return [detector("base", "moving object"), atom("tracks", "motion.track", source="condition:base", minimum_hits=2)]


def moving_rows():
    return [{"moving object": [[0.1 + index * 0.05, 0.1, 0.4 + index * 0.05, 0.9]]} for index in range(3)]


def test_tracking_and_speed_have_real_identity_comparison_and_do_not_mutate_shared_detection(tmp_path):
    instance, value = lower([*tracked_conditions(), atom("speed", "motion.speed", source="condition:tracks", motion_state="speed", operator=">", threshold=1)], "speed", media="video")
    output, fake, result = execute(instance, value, tmp_path, moving_rows(), colors=("blue", "blue", "blue"))
    assert [round(item.value, 5) for item in output.items] == [5, 5]
    assert len(fake.calls) == 3
    raw = next(node for node in instance.nodes if node.op == "objects.deduplicate@1.0")
    assert all(item.track_id is None for item in result.values[raw.id].items)
    with pytest.raises(LoweringBlocked, match="不会擅自增加速度"):
        lower([*tracked_conditions(), atom("speed", "motion.speed", source="condition:tracks", motion_state="dwell")], "speed", media="video")
    with pytest.raises(LoweringBlocked, match="静止需要"):
        lower([*tracked_conditions(), atom("speed", "motion.speed", source="condition:tracks", motion_state="stationary", operator=">=", threshold=1)], "speed", media="video")


def test_state_uses_declared_evidence_and_transition_does_not_treat_unknown_as_normal(tmp_path):
    conditions = [detector("base", "door"), atom("track", "motion.track", source="condition:base", minimum_hits=1), detector("open", "open door"), atom("state", "state.current", source="condition:track", evidence="condition:open", positive_state="open"), atom("change", "state.transition", source="condition:state", from_state="unknown", to_state="open", maximum_seconds=2)]
    instance, value = lower(conditions, "change", media="video")
    box = [0.1, 0.1, 0.9, 0.9]
    rows = [{"door": [box], "open door": []}, {"door": [box], "open door": [box]}, {"door": [box], "open door": [box]}]
    output, fake, executed = execute(instance, value, tmp_path, rows, colors=("blue", "blue", "blue"))
    assert len(output.items) == 1 and output.items[0].entity_id == executed.values[instance.sources["condition:track"].node_id].items[0].id
    assert len(fake.calls) == 3


def test_temporal_identity_source_must_be_preserved_not_globalized(tmp_path):
    instance, value = lower(tracked_conditions(), "tracks", media="video")
    timed = lower_timing(instance, value, "branch:b", AuthoringTime(mode="continuous", duration_seconds=1, identity_scope="track", identity_source_ref="condition:tracks"))
    output, _, executed = execute(instance, timed, tmp_path, moving_rows(), colors=("blue", "blue", "blue"))
    assert len(output.items) == 1 and output.items[0].entity_id == executed.values[value.node_id].items[0].id
    instance, value = lower(tracked_conditions(), "tracks", media="video")
    globalized = instance.add("reduce.exists@1.0", "test", {"sets": f"${value.node_id}"}, {"scope": "global"})
    with pytest.raises(LoweringBlocked, match="没有保留"):
        lower_timing(instance, globalized, "branch:b", AuthoringTime(mode="continuous", duration_seconds=1, identity_scope="track", identity_source_ref="condition:tracks"))


def test_event_label_and_immediate_identity_are_explicit(tmp_path):
    instance, value = lower([detector("base", "leak"), atom("event", "event.detect_or_compose", source="condition:base", method="visible_detection", event_label="泄漏事件")], "event")
    output, fake, _ = execute(instance, value, tmp_path, [{"leak": [[0.1, 0.1, 0.9, 0.9]]}])
    assert len(output.items) == 1 and output.items[0].label == "泄漏事件"
    assert len(fake.calls) == 1


def test_no_hidden_timing_and_until_end_remains_explicitly_unsupported():
    instance, value = lower([detector("base", "target")], "base")
    count = len(instance.nodes)
    assert lower_timing(instance, value, "branch:b", AuthoringTime(), AuthoringValidity()) is value
    assert len(instance.nodes) == count
    with pytest.raises(LoweringBlocked, match="媒体结束"):
        lower_timing(instance, value, "branch:b", None, AuthoringValidity(mode="until_end"))


def test_inactive_time_fields_are_never_silently_ignored():
    instance, value = lower([detector("base", "target")], "base")
    with pytest.raises(LoweringBlocked, match="立即判断还保留"):
        lower_timing(instance, value, "branch:b", AuthoringTime(mode="immediate", duration_seconds=4))
    with pytest.raises(LoweringBlocked, match="连续持续不使用"):
        lower_timing(instance, value, "branch:b", AuthoringTime(mode="continuous", duration_seconds=1, observation_window_seconds=5))
    with pytest.raises(LoweringBlocked, match="仅当前画面有效"):
        lower_timing(instance, value, "branch:b", None, AuthoringValidity(mode="current_frame", seconds=4))


def test_time_region_binding_uses_region_identity_without_global_splicing(tmp_path):
    from backend.authoring.compilation import Value
    instance, detected = lower([detector("base", "vehicle")], "base", media="video")
    region = instance.add("region.manual_set@1.0", "test", params={"regions": [{"id": "left", "label": "left", "shape": "rectangle", "points": [[0, 0], [0.5, 1]]}, {"id": "right", "label": "right", "shape": "rectangle", "points": [[0.5, 0], [1, 1]]}]})
    instance.region_sources["resource:lanes"] = region
    counted = instance.add("measure.region_count@1.1", "test", {"objects": f"${detected.node_id}", "regions": f"${region.node_id}", "frames": f"${instance.frames.node_id}"})
    compared = instance.add("logic.compare@1.0", "test", {"left": f"${counted.node_id}"}, {"operator": ">=", "value": 1})
    timed = lower_timing(instance, Value(counted.node_id, "ScalarSet", compared.node_id), "branch:b", AuthoringTime(mode="continuous", duration_seconds=1, identity_scope="region", identity_source_ref="resource:lanes"))
    rows = [{"vehicle": [[0.05, 0.1, 0.25, 0.9]]}] * 3
    output, _, _ = execute(instance, timed, tmp_path, rows, colors=("blue", "blue", "blue"))
    assert len(output.items) == 1 and output.items[0].entity_id == "left"


def test_original_diagonal_heading_threshold_scales_with_resolution(tmp_path):
    tracks = []
    for index, size in enumerate([(100, 100), (1000, 1000)]):
        samples = [VisualObject(f"o{index}_{frame}", "object", "object", (0.1 + frame * 0.1, 0.1, 0.3 + frame * 0.1, 0.3), frame, float(frame), "source", original_size=size) for frame in range(2)]
        tracks.append(Track(f"t{index}", "object", samples))
    params = {"window_frames": 5, "min_displacement_ratio": 0.02, "min_displacement_box_ratio": 0}
    output = measure_heading_ratio({"tracks": TrackSet(tracks)}, params, ExecutionServices(None, tmp_path), "test")
    assert len(output.items) == 2 and [item.value for item in output.items] == [(1.0, 0.0), (1.0, 0.0)]
    params["min_displacement_ratio"] = 0.1
    assert measure_heading_ratio({"tracks": TrackSet(tracks)}, params, ExecutionServices(None, tmp_path), "test").items == []

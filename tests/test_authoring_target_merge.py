"""Explicit entity union is distinct from boolean OR and model inference."""
from __future__ import annotations

from copy import deepcopy

import pytest
from PIL import Image

from backend.authoring.compilation import compile_draft
from backend.authoring.schema import AuthoringDraft
from core.business_capabilities import build_business_capability_registry
from core.context import ExecutionServices, Frame, FrameSet, Video
from core.executor import ExecutionEngine
from core.registry import build_default_registry
from operators import build_default_implementations


def condition(key, capability, *, role="support", **params):
    return {"key": key, "name": key, "capability_id": capability, "role": role, "parameters": params}


def document(conditions, sources, *, media="image", settings=None):
    return {"display_name": "显式合并目标", "media_requirement": media,
            "execution_settings": settings or {},
            "branches": [{"key": "main", "name": "合并目标", "media_type": media,
                          "conditions": [*conditions, condition("union", "target.merge", role="predicate", sources=sources)]}],
            "results": [{"key": "merged", "name": "合并后的目标", "source_ref": "condition:union", "result_kind": "entities"}]}


def compile_document(data):
    registry = build_default_registry()
    return compile_draft(AuthoringDraft.model_validate(data), registry, build_business_capability_registry(registry))


def execute(data, observations, tmp_path):
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert data == before and report.artifact is not None
    frames = FrameSet([Frame(Image.new("RGB", (100, 100), "blue"), (100, 100),
                             frame_index=index, timestamp=float(index)) for index in range(len(observations))])

    class Detector:
        def __init__(self):
            self.calls = []

        def detect(self, image, phrases, **kwargs):
            rows = observations[len(self.calls)]
            self.calls.append(list(phrases))
            return [{"phrase": phrase, "bbox": box} for phrase, boxes in rows.items()
                    if phrase in phrases for box in boxes]

    detector = Detector()
    implementations = build_default_implementations()
    for node in report.artifact.spec.nodes:
        if node.op.startswith("media.image") or node.op.startswith("video.sample"):
            implementations[node.op] = lambda *_: frames
        elif node.op.startswith("media.video"):
            implementations[node.op] = lambda *_: Video("controlled.mp4", 1, len(observations), (100, 100), len(observations))
    services = ExecutionServices(detector, tmp_path, {"sample_timeline": [(frame.frame_index, frame.timestamp) for frame in frames.items]})
    result = ExecutionEngine(build_default_registry(), implementations, services).execute(report.artifact.spec, frames.items[0].image)
    return result.outputs["result_merged"], detector, report, result


def test_different_attribute_results_of_one_base_subject_merge_to_one_entity(tmp_path):
    conditions = [condition("base", "target.detect", targets=["panel"]),
                  condition("left", "attribute.geometry", source="condition:base", dimension="position", value="left"),
                  condition("top", "attribute.geometry", source="condition:base", dimension="position", value="top")]
    data = document(conditions, ["condition:left", "condition:top"])
    box = [0.05, 0.05, 0.25, 0.25]
    output, detector, report, _ = execute(data, [{"panel": [box]}], tmp_path)
    assert len(output.items) == 1 and output.items[0].label == "panel"
    assert output.items[0].bbox == tuple(box)
    assert detector.calls == [["panel"]]
    assert len([node for node in report.artifact.spec.nodes if node.op == "objects.merge@1.0"]) == 1
    assert not any(node.op == "logic.any@1.0" for node in report.artifact.spec.nodes)


def test_explicit_semantic_evidence_binds_to_same_base_subject_before_union(tmp_path):
    conditions = [condition("base", "target.detect", targets=["person"]),
                  condition("a", "target.detect", targets=["person falling"]),
                  condition("b", "target.detect", targets=["person lying on the ground"]),
                  condition("match_a", "subject.same_attributes", subject="condition:base", attributes=["condition:a"]),
                  condition("match_b", "subject.same_attributes", subject="condition:base", attributes=["condition:b"])]
    data = document(conditions, ["condition:match_a", "condition:match_b"])
    box = [0.05, 0.1, 0.9, 0.7]
    output, detector, report, _ = execute(data, [{phrase: [box] for phrase in ["person", "person falling", "person lying on the ground"]}], tmp_path)
    assert len(output.items) == 1 and output.items[0].label == "person"
    assert len(detector.calls) == 1 and set(detector.calls[0]) == {"person", "person falling", "person lying on the ground"}
    assert len([node for node in report.artifact.spec.nodes if node.op == "rex.ground@1.1"]) == 1


def test_disjoint_entities_from_different_filters_remain_distinct(tmp_path):
    conditions = [condition("base", "target.detect", targets=["panel"]),
                  condition("left", "attribute.geometry", source="condition:base", dimension="position", value="left"),
                  condition("right", "attribute.geometry", source="condition:base", dimension="position", value="right")]
    boxes = [[0.05, 0.1, 0.25, 0.8], [0.75, 0.1, 0.95, 0.8]]
    output, detector, _, _ = execute(document(conditions, ["condition:left", "condition:right"]), [{"panel": boxes}], tmp_path)
    assert len(output.items) == 2 and {item.bbox for item in output.items} == {tuple(box) for box in boxes}
    assert detector.calls == [["panel"]]


def test_overlapping_different_categories_are_not_forced_into_one_instance(tmp_path):
    conditions = [condition("a", "target.detect", targets=["chair"]), condition("b", "target.detect", targets=["sofa"])]
    box = [0.1, 0.1, 0.9, 0.9]
    output, detector, _, _ = execute(document(conditions, ["condition:a", "condition:b"]), [{"chair": [box], "sofa": [box]}], tmp_path)
    assert len(output.items) == 2 and {item.label for item in output.items} == {"chair", "sofa"}
    assert detector.calls == [["chair", "sofa"]]


def test_track_sources_are_explicitly_projected_to_distinct_per_frame_objects(tmp_path):
    conditions = [condition("base", "target.detect", targets=["target"]),
                  condition("track", "motion.track", source="condition:base", minimum_hits=1)]
    data = document(conditions, ["condition:track", "condition:track"], media="video")
    box = [0.1, 0.1, 0.3, 0.9]
    output, detector, report, result = execute(data, [{"target": [box]}] * 3, tmp_path)
    assert len(output.items) == 3 and [item.frame_index for item in output.items] == [0, 1, 2]
    tracked = result.values[report.artifact.source_nodes["condition:track"]].items[0]
    assert {item.track_id for item in output.items} == {tracked.id}
    assert all(not hasattr(item, "history") for item in output.items)
    assert any(node.op == "objects.from_tracks@1.0" and node.params["selection"] == "all" for node in report.artifact.spec.nodes)
    assert len(tracked.history) == 3
    assert len(detector.calls) == 3


def test_merge_uses_saved_execution_dedup_parameters_not_hidden_defaults(tmp_path):
    settings = {"dedup_metric": "iou", "dedup_threshold": 0.8, "dedup_keep": "first"}
    data = document([condition("base", "target.detect", targets=["target"])], ["condition:base", "condition:base"], settings=settings)
    output, _, report, _ = execute(data, [{"target": [[0.1, 0.1, 0.3, 0.9]]}], tmp_path)
    assert len(output.items) == 1
    final = next(node for node in report.artifact.spec.nodes if node.id == report.artifact.source_nodes["condition:union"])
    assert final.op == "objects.deduplicate@1.0"
    assert final.params == {"metric": "iou", "threshold": 0.8, "keep": "first"}
    restored = compile_document(report.artifact.draft_snapshot.model_dump(mode="json"))
    assert restored.artifact.plan_hash == report.artifact.plan_hash


@pytest.mark.parametrize("sources", [[], None, "condition:base", [3], [" "]])
def test_merge_requires_a_nonempty_explicit_source_list(sources):
    report = compile_document(document([condition("base", "target.detect", targets=["target"])], sources))
    assert report.status == "blocked" and report.artifact is None


def test_merge_does_not_interpret_scalar_or_boolean_results_as_entities():
    conditions = [condition("base", "target.detect", targets=["target"]),
                  condition("count", "measure.count", source="condition:base")]
    report = compile_document(document(conditions, ["condition:count"]))
    assert report.status == "blocked" and report.artifact is None
    assert any("数值" in issue.message for issue in report.issues)


def test_registry_describes_required_source_array_and_existing_registered_atoms():
    registry = build_default_registry()
    definition = build_business_capability_registry(registry).require("target.merge")
    parameter = definition.parameters[0]
    assert parameter.parameter_id == "sources" and parameter.editor == "source_select"
    assert parameter.default == [] and parameter.required
    assert definition.accepted_source_types == ["entity_set", "track_set"]
    assert definition.output_value_type == "entity_set"
    assert set(definition.atoms) == {"objects.from_tracks@1.0", "objects.merge@1.0", "objects.deduplicate@1.0"}

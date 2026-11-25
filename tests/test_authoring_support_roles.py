"""Full compiler/store contracts for preparation versus decision conditions.

Controlled frames and detections test executable graph semantics. They do not
claim real-model image/video effect acceptance.
"""
from __future__ import annotations

import asyncio
from copy import deepcopy

import pytest
from PIL import Image

from backend.authoring.compilation import compile_draft
from backend.authoring.schema import AuthoringDraft
from backend.authoring.store import DraftStore
from core.business_capabilities import build_business_capability_registry
from core.context import ExecutionServices, Frame, FrameSet, Video
from core.executor import ExecutionEngine
from core.registry import build_default_registry
from operators import build_default_implementations


def condition(key, capability, *, role="predicate", **parameters):
    return {"key": key, "name": key, "role": role,
            "capability_id": capability, "parameters": parameters}


def zero_count_document():
    return {
        "display_name": "准备不参与判断",
        "branches": [{"key": "b", "name": "没有目标", "media_type": "image", "conditions": [
            condition("detect", "target.detect", role="support", targets=["wanted", "other"]),
            condition("select", "target.filter_class", role="support", source="condition:detect", labels=["wanted"]),
            condition("zero", "measure.count", source="condition:select", operator="==", threshold=0),
        ]}],
        "results": [{"key": "answer", "name": "目标为零", "source_ref": "branch:b", "result_kind": "boolean"}],
    }


def video_document():
    return {
        "display_name": "区域目标持续出现", "media_requirement": "video",
        "resources": [{"key": "area", "name": "区域", "resource_type": "region",
                       "semantic_role": "user_defined", "media_types": ["video"]}],
        "scene_profiles": [{"scene_profile_id": "s", "display_name": "录像首帧", "media_fingerprint": "f" * 64,
                            "source_video": {"video_id": "video_" + "a" * 32, "sha256": "f" * 64,
                                             "width": 100, "height": 100, "fps": 1,
                                             "frame_count": 3, "duration": 3, "bytes": 100},
                            "collections": [{"requirement_id": "area", "completed": True, "items": [
                                {"resource_id": "left", "resource_type": "region", "display_name": "左区",
                                 "semantic_role": "user_defined", "geometry": {
                                     "coordinate_space": "normalized", "source_width": 100, "source_height": 100,
                                     "points": [[0, 0], [0.6, 0], [0.6, 1], [0, 1]],
                                 }},
                            ]}]}],
        "branches": [{"key": "b", "name": "同一轨迹持续", "media_type": "video", "conditions": [
            condition("detect", "target.detect", role="support", targets=["target"]),
            condition("region", "spatial.membership", role="support", source="condition:detect", scope="resource:area"),
            condition("track", "motion.track", source="condition:region", minimum_hits=1),
        ], "time": {"mode": "continuous", "duration_seconds": 2,
                    "identity_scope": "track", "identity_source_ref": "condition:track"}}],
        "results": [{"key": "answer", "name": "区域持续事件", "source_ref": "branch:b", "result_kind": "events"}],
    }


def grouped_count_document():
    data = zero_count_document()
    children = data["branches"][0]["conditions"]
    children.append(condition("nonnegative", "measure.count", source="condition:select", operator=">=", threshold=0))
    data["branches"][0]["conditions"] = [
        {"key": "g", "name": "零目标判断组", "operator": "AND", "role": "predicate", "children": children},
    ]
    return data


def compile_document(data):
    registry = build_default_registry()
    return compile_draft(AuthoringDraft.model_validate(data), registry, build_business_capability_registry(registry))


def execute(report, rows, tmp_path):
    assert report.status == "compiled", report.issues
    assert report.artifact is not None
    frames = FrameSet([Frame(Image.new("RGB", (100, 100), "blue"), (100, 100),
                             frame_index=index, timestamp=float(index)) for index in range(len(rows))])

    class ControlledDetector:
        def __init__(self):
            self.calls = 0

        def detect(self, image, phrases, **kwargs):
            batch = rows[self.calls]
            self.calls += 1
            return [{"phrase": phrase, "bbox": box} for phrase, boxes in batch.items()
                    if phrase in phrases for box in boxes]

    detector = ControlledDetector()
    services = ExecutionServices(detector, tmp_path, {"sample_timeline": [(f.frame_index, f.timestamp) for f in frames.items]})
    implementations = build_default_implementations()
    for node in report.artifact.spec.nodes:
        if node.op.startswith("media.image"):
            implementations[node.op] = lambda *_: frames
        elif node.op.startswith("media.video"):
            implementations[node.op] = lambda *_: Video("controlled.mp4", 1, len(rows), (100, 100), len(rows))
        elif node.op.startswith("video.sample"):
            implementations[node.op] = lambda *_: frames
    result = ExecutionEngine(build_default_registry(), implementations, services).execute(report.artifact.spec, frames.items[0].image)
    return result.outputs["result_answer"], result, detector


@pytest.mark.parametrize("observations,expected", [
    ({}, True),
    ({"other": [[0.1, 0.1, 0.8, 0.8]]}, True),
    ({"wanted": [[0.1, 0.1, 0.8, 0.8]]}, False),
])
def test_zero_count_is_not_blocked_by_support_detection_or_filter(observations, expected, tmp_path):
    data = zero_count_document()
    before = deepcopy(data)
    report = compile_document(data)
    assert data == before
    output, _, detector = execute(report, [observations], tmp_path)
    assert [sample.value for sample in output.items] == [expected]
    artifact = report.artifact
    assert artifact.source_nodes["branch:b"] == artifact.source_nodes["condition:zero"]
    assert not any(node.op in {"logic.all@1.0", "reduce.exists@1.0"} for node in artifact.spec.nodes)
    assert detector.calls == 1


def test_video_support_chain_preserves_track_identity_with_one_explicit_timer(tmp_path):
    report = compile_document(video_document())
    inside, outside = [0.1, 0.1, 0.3, 0.8], [0.75, 0.1, 0.95, 0.8]
    output, result, detector = execute(report, [{"target": [inside, outside]}] * 3, tmp_path)
    assert len(output.items) == 1
    event = output.items[0]
    track = result.values[report.artifact.source_nodes["condition:track"]].items[0]
    assert event.entity_id == track.id and event.metadata["track_id"] == track.id
    assert event.metadata["qualification_start_time"] == 0 and event.metadata["trigger_time"] == 2
    assert event.metadata["observation_timestamps"] == [0, 1, 2]
    nodes = report.artifact.spec.nodes
    assert len([node for node in nodes if node.op.startswith("track.iou@")]) == 1
    assert len([node for node in nodes if node.op == "temporal.qualify@1.1"]) == 1
    assert not any(node.op == "logic.all@1.0" for node in nodes)
    track_node = report.artifact.source_nodes["condition:track"]
    assert len(result.values[track_node].items) == 1
    assert detector.calls == 3


def test_nested_group_combines_only_predicates_and_retains_support_dependency_chain(tmp_path):
    report = compile_document(grouped_count_document())
    output, result, _ = execute(report, [{"other": [[0.1, 0.1, 0.8, 0.8]]}], tmp_path)
    assert [sample.value for sample in output.items] == [True]
    nodes = report.artifact.spec.nodes
    combined = [node for node in nodes if node.op == "logic.all@1.0"]
    assert len(combined) == 1
    by_id = {node.id: node for node in nodes}
    assert len(combined[0].inputs["conditions"]) == 2
    assert all(by_id[ref.removeprefix("$")].op == "logic.compare@1.0" for ref in combined[0].inputs["conditions"])
    prepared = report.artifact.source_nodes["condition:select"]
    assert result.values[prepared].items == []


@pytest.mark.parametrize("factory", [zero_count_document, video_document, grouped_count_document])
def test_support_and_predicate_roles_survive_real_store_create_save_reload(factory, tmp_path):
    async def roundtrip():
        store = DraftStore(tmp_path)
        draft = AuthoringDraft.model_validate(factory())
        created = await store.create(draft)
        draft.display_name += " 已编辑"
        saved = await store.save(created["skill_id"], draft, expected=created["revision"])
        restored = await DraftStore(tmp_path).get(created["skill_id"])
        assert restored["revision"] == saved["revision"] == 2
        reloaded = AuthoringDraft.model_validate(restored["document"])
        assert reloaded == draft
        assert [item.model_dump(mode="json") for item in reloaded.branches[0].conditions] == [
            item.model_dump(mode="json") for item in draft.branches[0].conditions
        ]
        def roles(items):
            return [(item.key, item.role) for root in items for item in [root, *root.children]]
        assert roles(reloaded.branches[0].conditions) == roles(draft.branches[0].conditions)
        first, second = compile_document(draft.model_dump(mode="json")), compile_document(restored["document"])
        assert first.status == second.status == "compiled", (first.issues, second.issues)
        assert first.artifact.plan_hash == second.artifact.plan_hash
        assert second.artifact.draft_snapshot == reloaded

    asyncio.run(roundtrip())


@pytest.mark.parametrize("container", ["branch", "group"])
def test_support_steps_alone_cannot_form_a_decision_branch_or_group(container):
    data = zero_count_document()
    support = data["branches"][0]["conditions"][:2]
    data["branches"][0]["conditions"] = support if container == "branch" else [
        {"key": "g", "name": "只有准备的组", "operator": "AND", "children": support},
    ]
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(issue.code == ("missing_predicate" if container == "branch" else "group_predicates") for issue in report.issues)


def test_n_of_m_counts_predicates_not_preparation_steps():
    data = zero_count_document()
    data["branches"][0].update(logic="N_OF_M", required_count=2)
    report = compile_document(data)
    assert report.status == "blocked"
    assert any(issue.code == "branch_cardinality" for issue in report.issues)


def test_independent_timed_branches_union_without_identity_collision_or_early_boxes(tmp_path):
    data = video_document()
    first = data["branches"][0]
    first["time"]["duration_seconds"] = 1
    second = deepcopy(first)
    second["key"] = "second"
    second["name"] = "另一类目标"
    for item in second["conditions"]:
        item["key"] += "_second"
        if "source" in item["parameters"]:
            item["parameters"]["source"] += "_second"
    second["conditions"][0]["parameters"]["targets"] = ["other"]
    second["time"]["identity_source_ref"] = "condition:track_second"
    data["branches"].append(second)
    data["patterns"] = [{"key": "either", "name": "任一目标持续", "mode": "any", "branch_keys": ["b", "second"]}]
    data["results"][0]["source_ref"] = "pattern:either"
    report = compile_document(data)
    rows = {"target": [[0.1, 0.1, 0.3, 0.8]], "other": [[0.35, 0.1, 0.55, 0.8]]}
    output, executed, detector = execute(report, [rows] * 3, tmp_path)
    assert detector.calls == 3  # All categories share one request per frame.
    assert len(output.items) == 2
    assert len({event.entity_id for event in output.items}) == 2
    assert all(event.start_time == 1 and event.end_time == 2 for event in output.items)
    draw = next(node for node in report.artifact.spec.nodes if node.op == "output.draw@1.1")
    objects = executed.values[draw.inputs["objects"].removeprefix("$")]
    assert len(objects.items) == 4
    assert {sample.frame_index for sample in objects.items} == {1, 2}
    assert {sample.track_id for sample in objects.items} == {event.entity_id for event in output.items}


def test_timed_event_boolean_output_uses_qualification_time_instead_of_frame_zero(tmp_path):
    data = video_document()
    data["results"][0]["result_kind"] = "boolean"
    report = compile_document(data)
    output, _, detector = execute(report, [{"target": [[0.1, 0.1, 0.3, 0.8]]}] * 3, tmp_path)
    assert [(sample.timestamp, sample.value) for sample in output.items] == [(0, False), (1, False), (2, True)]
    assert detector.calls == 3

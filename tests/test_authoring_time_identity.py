"""A human-facing same-object timer still needs actual persistent track identity."""
from __future__ import annotations

from copy import deepcopy

import pytest

from tests.test_authoring_support_roles import (
    compile_document,
    condition,
    execute,
    video_document,
)


def test_same_object_and_same_track_use_the_same_recorded_track_and_event_window(tmp_path):
    data = video_document()
    before = deepcopy(data)
    rows = [{"target": [[0.1, 0.1, 0.3, 0.8], [0.75, 0.1, 0.95, 0.8]]}] * 3
    projections = []
    for scope in ("object", "track"):
        document = deepcopy(data)
        document["branches"][0]["time"]["identity_scope"] = scope
        report = compile_document(document)
        output, executed, detector = execute(report, rows, tmp_path / scope)
        assert detector.calls == 3
        assert len(output.items) == 1
        track = executed.values[report.artifact.source_nodes["condition:track"]].items[0]
        event = output.items[0]
        assert event.entity_id == event.metadata["track_id"] == track.id
        assert event.metadata["object_id"] == track.id
        assert event.metadata["identity_scope"] == scope
        assert event.metadata["qualification_start_time"] == 0
        assert event.metadata["trigger_time"] == 2
        assert event.metadata["observation_timestamps"] == [0, 1, 2]
        projections.append((event.label, event.entity_id, event.start_time, event.end_time))
    assert projections[0] == projections[1]
    assert data == before


def test_same_object_cannot_borrow_an_unrelated_track_identity():
    data = video_document()
    branch = data["branches"][0]
    branch["conditions"].extend([
        condition("other_detect", "target.detect", role="support", targets=["other"]),
        condition("other_track", "motion.track", role="support", source="condition:other_detect", minimum_hits=1),
    ])
    branch["time"].update(identity_scope="object", identity_source_ref="condition:other_track")
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(issue.target == "b" and issue.path == "time.identity_source_ref"
               and "没有保留所选身份来源" in issue.message for issue in report.issues)


@pytest.mark.parametrize("source", ["condition:detect", None])
def test_same_object_does_not_turn_per_frame_detections_into_persistent_identity(source):
    data = video_document()
    branch = data["branches"][0]
    branch["conditions"] = [condition("detect", "target.detect", targets=["target"])]
    branch["time"].update(identity_scope="object", identity_source_ref=source)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    if source:
        assert any(issue.path == "time.identity_source_ref" and "独立检测框" in issue.message
                   for issue in report.issues)
    else:
        assert any(issue.code == "time_identity" and issue.path == "time.identity_source_ref"
                   for issue in report.issues)


def test_same_track_still_requires_a_track_source_instead_of_an_entity_set():
    data = video_document()
    data["branches"][0]["time"]["identity_source_ref"] = "condition:region"
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(issue.code == "time_identity" and issue.path == "time.identity_source_ref"
               for issue in report.issues)


def test_same_region_still_requires_a_region_resource_instead_of_a_track_source():
    data = video_document()
    data["branches"][0]["time"].update(identity_scope="region", identity_source_ref="condition:track")
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(issue.code == "time_identity" and issue.path == "time.identity_source_ref"
               for issue in report.issues)


def test_alternative_states_keep_one_subject_alive_only_when_evidence_is_bound(tmp_path):
    """An OR across visible states must not split one timed subject by state labels."""
    box = [0.15, 0.25, 0.55, 0.70]
    distractor = [0.70, 0.25, 0.95, 0.70]
    observations = [
        {"person": [box, distractor], "person crouching": [box]},
        {"person": [box, distractor], "person lying down": [box]},
    ]
    detections = [
        condition("crouching", "target.detect", role="support",
                  targets=["crouching_person"], phrases="person crouching"),
        condition("lying", "target.detect", role="support",
                  targets=["lying_person"], phrases="person lying down"),
    ]
    data = {
        "display_name": "任一可见状态持续",
        "media_requirement": "video",
        "branches": [{
            "key": "b", "name": "同一主体持续", "media_type": "video",
            "conditions": [
                *detections,
                condition("merge", "target.merge", role="support",
                          sources=["condition:crouching", "condition:lying"]),
                condition("track", "motion.track", source="condition:merge", minimum_hits=1),
            ],
            "time": {"mode": "continuous", "duration_seconds": 1,
                     "identity_scope": "object", "identity_source_ref": "condition:track"},
        }],
        "results": [{"key": "answer", "name": "持续事件", "source_ref": "branch:b",
                     "result_kind": "events"}],
    }
    direct = compile_document(data)
    no_event, direct_run, _ = execute(direct, observations, tmp_path / "direct")
    assert not no_event.items
    assert len(direct_run.values[direct.artifact.source_nodes["condition:track"]].items) == 2

    stable = deepcopy(data)
    chain = stable["branches"][0]["conditions"]
    chain[2:2] = [
        condition("person", "target.detect", role="support", targets=["person"]),
        condition("bound_crouching", "subject.same_attributes", role="support",
                  subject="condition:person", attributes=["condition:crouching"]),
        condition("bound_lying", "subject.same_attributes", role="support",
                  subject="condition:person", attributes=["condition:lying"]),
    ]
    chain[-2]["parameters"]["sources"] = ["condition:bound_crouching", "condition:bound_lying"]
    bound = compile_document(stable)
    events, bound_run, detector = execute(bound, observations, tmp_path / "bound")
    assert detector.calls == 2
    assert sum(node.op.startswith("rex.ground@") for node in bound.artifact.spec.nodes) == 1
    [subject] = bound_run.values[bound.artifact.source_nodes["condition:track"]].items
    assert subject.label == "person"
    assert [sample.timestamp for sample in subject.history] == [0, 1]
    assert [sample.bbox for sample in subject.history] == [tuple(box), tuple(box)]
    [event] = events.items
    assert event.entity_id == subject.id
    assert event.metadata["qualification_start_time"] == 0
    assert event.metadata["trigger_time"] == 1

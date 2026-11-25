"""Result media uses exact count contributors and causal regional event evidence."""
from __future__ import annotations

from copy import deepcopy
from unittest.mock import Mock, patch

import pytest
from PIL import Image, ImageDraw

from core.context import (
    Event,
    EventSet,
    Frame,
    FrameSet,
    ObjectSet,
    Region,
    RegionSet,
    ScalarSet,
    TimedValue,
    VisualObject,
)
from operators.count_evidence import evidence_from_count
from operators.measure import measure_count, measure_count_with_evidence
from operators.output import _annotate
from operators.regions_exact import count_regions_exact, count_regions_with_evidence
from tests.test_authoring_traffic_region_matrix import compile_document, traffic_draft


def sample_object(identifier, x, frame=0):
    return VisualObject(identifier, "vehicle", "vehicle", (x, .3, x + .1, .6), frame, float(frame), "detector", original_size=(400, 300))


def fixture():
    frames = FrameSet([Frame(Image.new("RGB", (400, 300)), (400, 300), i, float(i)) for i in range(2)])
    objects = ObjectSet([sample_object("left-0", .1), sample_object("right-0", .7), sample_object("left-1", .1, 1)])
    regions = RegionSet([Region("left", [(0, 0), (.5, 0), (.5, 1), (0, 1)], "区域一"),
                         Region("right", [(.5, 0), (1, 0), (1, 1), (.5, 1)], "区域二")])
    inputs = {"objects": objects, "regions": regions, "frames": frames}
    counts = count_regions_with_evidence(inputs, {}, None, "count")
    return frames, objects, regions, counts


def extract(objects, counts, events=None):
    inputs = {"objects": objects, "measurements": counts}
    if events is not None:
        inputs["events"] = events
    return evidence_from_count(inputs, {"mode": "event" if events is not None else "count"}, None, "evidence")


def test_versioned_counts_keep_values_and_exact_ids_including_zero_without_mutating_legacy():
    frames, objects, regions, counts = fixture()
    legacy = count_regions_exact({"objects": objects, "regions": regions, "frames": frames}, {}, None, "old")
    assert [(s.key, s.frame_index, s.value) for s in counts.items] == [(s.key, s.frame_index, s.value) for s in legacy.items]
    assert all("object_ids" not in s.metadata for s in legacy.items)
    assert {(s.key, s.frame_index): s.metadata["object_ids"] for s in counts.items} == {
        ("left", 0): ["left-0"], ("left", 1): ["left-1"], ("right", 0): ["right-0"], ("right", 1): [],
    }
    source = {"objects": objects, "frames": frames}
    assert [s.value for s in measure_count(source, {}, None, "old").items] == [s.value for s in measure_count_with_evidence(source, {}, None, "new").items]


def test_count_result_draws_both_regions_and_only_actual_members_not_unrelated_or_other_frame():
    frames, objects, regions, counts = fixture()
    evidence = extract(objects, counts)
    assert {item.entity_id for item in evidence.items if item.evidence_type == "object"} == {"left-0", "right-0", "left-1"}
    assert [(item.region_id, item.frame_index, item.value) for item in evidence.items if item.evidence_type == "count"] == [
        ("left", 0, 1), ("left", 1, 1), ("right", 0, 1), ("right", 1, 0)]
    image = _annotate(frames.items[0], None, regions, None, None, None, {}, evidence)
    assert image.getpixel((40, 90)) == (255, 0, 0)
    assert image.getpixel((280, 90)) == (255, 0, 0)
    later = _annotate(frames.items[1], None, regions, None, None, None, {}, evidence)
    assert later.getpixel((40, 90)) == (255, 0, 0)
    assert later.getpixel((280, 90)) == (0, 0, 0)


def test_event_result_keeps_qualification_evidence_but_does_not_announce_before_trigger_or_borrow_other_regions():
    frames, objects, regions, counts = fixture()
    events = EventSet([Event("confirmed", "拥堵", "left", 1, 1, {"region_id": "left", "qualification_start_time": 0, "trigger_time": 1})])
    event_before = deepcopy(events)
    evidence = extract(objects, counts, events)
    assert {item.entity_id for item in evidence.items if item.evidence_type == "object"} == {"left-0", "left-1"}
    assert {item.region_id for item in evidence.items} == {"left"}
    assert events == event_before
    early = _annotate(frames.items[0], None, regions, None, None, events, {}, evidence)
    triggered = _annotate(frames.items[1], None, regions, None, None, events, {}, evidence)
    assert early.getpixel((40, 90)) == (255, 0, 0)
    assert triggered.getpixel((40, 90)) == (255, 165, 0)
    assert early.getpixel((280, 90)) == (0, 0, 0)
    assert triggered.getpixel((280, 90)) == (0, 0, 0)


def test_false_event_has_no_object_or_region_alarm_evidence_but_count_zero_remains_visible():
    frames, objects, regions, counts = fixture()
    events = EventSet([])
    evidence = extract(objects, counts, events)
    assert evidence.items == []
    image = _annotate(frames.items[0], None, regions, None, None, events, {}, evidence)
    assert image.getbbox() is None
    assert any(item.value == 0 for item in extract(objects, counts).items if item.evidence_type == "count")


def test_missing_or_wrong_frame_evidence_is_rejected_instead_of_drawing_nearest_box():
    _, objects, _, counts = fixture()
    objects.items[0].frame_index = 99
    with pytest.raises(ValueError, match="missing exact-frame"):
        extract(objects, counts)
    with pytest.raises(ValueError, match="explicit contributor"):
        extract(objects, ScalarSet([TimedValue("left", 0, 4, 0)]))


def test_overlapping_regions_count_shared_member_twice_but_draw_one_box_and_preserve_business_label():
    frames, objects, regions, _ = fixture()
    objects = ObjectSet([objects.items[0]])
    objects.items[0].label = '车辆'
    regions.items[1].points = regions.items[0].points
    counts = count_regions_with_evidence({'objects': objects, 'regions': regions, 'frames': frames}, {}, None, 'count')
    assert [sample.value for sample in counts.items if sample.frame_index == 0] == [1, 1]
    evidence = extract(objects, counts)
    assert [item.metadata['label'] for item in evidence.items if item.evidence_type == 'object'] == ['车辆', '车辆']
    drawing = Mock(wraps=ImageDraw.Draw(Image.new('RGB', (400, 300))))
    with patch('operators.output.ImageDraw.Draw', return_value=drawing):
        _annotate(frames.items[0], None, regions, None, None, None, {}, evidence)
    assert sum(call.args[0] == (40, 90, 80, 180) for call in drawing.rectangle.call_args_list) == 1


def test_regional_alarm_is_summarized_once_per_roi_not_copied_to_member_labels():
    frames, objects, regions, _ = fixture()
    objects.items.append(sample_object('right-1', .7, 1))
    for item in objects.items:
        item.label = '车辆'
    counts = count_regions_with_evidence({'objects': objects, 'regions': regions, 'frames': frames}, {}, None, 'count')
    long_label = '每条车道车辆拥堵事件' * 5
    events = EventSet([Event(key, long_label, key, 1, 1, {'region_id': key, 'qualification_start_time': 0})
                       for key in ['left', 'right']])
    evidence = extract(objects, counts, events)
    drawing = Mock(wraps=ImageDraw.Draw(Image.new('RGB', (400, 300))))
    with patch('operators.output.ImageDraw.Draw', return_value=drawing):
        _annotate(frames.items[1], None, regions, None, None, events, {}, evidence)
    labels = [call.args[1] for call in drawing.text.call_args_list]
    assert not any(long_label in label for label in labels)
    assert sum('已触发' in label for label in labels) == 2
    assert any('区域一: 1 · 已触发' == label for label in labels)
    assert any('区域二: 1 · 已触发' == label for label in labels)
    assert all(label == '车辆' for label in labels if '车辆' in label)
    early_draw = Mock(wraps=ImageDraw.Draw(Image.new('RGB', (400, 300))))
    with patch('operators.output.ImageDraw.Draw', return_value=early_draw):
        _annotate(frames.items[0], None, regions, None, None, events, {}, evidence)
    early_labels = [call.args[1] for call in early_draw.text.call_args_list]
    assert sum('观察中' in label for label in early_labels) == 2
    assert not any('已触发' in label for label in early_labels)


def test_dense_label_collision_suppression_keeps_every_box():
    frames, _, regions, _ = fixture()
    objects = ObjectSet([sample_object(f'same-{i}', .1) for i in range(15)])
    counts = count_regions_with_evidence({'objects': objects, 'regions': regions, 'frames': frames}, {}, None, 'count')
    evidence = extract(objects, counts)
    drawing = Mock(wraps=ImageDraw.Draw(Image.new('RGB', (400, 300))))
    with patch('operators.output.ImageDraw.Draw', return_value=drawing):
        _annotate(frames.items[0], None, regions, None, None, None, {}, evidence)
    assert sum(call.args[0] == (40, 90, 80, 180) for call in drawing.rectangle.call_args_list) == 15
    assert sum(call.args[1] == 'vehicle' for call in drawing.text.call_args_list) <= 2


def test_compiler_registers_and_connects_count_and_event_result_media_explicitly():
    report = compile_document(traffic_draft(2))
    assert report.status == "compiled", report.issues
    artifact = report.artifact
    nodes = {node.id: node for node in artifact.spec.nodes}
    counts = [node for node in nodes.values() if node.op == "measure.region_count@1.2"]
    assert len(counts) == 1
    for binding in artifact.output_bindings:
        rendered = nodes[binding["render_node_id"]]
        assert rendered.op == "output.draw@1.1"
        evidence = nodes[rendered.inputs["evidence"][1:]]
        assert evidence.op == "evidence.from_count@1.0"
        assert evidence.inputs["measurements"] == [f"${counts[0].id}"]
        assert evidence.params["mode"] == ("event" if binding["result_kind"] == "events" else "count")
        assert evidence.inputs["objects"] == [counts[0].inputs["objects"]]


def test_direction_event_draw_keeps_only_the_explicit_reference_ancestors():
    data = traffic_draft(2, direction=True)
    data['resources'].append({'key': 'unused', 'name': 'unused', 'resource_type': 'direction',
                              'semantic_role': 'user_defined', 'media_types': ['video'], 'minimum_items': 1})
    report = compile_document(data)
    assert report.status == 'compiled', report.issues
    nodes = {node.id: node for node in report.artifact.spec.nodes}
    binding = next(binding for binding in report.artifact.output_bindings if binding['result_kind'] == 'events')
    draw = nodes[binding['render_node_id']]
    assert draw.op == 'output.draw@1.1'
    references = [nodes[ref[1:]] for ref in draw.inputs['directions']]
    assert len(references) == 1 and references[0].op == 'direction.manual_set@1.0'
    assert {item['key'] for item in references[0].params['directions']} == {'zone_0', 'zone_1'}

"""Actual compiled execution must not turn false logical members into alarms."""
from __future__ import annotations

from copy import deepcopy

import pytest
from PIL import Image

from backend.authoring.compilation import compile_draft, direct_event_count
from backend.authoring.schema import AuthoringDraft
from core.business_capabilities import build_business_capability_registry
from core.context import ExecutionServices, Frame, FrameSet
from core.executor import ExecutionEngine
from core.registry import build_default_registry
from core.schema import SkillNode
from operators import build_default_implementations
from operators.output import _annotate
from tests.test_authoring_traffic_region_matrix import traffic_draft


def detect(key, label, *, role='support'):
    return {'key': key, 'name': label, 'role': role, 'capability_id': 'target.detect', 'parameters': {'targets': [label]}}


def count(key, source, threshold, *, scope='full_frame', group='total'):
    return {'key': key, 'name': key, 'capability_id': 'measure.count',
            'parameters': {'source': f'condition:{source}', 'scope': scope, 'group_by': group, 'operator': '>=', 'threshold': threshold}}


def global_document(conditions, *, logic='OR'):
    return {'display_name': 'Causal annotation', 'media_requirement': 'video',
            'branches': [{'key': 'b', 'name': 'observed', 'media_type': 'video', 'logic': logic,
                          'conditions': conditions, 'time': {'mode': 'continuous', 'duration_seconds': 1, 'identity_scope': 'global'}}],
            'results': [{'key': 'events', 'name': 'event', 'source_ref': 'branch:b', 'result_kind': 'events'},
                        {'key': 'bag_count', 'name': 'bag count', 'source_ref': 'condition:bags', 'result_kind': 'count'}]}


def execute(document, tmp_path, observations=None):
    registry = build_default_registry()
    report = compile_draft(AuthoringDraft.model_validate(document), registry, build_business_capability_registry(registry))
    assert report.status == 'compiled', report.issues
    artifact = report.artifact
    frames = FrameSet([Frame(Image.new('RGB', (400, 300)), (400, 300), i, float(i)) for i in range(2)], source_kind='video', source_fps=1)

    class Controlled:
        calls = 0
        def detect(self, image, phrases, **kwargs):
            self.calls += 1
            assert len(phrases) == len(set(phrases))
            rows = observations if observations is not None else {'vehicle': [(0.1, .3, .2, .6)], 'bag': [(.3, .3, .4, .6)], 'person': [(.6, .3, .7, .6)]}
            return [{'phrase': phrase, 'bbox': box} for phrase in phrases for box in rows.get(phrase, [])]

    captured = {}
    def draw(inputs, params, services, node_id):
        captured[node_id] = {'inputs': inputs, 'params': params, 'images': [
            _annotate(frame, inputs.get('objects'), inputs.get('regions'), inputs.get('directions'),
                      inputs.get('measurements'), inputs.get('events'), params, inputs.get('evidence'))
            for frame in frames.items]}
        return None

    implementations = build_default_implementations()
    implementations.update({'media.video@1.0': lambda *_: frames, 'media.video_bound@1.0': lambda *_: frames,
                            'video.sample@1.1': lambda inputs, *_: inputs['video'], 'output.draw@1.1': draw, 'output.draw@1.0': draw})
    detector = Controlled()
    result = ExecutionEngine(registry, implementations, ExecutionServices(detector, tmp_path, {'sample_timeline': [(0, 0.), (1, 1.)]})).execute(artifact.spec, None)
    assert detector.calls == 2
    return artifact, result, captured


def test_regional_or_does_not_paint_false_bag_count_as_event_evidence(tmp_path):
    data = traffic_draft(1)
    branch = data['branches'][0]
    branch['logic'] = 'OR'
    branch['conditions'][1]['parameters']['threshold'] = 1
    branch['conditions'].extend([detect('bag_source', 'bag'), count('bags', 'bag_source', 2, scope='resource:zones', group='region')])
    data['results'].append({'key': 'bag_count', 'name': 'bag count', 'source_ref': 'condition:bags', 'result_kind': 'count'})
    artifact, result, media = execute(data, tmp_path)
    event_binding = next(binding for binding in artifact.output_bindings if binding['result_kind'] == 'events')
    assert len(result.values[event_binding['node_id']].items) == 1
    assert '逐目标的告警归属' in event_binding['annotation_note']
    drawn = media[event_binding['render_node_id']]
    assert 'evidence' not in drawn['inputs'] and 'objects' not in drawn['inputs'] and 'measurements' not in drawn['inputs']
    assert drawn['images'][1].getpixel((120, 90)) == (0, 0, 0)  # bag remains unclaimed
    assert drawn['images'][1].getpixel((0, 150)) == (255, 165, 0)  # actual event region still visible
    bag_binding = next(binding for binding in artifact.output_bindings if binding['key'] == 'bag_count')
    assert [sample.value for sample in result.values[bag_binding['node_id']].items] == [1, 1]
    assert media[bag_binding['render_node_id']]['images'][1].getpixel((120, 90)) == (255, 0, 0)


def test_single_false_count_or_noncount_true_cannot_borrow_copied_count_metadata(tmp_path):
    data = global_document([detect('bag_source', 'bag'), count('bags', 'bag_source', 2), detect('person', 'person', role='predicate')])
    artifact, result, media = execute(data, tmp_path)
    binding = next(binding for binding in artifact.output_bindings if binding['key'] == 'events')
    assert result.values[binding['node_id']].items
    assert 'evidence' not in media[binding['render_node_id']]['inputs']
    assert binding['annotation_note']
    assert media[binding['render_node_id']]['images'][1].getpixel((120, 90)) == (0, 0, 0)


def test_nested_not_keeps_business_truth_without_inventing_alarm_contribution(tmp_path):
    condition = count('bags', 'bag_source', 1)
    nested = {'key': 'outer', 'name': 'double not', 'operator': 'NOT', 'children': [
        {'key': 'inner', 'name': 'not', 'operator': 'NOT', 'children': [condition]}]}
    data = global_document([detect('bag_source', 'bag'), nested], logic='AND')
    artifact, result, media = execute(data, tmp_path)
    binding = next(binding for binding in artifact.output_bindings if binding['key'] == 'events')
    assert result.values[binding['node_id']].items
    assert 'evidence' not in media[binding['render_node_id']]['inputs']


def test_event_join_is_not_a_transparent_count_proof(tmp_path):
    data = global_document([detect('bag_source', 'bag'), count('bags', 'bag_source', 2)], logic='AND')
    second = deepcopy(data['branches'][0])
    second.update(key='other', name='vehicle branch', conditions=[detect('vehicle_source', 'vehicle'), count('vehicles', 'vehicle_source', 1)])
    data['branches'].append(second)
    data['final_decision'] = {'name': 'combined', 'decision_type': 'event_decision', 'combination': 'OR', 'source_refs': ['branch:b', 'branch:other']}
    data['results'][0]['source_ref'] = 'final:primary'
    artifact, result, media = execute(data, tmp_path)
    binding = next(binding for binding in artifact.output_bindings if binding['key'] == 'events')
    assert result.values[binding['node_id']].items
    assert 'evidence' not in media[binding['render_node_id']]['inputs']


def test_direct_zero_count_retains_truth_and_numeric_evidence_but_no_target_boxes(tmp_path):
    condition = count('bags', 'bag_source', 0)
    condition['parameters']['operator'] = '=='
    data = global_document([detect('bag_source', 'bag'), condition], logic='AND')
    artifact, result, media = execute(data, tmp_path, observations={})
    binding = next(binding for binding in artifact.output_bindings if binding['key'] == 'events')
    assert result.values[binding['node_id']].items
    evidence = media[binding['render_node_id']]['inputs']['evidence']
    assert 'annotation_note' not in binding
    assert all(item.evidence_type == 'count' and item.value == 0 for item in evidence.items)
    assert media[binding['render_node_id']]['images'][1].getpixel((120, 90)) == (0, 0, 0)


@pytest.mark.parametrize('operator,port', [('logic.any@1.0', 'conditions'), ('logic.all@1.0', 'conditions'),
    ('logic.not@1.0', 'condition'), ('reduce.quantify@1.0', 'conditions'), ('temporal.join@1.0', 'events'),
    ('reduce.statistic@1.0', 'values')])
def test_only_whitelisted_transparency_can_resolve_count_proof(operator, port):
    count_node = SkillNode(id='count', op='measure.count@1.1', inputs={'objects': '$objects'})
    compare = SkillNode(id='compare', op='logic.compare@1.0', inputs={'left': '$count'}, params={'operator': '>=', 'value': 1})
    inserted = SkillNode(id='unsafe', op=operator, inputs={port: '$compare'})
    event = SkillNode(id='event', op='temporal.qualify@1.1', inputs={'condition': '$unsafe'})
    assert direct_event_count('event', {node.id: node for node in [count_node, compare, inserted, event]}) is None

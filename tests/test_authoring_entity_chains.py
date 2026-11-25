"""Declared generic entity results remain composable with object consumers."""
from __future__ import annotations

from copy import deepcopy

import pytest

from backend.authoring.compilation import ImageLowerer, LoweringBlocked, Value
from backend.authoring.schema import AuthoringCondition
from tests.test_authoring_capabilities_expanded import atom, detector, execute, lower
from tests.test_authoring_compilation import compile_document, draft
from core.context import ConditionSet, EventSet, ObjectSet, ScalarSet, Track, TrackSet, VisualObject
from operators.objects import objects_from_entities


def relation_inputs():
    return [
        detector("container", "container"),
        detector("material", "material"),
        atom("associated", "spatial.association", subject="condition:container", object="condition:material", relation="contains", threshold=70),
    ]


def consumer(capability, source="condition:associated", key="result"):
    params = {"source": source}
    if capability == "target.filter_class":
        params.update(labels=["container"], mode="include")
    elif capability == "spatial.membership":
        params.update(scope="full_frame", inside=True)
    elif capability == "measure.count":
        params.update(scope="full_frame", group_by="total", operator=">=", threshold=1)
    return atom(key, capability, **params)


@pytest.mark.parametrize("capability", ["target.filter_class", "spatial.membership", "measure.count"])
def test_relation_result_compiles_and_executes_as_downstream_source(tmp_path, capability):
    conditions = [*relation_inputs(), consumer(capability)]
    data = draft()
    data["branches"][0]["conditions"] = conditions
    data["results"][0].update(source_ref="condition:result", result_kind="value" if capability == "measure.count" else "entities")
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert data == before and report.models_called is False
    instance, value = lower(conditions, "result")
    upstream = instance.sources["condition:associated"]
    assert upstream.output_type == "EntitySet"
    projection = next(node for node in instance.nodes if node.op == "objects.from_entities@1.0")
    assert projection.inputs["entities"] == f"${upstream.node_id}"
    consumer_node = next(node for node in instance.nodes if node.op == {"target.filter_class": "objects.filter_by_label@1.0", "spatial.membership": "objects.filter_by_regions@1.1", "measure.count": "measure.count@1.1"}[capability] and (f"${projection.id}" in node.inputs.values()))
    assert consumer_node.inputs["objects"] == f"${projection.id}"
    boxes = [[0.05, 0.05, 0.45, 0.95], [0.55, 0.05, 0.95, 0.95]]
    output, fake, execution = execute(instance, value, tmp_path, [{"container": boxes, "material": [[0.1, 0.2, 0.3, 0.6]]}])
    assert len(fake.calls) == 1
    joined = execution.values[upstream.node_id]
    concrete = execution.values[projection.id]
    assert [vars(item) for item in concrete.items] == [vars(item) for item in joined.items]
    if capability == "measure.count":
        assert [item.value for item in output.items] == [1]
    else:
        assert len(output.items) == 1
        assert output.items[0].id == joined.items[0].id
        assert output.items[0].label == "container" and list(output.items[0].bbox) == boxes[0]


def test_relation_filter_membership_count_compose_without_repeated_projection(tmp_path):
    conditions = [*relation_inputs(), consumer("target.filter_class", key="class"), consumer("spatial.membership", "condition:class", "within"), consumer("measure.count", "condition:within", "count")]
    instance, value = lower(conditions, "count")
    output, fake, execution = execute(instance, value, tmp_path, [{"container": [[0.05, 0.05, 0.45, 0.95]], "material": [[0.1, 0.2, 0.3, 0.6]]}])
    assert [item.value for item in output.items] == [1]
    assert len(fake.calls) == 1
    assert not any(node.op == "objects.merge@1.0" for node in instance.nodes)
    assert sum(node.op == "objects.from_entities@1.0" for node in instance.nodes) == 1
    raw = execution.values[instance.sources["condition:container"].node_id].items
    filtered = execution.values[instance.sources["condition:within"].node_id].items
    assert [item.id for item in filtered] == [item.id for item in raw]


@pytest.mark.parametrize("source_type", ["ConditionSet", "ScalarSet", "TrackSet"])
@pytest.mark.parametrize("capability", ["target.filter_class", "spatial.membership", "measure.count"])
def test_non_object_sources_are_not_disguised_as_detection_boxes(source_type, capability):
    instance, _ = lower([detector("container", "container")], "container")
    instance.sources["condition:invalid"] = Value("non_object_source", source_type)
    condition = AuthoringCondition.model_validate(consumer(capability, "condition:invalid"))
    before = len(instance.nodes)
    with pytest.raises(LoweringBlocked, match="不会把数值、条件或轨迹当成检测框"):
        ImageLowerer.atom(instance, condition, "condition:result")
    assert len(instance.nodes) == before


def test_registered_entity_adapter_only_materializes_existing_samples_without_losing_identity():
    items = [VisualObject("sample_a", "container", "container", (0.1, 0.1, 0.4, 0.9), 0, 0.0, "detector", track_id="same_track", source_entity_id="stable_subject"), VisualObject("sample_b", "container", "container", (0.2, 0.1, 0.5, 0.9), 1, 1.0, "detector", track_id="same_track", source_entity_id="stable_subject")]
    tracks = TrackSet([Track("same_track", "container", items)])
    for source in (ObjectSet(items), tracks):
        output = objects_from_entities({"entities": source}, {}, None, "adapter")
        assert isinstance(output, ObjectSet)
        assert [vars(item) for item in output.items] == [vars(item) for item in items]
        output.items[0].label = "modified downstream"
        assert items[0].label == "container"
    assert objects_from_entities({"entities": ObjectSet([])}, {}, None, "adapter").items == []


@pytest.mark.parametrize("source", [ConditionSet([]), ScalarSet([]), EventSet([]), ObjectSet([object()])])
def test_registered_entity_adapter_rejects_non_visual_values(source):
    with pytest.raises(TypeError):
        objects_from_entities({"entities": source}, {}, None, "adapter")

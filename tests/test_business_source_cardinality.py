"""LLM shape normalization follows Manifest source cardinality, not field names."""
from __future__ import annotations

from copy import deepcopy

import pytest

from core.business_capabilities import BusinessParameterDefinition, build_business_capability_registry
from core.business_rule_draft import BusinessDraftError, _normalize_llm_parameter
from core.registry import build_default_registry


def parameter(editor="source_select", default=None, field="custom_evidence", **extra):
    return BusinessParameterDefinition(parameter_id=field, label="证据来源", editor=editor, help="选择显式来源。", default=default, **extra)


@pytest.mark.parametrize("field", ["sources", "attributes", "custom_evidence", "operator"])
@pytest.mark.parametrize("value,expected", [
    ([], []),
    (["condition:a"], ["condition:a"]),
    (["condition:a", "condition:b"], ["condition:a", "condition:b"]),
    ("condition:a", ["condition:a"]),
])
def test_manifest_list_default_preserves_multiple_source_shape(field, value, expected):
    original = deepcopy(value)
    assert _normalize_llm_parameter(parameter(default=[], field=field), value) == expected
    assert value == original


@pytest.mark.parametrize("capability,field", [("target.merge", "sources"), ("subject.same_attributes", "attributes")])
def test_current_registered_multi_source_parameters_preserve_every_reference(capability, field):
    catalog = build_business_capability_registry(build_default_registry())
    definition = next(item for item in catalog.require(capability).parameters if item.parameter_id == field)
    assert definition.editor == "source_select" and isinstance(definition.default, list)
    refs = ["condition:a", "condition:b", "condition:c"]
    assert _normalize_llm_parameter(definition, refs) == refs


@pytest.mark.parametrize("editor,default", [("source_select", None), ("scene_resource_select", None), ("direction_resource_select", None), ("scene_resource_select", []), ("direction_resource_select", [])])
def test_single_and_scene_selectors_still_unwrap_only_one_source(editor, default):
    definition = parameter(editor=editor, default=default)
    assert _normalize_llm_parameter(definition, ["condition:a"]) == "condition:a"
    assert _normalize_llm_parameter(definition, "condition:a") == "condition:a"
    for value in ([], ["condition:a", "condition:b"]):
        with pytest.raises(BusinessDraftError, match="只能引用一个来源"):
            _normalize_llm_parameter(definition, value)


@pytest.mark.parametrize("value", [
    ["condition:a", None], ["condition:a", True], ["condition:a", 3],
    ["condition:a", {}], [["condition:a"]], [""], ["  "], 4, {},
])
def test_multi_source_selector_rejects_mixed_or_nested_non_reference_values(value):
    with pytest.raises(BusinessDraftError, match="非空来源名称组成的列表"):
        _normalize_llm_parameter(parameter(default=[]), value)


def test_source_normalization_does_not_invent_split_deduplicate_or_resolve_references():
    refs = ["condition:a", "condition:a", "not_a_resolved_reference"]
    assert _normalize_llm_parameter(parameter(default=[]), refs) == refs
    assert _normalize_llm_parameter(parameter(default=[]), "condition:a, condition:b") == ["condition:a, condition:b"]
    assert _normalize_llm_parameter(parameter(default=[]), None) is None
    assert _normalize_llm_parameter(parameter(default=None), None) is None


def test_multi_source_selector_still_honors_declared_choices_without_scalar_aliasing():
    definition = parameter(default=[], choices=["condition:a", "condition:b"])
    assert _normalize_llm_parameter(definition, ["condition:a", "condition:b"]) == ["condition:a", "condition:b"]
    with pytest.raises(BusinessDraftError, match="收到不支持的值"):
        _normalize_llm_parameter(definition, ["condition:a", "condition:c"])

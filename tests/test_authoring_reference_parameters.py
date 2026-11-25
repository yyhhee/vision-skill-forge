"""Reference-valued parameters must share graph validation and manual UI types."""
from backend.authoring.schema import AuthoringDraft
from backend.authoring.validation import validate_draft
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry
from tests.test_authoring_compilation import draft


def test_same_subject_evidence_uses_typed_multi_source_not_a_technical_text_field():
    catalog = build_business_capability_registry(build_default_registry())
    evidence = next(p for p in catalog.require("subject.same_attributes").parameters if p.parameter_id == "attributes")
    assert evidence.editor == "source_select" and evidence.default == []
    data = draft()
    data["branches"][0]["conditions"].append({"key": "verify", "name": "同主体证据", "capability_id": "subject.same_attributes", "parameters": {"subject": "condition:d", "attributes": ["condition:missing"]}})
    issues = validate_draft(AuthoringDraft.model_validate(data), catalog).issues
    assert any(issue.code == "invalid_source" and issue.target == "verify" and issue.path == "parameters.attributes" for issue in issues)


def test_evidence_source_cannot_reference_itself():
    catalog = build_business_capability_registry(build_default_registry())
    data = draft()
    data["branches"][0]["conditions"].append({"key": "verify", "name": "同主体证据", "capability_id": "subject.same_attributes", "parameters": {"subject": "condition:d", "attributes": ["condition:verify"]}})
    issues = validate_draft(AuthoringDraft.model_validate(data), catalog).issues
    assert any(issue.code == "invalid_source" and issue.target == "verify" for issue in issues)


def test_manifest_parameter_presentation_is_declared_without_poisoning_shared_defaults():
    catalog = build_business_capability_registry(build_default_registry())
    params = {p.parameter_id: p for p in catalog.require("attribute.geometry").parameters}
    assert params["threshold"].active_when == {"dimension": ["aspect_ratio"]}
    assert params["value"].choices_by_parameter["dimension"]["size"] == ["small", "medium", "large"]
    count = {p.parameter_id: p for p in catalog.require("measure.count").parameters}
    assert count["threshold"].active_when == {}
    assert "track_set" in catalog.require("state.current").accepted_source_types

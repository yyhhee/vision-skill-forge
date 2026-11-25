"""Only real scene dependencies bind execution; no case-specific repair."""
from __future__ import annotations

from copy import deepcopy

import pytest

from backend.authoring.resource_dependencies import collect_resource_dependencies
from backend.authoring.schema import AuthoringDraft
from backend.authoring.validation import validate_draft
from core.business_capabilities import BusinessCapabilityRegistry, build_business_capability_registry
from core.registry import build_default_registry
from tests.test_authoring_compilation import compile_document, draft
from tests.test_authoring_regions import region_draft


def catalog():
    return build_business_capability_registry(build_default_registry())


def full_frame(media="image"):
    data = draft()
    scene_data = region_draft()
    data.update(media_requirement=media, resources=scene_data["resources"], scene_profiles=scene_data["scene_profiles"])
    data["branches"][0]["media_type"] = media
    data["branches"][0]["conditions"][0]["parameters"]["targets"] = ["smoke", "fire"]
    data["resources"][0]["media_types"] = [media]
    collection = data["scene_profiles"][0]["collections"][0]
    blank = deepcopy(collection["items"][0])
    blank.update(resource_id="unfinished", geometry={"coordinate_space": "normalized", "points": []})
    collection["items"].append(blank)
    collection["completed"] = False
    return data


def video_region():
    data = region_draft()
    data["media_requirement"] = "video"
    data["branches"][0]["media_type"] = "video"
    data["resources"][0]["media_types"] = ["video"]
    data["scene_profiles"][0]["source_video"] = {
        "video_id": "video_" + "a" * 32, "sha256": "e" * 64,
        "width": 40, "height": 30, "fps": 1, "frame_count": 3,
        "duration": 3, "bytes": 100,
    }
    return data


@pytest.mark.parametrize("media", ["image", "video"])
def test_unused_incomplete_inventory_does_not_bind_full_frame_input(media):
    data = full_frame(media)
    snapshot = deepcopy(data)
    document = AuthoringDraft.model_validate(data)
    assert validate_draft(document, catalog()).draft_valid
    assert collect_resource_dependencies(document, catalog()) == set()
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert report.artifact is not None
    assert not any(node.op in {"media.image_bound@1.0", "media.video_bound@1.0", "region.manual_set@1.0"} for node in report.artifact.spec.nodes)
    assert data == snapshot and report.artifact.draft_snapshot == document


@pytest.mark.parametrize("media", ["image", "video"])
def test_selecting_resource_blocks_until_every_instance_is_finished(media):
    data = full_frame(media)
    data["branches"][0]["conditions"].append({
        "key": "inside", "name": "区域内", "capability_id": "spatial.membership",
        "parameters": {"source": "condition:d", "scope": "resource:zones"},
    })
    data["branches"][0]["conditions"][0]["role"] = "support"
    data["results"][0]["source_ref"] = "condition:inside"
    document = AuthoringDraft.model_validate(data)
    check = validate_draft(document, catalog())
    assert not check.draft_valid
    assert {issue.code for issue in check.issues} >= {"scene_geometry", "resource_unfinished"}
    geometry = next(issue for issue in check.issues if issue.code == "scene_geometry")
    assert geometry.target == "zones" and "检查区域”的第3块区域尚未绘制" in geometry.message
    assert compile_document(data).status == "blocked"
    # Marking the collection done cannot make an empty instance executable.
    data["scene_profiles"][0]["collections"][0]["completed"] = True
    assert compile_document(data).status == "blocked"
    data["scene_profiles"][0]["collections"][0]["items"][-1]["geometry"] = deepcopy(
        data["scene_profiles"][0]["collections"][0]["items"][0]["geometry"]
    )
    if media == "video":
        data["scene_profiles"][0]["source_video"] = video_region()["scene_profiles"][0]["source_video"]
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert report.artifact is not None
    assert any(node.op == f"media.{media}_bound@1.0" for node in report.artifact.spec.nodes)


def test_unused_scene_and_collection_bad_geometry_do_not_poison_selected_scene():
    data = region_draft()
    old = deepcopy(data["scene_profiles"][0])
    old["scene_profile_id"] = "old"
    old["media_fingerprint"] = None
    old["collections"][0]["completed"] = True
    for item in old["collections"][0]["items"]:
        item["resource_id"] += "_old"
        item["geometry"]["points"] = [[2, 2]]
    data["scene_profiles"].append(old)
    data["active_scene_profile_id"] = "s"
    spare = deepcopy(data["resources"][0])
    spare["key"] = "spare"
    data["resources"].append(spare)
    data["scene_profiles"][0]["collections"].append({"requirement_id": "spare", "completed": True, "items": [{
        "resource_id": "bad_unused", "resource_type": "region", "display_name": "草稿",
        "semantic_role": "user_defined", "geometry": {"points": [[3, 5]]},
    }]})
    before = deepcopy(data)
    assert validate_draft(AuthoringDraft.model_validate(data), catalog()).draft_valid
    assert compile_document(data).status == "compiled"
    assert data == before
    data["active_scene_profile_id"] = "old"
    assert compile_document(data).status == "blocked"


def test_no_scene_selection_needed_without_dependencies_but_unknown_active_id_is_error():
    data = full_frame()
    old = deepcopy(data["scene_profiles"][0])
    old["scene_profile_id"] = "old"
    for item in old["collections"][0]["items"]:
        item["resource_id"] += "_old"
    data["scene_profiles"].append(old)
    assert compile_document(data).status == "compiled"
    data["active_scene_profile_id"] = "missing"
    assert not validate_draft(AuthoringDraft.model_validate(data), catalog()).draft_valid
    assert compile_document(data).status == "blocked"


@pytest.mark.parametrize("mutation,code", [
    (lambda d: d["resources"].append(deepcopy(d["resources"][0])), "duplicate_id"),
    (lambda d: d["scene_profiles"].append(deepcopy(d["scene_profiles"][0])), "duplicate_scene"),
    (lambda d: d["scene_profiles"][0]["collections"].append(deepcopy(d["scene_profiles"][0]["collections"][0])), "scene_requirement"),
    (lambda d: d["scene_profiles"][0]["collections"][0]["items"].append(deepcopy(d["scene_profiles"][0]["collections"][0]["items"][0])), "duplicate_scene_instance"),
    (lambda d: d["scene_profiles"][0]["collections"][0].update(requirement_id="unknown"), "scene_requirement"),
    (lambda d: d["resources"][0].update(paired_region_key="unknown"), "resource_pair"),
])
def test_unused_inventory_still_checks_global_identity_and_reference_integrity(mutation, code):
    data = full_frame()
    mutation(data)
    check = validate_draft(AuthoringDraft.model_validate(data), catalog())
    assert not check.draft_valid
    assert code in {issue.code for issue in check.issues}
    assert compile_document(data).status == "blocked"


def test_display_text_and_model_phrases_never_create_scene_dependencies():
    data = full_frame()
    data.update(description="resource:zones", source_type="natural_language", generation={
        "generation_id": "generation_" + "a" * 32, "original_instruction": "resource:zones",
        "model": "test", "prompt_version": "test",
        "registry_hash": "a" * 64, "response_hash": "b" * 64,
        "generated_document_hash": "c" * 64, "generated_at": "2026-10-29T00:00:00Z",
    })
    data["branches"][0]["conditions"][0].update(name="resource:zones", parameters={"targets": ["resource:zones"], "phrases": "resource:zones"})
    assert collect_resource_dependencies(AuthoringDraft.model_validate(data), catalog()) == set()
    assert compile_document(data).status == "compiled"


def test_plugin_resource_field_and_manifest_default_are_collected_without_capability_special_cases():
    registry = build_default_registry()
    definition = catalog().require("spatial.membership").model_copy(deep=True)
    definition.capability_id = "plugin.custom"
    selector = next(parameter for parameter in definition.parameters if parameter.editor == "scene_resource_select")
    selector.parameter_id = "custom_resource_field"
    selector.default = "resource:zones"
    plugins = BusinessCapabilityRegistry([definition], registry)
    data = full_frame()
    data["branches"][0]["conditions"] = [{"key": "plugin_condition", "name": "插件", "capability_id": "plugin.custom", "parameters": {}}]
    assert collect_resource_dependencies(AuthoringDraft.model_validate(data), plugins) == {"zones"}


def test_nested_support_conditions_also_bind_their_resource_dependencies():
    data = full_frame()
    data["branches"][0]["conditions"][0]["role"] = "support"
    data["branches"][0]["conditions"].append({"key": "group", "name": "嵌套条件", "operator": "AND", "children": [
        {"key": "inside", "name": "准备区域", "role": "support", "capability_id": "spatial.membership", "parameters": {"source": "condition:d", "scope": "resource:zones"}},
        {"key": "first", "name": "一", "capability_id": "target.detect", "parameters": {"targets": ["one"]}},
        {"key": "second", "name": "二", "capability_id": "target.detect", "parameters": {"targets": ["two"]}},
    ]})
    assert collect_resource_dependencies(AuthoringDraft.model_validate(data), catalog()) == {"zones"}
    assert compile_document(data).status == "blocked"


@pytest.mark.parametrize("location", ["condition", "branch", "pattern"])
def test_region_identity_is_a_real_dependency_even_without_spatial_filter(location):
    data = full_frame("video")
    if location == "pattern":
        data["patterns"] = [{"key": "p", "name": "关联", "mode": "any", "branch_keys": ["b"],
                             "correlation_scope": "region", "correlation_source_ref": "resource:zones"}]
    else:
        owner = data["branches"][0] if location == "branch" else data["branches"][0]["conditions"][0]
        owner["time"] = {"mode": "continuous", "duration_seconds": 1, "identity_scope": "region", "identity_source_ref": "resource:zones"}
    document = AuthoringDraft.model_validate(data)
    assert collect_resource_dependencies(document, catalog()) == {"zones"}
    assert "resource_unfinished" in {issue.code for issue in validate_draft(document, catalog()).issues}
    assert compile_document(data).status == "blocked"
    # A missing declaration must remain a business reference error.
    data["resources"] = []
    data["scene_profiles"] = []
    codes = {issue.code for issue in validate_draft(AuthoringDraft.model_validate(data), catalog()).issues}
    assert ("pattern_identity" if location == "pattern" else "time_identity") in codes


def direction_document():
    data = video_region()
    # Direction ownership is unambiguous; counting fixtures intentionally use
    # overlapping zones, which must not leak into this direction contract.
    for item in data["scene_profiles"][0]["collections"][0]["items"]:
        lo, hi = (0, .5) if item["resource_id"] == "left" else (.5, 1)
        item["geometry"]["points"] = [[lo, 0], [hi, 0], [hi, 1], [lo, 1]]
    data["resources"].append({"key": "arrows", "name": "方向", "resource_type": "direction", "semantic_role": "user_defined", "media_types": ["video"], "paired_region_key": "zones"})
    data["scene_profiles"][0]["collections"].append({
        "requirement_id": "arrows", "completed": True, "items": [{
            "resource_id": "arrow_" + key, "resource_type": "direction", "display_name": key,
            "semantic_role": "user_defined", "paired_resource_id": key,
            "geometry": {"coordinate_space": "normalized", "source_width": 40, "source_height": 30, "points": [[0.1, 0.5], [0.8, 0.5]]},
        } for key in ("left", "right")],
    })
    data["branches"][0]["conditions"] = [
        {"key": "d", "name": "检测", "capability_id": "target.detect", "parameters": {"targets": ["target"]}, "role": "support"},
        {"key": "track", "name": "轨迹", "capability_id": "motion.track", "parameters": {"source": "condition:d"}, "role": "support"},
        {"key": "heading", "name": "方向", "capability_id": "motion.direction", "parameters": {"source": "condition:track", "reference": "resource:arrows"}},
    ]
    data["results"] = [{"key": "decision", "name": "方向判断", "source_ref": "condition:heading", "result_kind": "boolean"}]
    return data


def test_direction_pairing_adds_region_dependency_but_never_guesses_regional_scope():
    data = direction_document()
    assert collect_resource_dependencies(AuthoringDraft.model_validate(data), catalog()) == {"arrows", "zones"}
    assert compile_document(data).status == "blocked"  # Two references are not one global direction.
    data["branches"][0]["conditions"][-1]["parameters"]["scope"] = "resource:zones"
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert report.artifact is not None
    directions = next(node for node in report.artifact.spec.nodes if node.op == "direction.manual_set@1.0")
    assert {item["key"] for item in directions.params["directions"]} == {"left", "right"}


@pytest.mark.parametrize("mutation", [
    lambda d: d["scene_profiles"][0]["collections"][0].update(completed=False),
    lambda d: d["scene_profiles"][0]["collections"][0]["items"][0]["geometry"].update(points=[]),
    lambda d: d["scene_profiles"][0]["collections"][1]["items"][0].update(paired_resource_id=None),
    lambda d: d["scene_profiles"][0]["collections"][1]["items"][0].update(paired_resource_id="missing"),
    lambda d: d["scene_profiles"][0]["collections"][1]["items"][1].update(paired_resource_id="left"),
    lambda d: d["scene_profiles"][0]["collections"][1]["items"].pop(),
    lambda d: d["scene_profiles"][0]["source_video"].update(width=41),
])
def test_direction_and_transitive_region_are_never_partially_bound(mutation):
    data = direction_document()
    mutation(data)
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert data == before

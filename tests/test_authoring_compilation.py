"""Compile real graphs; no model inference, service credentials or user database."""

from __future__ import annotations

import asyncio
from copy import deepcopy

import httpx
import pytest
from pydantic import ValidationError

from backend.app import create_app
from backend.authoring.compilation import compile_draft
from backend.authoring.schema import AuthoringDraft
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry
from core.schema import VisualSkillSpec
from core.validator import validate_skill


def draft() -> dict:
    return {
        "display_name": "任意目标",
        "branches": [
            {
                "key": "b",
                "name": "目标",
                "media_type": "image",
                "conditions": [
                    {
                        "key": "d",
                        "name": "检测",
                        "capability_id": "target.detect",
                        "parameters": {"targets": ["chair", "sofa"]},
                    }
                ],
            }
        ],
        "results": [
            {
                "key": "o",
                "name": "目标",
                "source_ref": "branch:b",
                "result_kind": "entities",
            }
        ],
    }


def compile_document(data: dict):
    registry = build_default_registry()
    return compile_draft(
        AuthoringDraft.model_validate(data),
        registry,
        build_business_capability_registry(registry),
    )


def test_manual_spec_has_no_fake_instruction_and_survives_core_roundtrip():
    data = draft()
    before = deepcopy(data)
    report = compile_document(data)
    assert data == before
    assert (
        report.status == "compiled" and not report.can_run and not report.models_called
    )
    artifact = report.artifact
    assert artifact is not None
    assert (
        artifact.spec.source_type == "manual"
        and artifact.spec.original_instruction is None
    )
    assert "semantic_ir" not in artifact.model_dump_json()
    assert (
        VisualSkillSpec.model_validate_json(artifact.spec.model_dump_json())
        == artifact.spec
    )
    assert validate_skill(artifact.spec, build_default_registry()) == []
    assert artifact == compile_document(data).artifact
    from core.migration import migrate_v1_spec

    with pytest.raises(ValueError, match="手工原子计划"):
        migrate_v1_spec(artifact.spec)
    changed = deepcopy(data)
    changed["branches"][0]["conditions"][0]["parameters"]["targets"] = ["cat"]
    assert compile_document(changed).document_hash != report.document_hash
    assert compile_document(changed).artifact.plan_hash != artifact.plan_hash
    with pytest.raises(ValidationError):
        VisualSkillSpec.model_validate(
            {**artifact.spec.model_dump(), "source_type": "natural_language"}
        )
    with pytest.raises(ValidationError):
        VisualSkillSpec.model_validate(
            {**artifact.spec.model_dump(), "original_instruction": "invented"}
        )


def test_batched_detection_and_dedup_precede_every_selector():
    data = draft()
    data["branches"].append(
        {
            "key": "b2",
            "name": "第二目标",
            "media_type": "image",
            "conditions": [
                {
                    "key": "d2",
                    "name": "检测",
                    "capability_id": "target.detect",
                    "parameters": {"targets": ["yellow sofa", "white chair", "chair"]},
                }
            ],
        }
    )
    report = compile_document(data)
    assert report.status == "compiled"
    nodes = report.artifact.spec.nodes
    ground = [n for n in nodes if n.op == "rex.ground@1.1"]
    assert len(ground) == 1
    assert [t["label"] for t in ground[0].params["targets"]] == [
        "chair",
        "sofa",
        "yellow sofa",
        "white chair",
    ]
    dedup = next(n for n in nodes if n.op == "objects.deduplicate@1.0")
    assert dedup.params == {
        "metric": "instance",
        "threshold": 0.45,
        "keep": "best_localization",
    }
    assert dedup.inputs == {"objects": "$" + ground[0].id}
    assert all(
        n.inputs == {"objects": "$" + dedup.id}
        for n in nodes
        if n.op == "objects.filter_by_label@1.0"
    )
    assert report.artifact.node_sources[ground[0].id] == ["condition:d", "condition:d2"]


@pytest.mark.parametrize(
    "operator,atomic",
    [
        ("AND", "logic.all@1.0"),
        ("OR", "logic.any@1.0"),
        ("NOT", "logic.not@1.0"),
        ("N_OF_M", "reduce.quantify@1.0"),
    ],
)
def test_nested_logic_lowering_is_explicit_not_last_child(operator, atomic):
    data = draft()
    child = data["branches"][0]["conditions"][0]
    second = deepcopy(child)
    second["key"] = "d2"
    second["parameters"]["targets"] = ["cat"]
    data["branches"][0]["conditions"] = [
        {
            "key": "g",
            "name": "组合",
            "operator": operator,
            "required_count": 1 if operator == "N_OF_M" else None,
            "children": [child] if operator == "NOT" else [child, second],
        }
    ]
    data["results"][0]["result_kind"] = "boolean"
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    output = report.artifact.output_bindings[0]["node_id"]
    assert next(n for n in report.artifact.spec.nodes if n.id == output).op == atomic
    if operator != "NOT":
        assert (
            next(n for n in report.artifact.spec.nodes if n.id == output).params[
                "combine_scope"
            ]
            == "frame_any"
        )
    data["results"][0]["result_kind"] = "entities"
    assert compile_document(data).status == "blocked"


def test_count_has_separate_measurement_and_comparison_and_forward_sources():
    data = draft()
    count = {
        "key": "c",
        "name": "至少3个",
        "capability_id": "measure.count",
        "parameters": {
            "source": "condition:d",
            "operator": ">",
            "threshold": 3,
            "group_by": "category",
        },
    }
    data["branches"][0]["conditions"].insert(0, count)
    data["results"] = [
        {
            "key": "number",
            "name": "数量",
            "source_ref": "condition:c",
            "result_kind": "count",
        },
        {
            "key": "test",
            "name": "判断",
            "source_ref": "condition:c",
            "result_kind": "boolean",
        },
    ]
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    spec = report.artifact.spec
    comparison = next(n for n in spec.nodes if n.op == "logic.compare@1.0")
    number = next(n for n in spec.nodes if n.op == "measure.count@1.1")
    assert number.params["group_by"] == "label"
    assert comparison.params["operator"] == ">" and comparison.params["value"] == 3
    assert [r["node_id"] for r in report.artifact.output_bindings] == [
        number.id,
        comparison.id,
    ]


@pytest.mark.parametrize(
    "change",
    [
        lambda d: d.update(media_requirement="video"),
        lambda d: d["branches"][0].update(
            time={"mode": "continuous", "duration_seconds": 5}
        ),
        lambda d: d["branches"][0]["conditions"][0].update(
            time={
                "mode": "immediate",
                "identity_scope": "object",
                "identity_source_ref": "condition:d",
            }
        ),
        lambda d: d["branches"][0]["conditions"][0].update(
            validity={"mode": "hold", "seconds": 2}
        ),
        lambda d: d["branches"][0]["conditions"][0].update(
            capability_id="attribute.color",
            parameters={"source": "condition:d", "color": "yellow"},
        ),
        lambda d: d.update(trigger_policy={"cooldown_seconds": 12}),
        lambda d: d.update(
            patterns=[
                {"key": "p", "name": "顺序", "mode": "sequence", "branch_keys": ["b"]}
            ]
        ),
        lambda d: d.update(
            scene_profiles=[
                {
                    "scene_profile_id": "s",
                    "display_name": "场景",
                    "collections": [{"requirement_id": "未接入标注", "items": []}],
                }
            ]
        ),
        lambda d: d["branches"][0].update(required_count=1),
        lambda d: d["branches"][0]["conditions"][0].update(required_count=1),
        lambda d: d["branches"][0]["conditions"][0]["parameters"].update(
            phrases="one phrase for two labels"
        ),
        lambda d: d["branches"][0]["conditions"][0]["parameters"].update(
            business_label="统一标签"
        ),
        lambda d: d["branches"][0]["conditions"][0]["parameters"].update(
            targets=[" chair "]
        ),
        lambda d: d["branches"][0]["conditions"][0]["parameters"].update(
            unregistered=True
        ),
        lambda d: d["results"][0].update(source_ref="condition:missing"),
    ],
)
def test_material_fields_are_rejected_not_dropped(change):
    data = draft()
    change(data)
    snapshot = deepcopy(data)
    report = compile_document(data)
    assert data == snapshot
    assert report.status == "blocked" and report.artifact is None and report.issues
    assert not report.can_run and not report.models_called


def test_class_filter_defaults_negation_and_final_decision():
    data = draft()
    data["branches"][0]["conditions"].append(
        {
            "key": "f",
            "name": "排除",
            "capability_id": "target.filter_class",
            "parameters": {
                "source": "condition:d",
                "labels": ["chair"],
                "mode": "exclude",
            },
            "negated": True,
        }
    )
    data["final_decision"] = {
        "name": "告警",
        "decision_type": "event_decision",
        "source_refs": ["branch:b"],
        "combination": "OR",
    }
    data["results"][0].update(
        source_ref="final:primary",
        result_kind="decision",
        evidence_policy="required",
        save_policy="always",
    )
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert any(n.op == "logic.not@1.0" for n in report.artifact.spec.nodes)
    assert report.artifact.output_bindings[0]["evidence_policy"] == "required"
    assert report.artifact.draft_snapshot == AuthoringDraft.model_validate(data)


@pytest.mark.parametrize("policy", ["on_match", "on_change", "never"])
def test_unimplemented_output_save_policy_blocks_before_run_without_rewrite(policy):
    data = draft()
    data["results"][0]["save_policy"] = policy
    snapshot = deepcopy(data)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(i.target == "o" and i.path == "save_policy" for i in report.issues)
    assert data == snapshot


def test_no_evidence_policy_and_output_limit_are_visible_at_compile():
    data = draft()
    data["results"][0]["evidence_policy"] = "none"
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(i.path == "evidence_policy" for i in report.issues)
    data["results"][0]["evidence_policy"] = "optional"
    data["results"] = [{**data["results"][0], "key": f"o{i}"} for i in range(32)]
    assert compile_document(data).status == "compiled"
    data["results"].append({**data["results"][0], "key": "thirtythird"})
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(i.path == "results" for i in report.issues)


@pytest.mark.parametrize(
    "field,value",
    [
        ("phrases", "alpha, beta"),
        ("phrases", "alpha；beta"),
        ("phrases", "alpha\nbeta"),
        ("targets", ["alpha,beta"]),
    ],
)
def test_enumeration_in_one_model_phrase_is_blocked_without_splitting(field, value):
    data = draft()
    data["branches"][0]["conditions"][0]["parameters"][field] = value
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert any(i.path == f"parameters.{field}" for i in report.issues)
    assert data == before


@pytest.mark.parametrize(
    "source,group_by",
    [(["condition:d"], "total"), ("condition:d", None), ("branch:b", "total")],
)
def test_malformed_optional_or_source_cannot_crash_compiler(source, group_by):
    data = draft()
    data["branches"][0]["conditions"].append(
        {
            "key": "c",
            "name": "数量",
            "capability_id": "measure.count",
            "parameters": {"source": source, "group_by": group_by},
        }
    )
    assert compile_document(data).status == "blocked"


def test_compile_api_does_not_write_or_enable_run(tmp_path):
    async def scenario():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(tmp_path)),
            base_url="http://127.0.0.1:6176",
        ) as client:
            before = (await client.get("/api/authoring/skills")).json()
            result = await client.post("/api/authoring/compile", json=draft())
            assert result.status_code == 200, result.text
            assert (
                result.json()["status"] == "compiled"
                and result.json()["can_run"] is False
            )
            assert before == (await client.get("/api/authoring/skills")).json() == []
            assert (await client.post("/api/authoring/run", json={})).status_code == 404
            data = draft()
            data["branches"][0]["conditions"][0]["parameters"][
                "api_key"
            ] = "not-a-secret"
            response = await client.post("/api/authoring/compile", json=data)
            assert response.status_code == 422 and "not-a-secret" not in response.text

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "labels, expected_count, expected_missing",
    [([], 0, True), (["chair"], 1, False), (["chair", "chair"], 1, False)],
)
def test_compiled_graph_executes_zero_count_not_and_dedup_without_a_real_model(
    tmp_path, labels, expected_count, expected_missing
):
    from PIL import Image

    from core.context import ExecutionServices, ObjectSet, VisualObject
    from core.executor import ExecutionEngine
    from operators import build_default_implementations

    data = draft()
    data["branches"][0]["conditions"][0]["parameters"]["targets"] = ["chair"]
    data["branches"][0]["conditions"].extend(
        [
            {
                "key": "not_detect",
                "name": "不存在",
                "operator": "NOT",
                "children": [
                    {
                        "key": "second_detect",
                        "name": "再次选择",
                        "capability_id": "target.detect",
                        "parameters": {"targets": ["chair"]},
                    }
                ],
            },
            {
                "key": "count",
                "name": "数目",
                "capability_id": "measure.count",
                "parameters": {
                    "source": "condition:d",
                    "operator": "==",
                    "threshold": 0,
                },
            },
        ]
    )
    data["results"] = [
        {
            "key": "n",
            "name": "数量",
            "source_ref": "condition:count",
            "result_kind": "count",
        },
        {
            "key": "zero",
            "name": "为零",
            "source_ref": "condition:count",
            "result_kind": "boolean",
        },
        {
            "key": "missing",
            "name": "不存在",
            "source_ref": "condition:not_detect",
            "result_kind": "boolean",
        },
    ]
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    calls = []

    def synthetic_ground(inputs, params, services, node_id):
        calls.append(params["targets"])
        return ObjectSet(
            [
                VisualObject(
                    str(i), label, label, (0.1, 0.1, 0.5, 0.5), 0, 0.0, node_id
                )
                for i, label in enumerate(labels)
            ]
        )

    implementations = build_default_implementations()
    implementations["rex.ground@1.1"] = synthetic_ground
    result = ExecutionEngine(
        build_default_registry(), implementations, ExecutionServices(None, tmp_path)
    ).execute(report.artifact.spec, Image.new("RGB", (32, 32)))
    assert len(calls) == 1
    assert [v.value for v in result.outputs["result_n"].items] == [expected_count]
    assert [v.value for v in result.outputs["result_zero"].items] == [
        expected_count == 0
    ]
    assert [v.value for v in result.outputs["result_missing"].items] == [
        expected_missing
    ]


def test_category_counts_include_declared_absent_categories(tmp_path):
    from PIL import Image

    from core.context import ExecutionServices, ObjectSet
    from core.executor import ExecutionEngine
    from operators import build_default_implementations

    data = draft()
    data["branches"][0]["conditions"].append(
        {
            "key": "count",
            "name": "按类数量",
            "capability_id": "measure.count",
            "parameters": {"source": "condition:d", "group_by": "category"},
        }
    )
    data["results"] = [
        {
            "key": "n",
            "name": "数目",
            "source_ref": "condition:count",
            "result_kind": "count",
        }
    ]
    report = compile_document(data)
    implementations = build_default_implementations()
    implementations["rex.ground@1.1"] = (
        lambda inputs, params, services, node_id: ObjectSet([])
    )
    result = ExecutionEngine(
        build_default_registry(), implementations, ExecutionServices(None, tmp_path)
    ).execute(report.artifact.spec, Image.new("RGB", (16, 16)))
    assert [(v.key, v.value) for v in result.outputs["result_n"].items] == [
        ("chair", 0),
        ("sofa", 0),
    ]

"""Region contracts use real graphs and controlled detections, not model accuracy."""

from __future__ import annotations

import asyncio
import hashlib
from copy import deepcopy
from pathlib import Path

import httpx
import pytest

from backend.app import create_app
from backend.authoring.schema import AuthoringDraft
from core.context import ExecutionServices
from core.executor import ExecutionEngine
from core.registry import build_default_registry
from operators import build_default_implementations
from tests.test_authoring_compilation import compile_document
from tests.test_image_validation import CONNECTION, ControlledDetector, png, settle


def region_draft(image: bytes | None = None) -> dict:
    """Two overlapping zones; no business-specific objects or prompt repairs."""
    return {
        "display_name": "通用图片区域与计数",
        "resources": [
            {
                "key": "zones",
                "name": "检查区域",
                "resource_type": "region",
                "semantic_role": "user_defined",
                "media_types": ["image"],
                "minimum_items": 1,
            }
        ],
        "scene_profiles": [
            {
                "scene_profile_id": "s",
                "display_name": "测试图片",
                "media_fingerprint": hashlib.sha256(image or png()).hexdigest(),
                "collections": [
                    {
                        "requirement_id": "zones",
                        "completed": True,
                        "items": [
                            {
                                "resource_id": "left",
                                "resource_type": "region",
                                "display_name": "左区域",
                                "semantic_role": "user_defined",
                                "geometry": {
                                    "coordinate_space": "normalized",
                                    "points": [[0, 0], [0.6, 0], [0.6, 1], [0, 1]],
                                    "source_width": 40,
                                    "source_height": 30,
                                },
                            },
                            {
                                "resource_id": "right",
                                "resource_type": "region",
                                "display_name": "右区域",
                                "semantic_role": "user_defined",
                                "geometry": {
                                    "coordinate_space": "normalized",
                                    "points": [[0.4, 0], [1, 0], [1, 1], [0.4, 1]],
                                    "source_width": 40,
                                    "source_height": 30,
                                },
                            },
                        ],
                    }
                ],
            }
        ],
        "branches": [
            {
                "key": "b",
                "name": "目标",
                "media_type": "image",
                "conditions": [
                    {
                        "key": "detect",
                        "name": "检测",
                        "capability_id": "target.detect",
                        "parameters": {"targets": ["target"]},
                    },
                    {
                        "key": "region",
                        "name": "区域内目标",
                        "capability_id": "spatial.membership",
                        "parameters": {
                            "source": "condition:detect",
                            "scope": "resource:zones",
                        },
                    },
                    {
                        "key": "count",
                        "name": "各区域至少1个",
                        "capability_id": "measure.count",
                        "parameters": {
                            "source": "condition:region",
                            "scope": "resource:zones",
                            "group_by": "region",
                            "threshold": 1,
                        },
                    },
                ],
            }
        ],
        "results": [
            {
                "key": "objects",
                "name": "区域目标",
                "source_ref": "condition:region",
                "result_kind": "entities",
            },
            {
                "key": "number",
                "name": "各区域数量",
                "source_ref": "condition:count",
                "result_kind": "count",
            },
            {
                "key": "decision",
                "name": "各区域判断",
                "source_ref": "condition:count",
                "result_kind": "boolean",
            },
        ],
    }


def test_bound_region_plan_is_explicit_shared_deterministic_and_nonmutating() -> None:
    data = region_draft()
    before = deepcopy(data)
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert data == before
    assert report.artifact == compile_document(data).artifact
    nodes = report.artifact.spec.nodes
    assert len([n for n in nodes if n.op == "rex.ground@1.1"]) == 1
    bound = next(n for n in nodes if n.op == "media.image_bound@1.0")
    assert bound.params["sha256"] == data["scene_profiles"][0]["media_fingerprint"]
    assert (bound.params["width"], bound.params["height"]) == (40, 30)
    assert len([n for n in nodes if n.op == "region.manual_set@1.0"]) == 1
    assert any(n.op == "objects.filter_by_regions@1.1" for n in nodes)
    assert any(n.op == "measure.region_count@1.2" for n in nodes)


@pytest.mark.parametrize(
    "change",
    [
        lambda d: d["scene_profiles"][0].update(media_fingerprint=None),
        lambda d: d["scene_profiles"][0].update(media_fingerprint="not-a-hash"),
        lambda d: d["scene_profiles"][0]["collections"][0].update(completed=False),
        lambda d: d["scene_profiles"][0]["collections"][0]["items"][0][
            "geometry"
        ].update(source_width=999),
        lambda d: d["scene_profiles"][0]["collections"][0]["items"][0][
            "geometry"
        ].update(points=[[0, 0], [1, 1], [0, 1], [1, 0]]),
        lambda d: d.update(active_scene_profile_id="missing"),
    ],
)
def test_unsafe_or_incomplete_scene_is_blocked_not_repaired(change) -> None:
    data = region_draft()
    change(data)
    snapshot = deepcopy(data)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None
    assert data == snapshot


def test_multiple_scenes_require_explicit_selection() -> None:
    data = region_draft()
    other = deepcopy(data["scene_profiles"][0])
    other["scene_profile_id"] = "s2"
    for item in other["collections"][0]["items"]:
        item["resource_id"] += "_s2"
    data["scene_profiles"].append(other)
    assert compile_document(data).status == "blocked"
    data["active_scene_profile_id"] = "s2"
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    regions = next(
        n for n in report.artifact.spec.nodes if n.op == "region.manual_set@1.0"
    )
    assert [r["id"] for r in regions.params["regions"]] == ["left_s2", "right_s2"]


def test_real_local_api_region_count_and_other_image_block_before_detector(
    tmp_path: Path,
) -> None:
    async def scenario() -> None:
        app = create_app(
            tmp_path, model_connection=CONNECTION, detector_factory=ControlledDetector
        )
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as c:
            doc = AuthoringDraft.model_validate(region_draft())
            saved = (
                await c.post(
                    "/api/authoring/skills/from-draft",
                    json={
                        "creation_id": "a" * 32,
                        "document": doc.model_dump(mode="json"),
                    },
                )
            ).json()
            report = (
                await c.post("/api/authoring/compile", json=saved["document"])
            ).json()
            assert report["status"] == "compiled", report["issues"]
            wrong = (
                await c.post(
                    "/api/authoring/media",
                    content=png(41, 30),
                    headers={"Content-Type": "image/png"},
                )
            ).json()
            payload = {
                "skill_id": saved["skill_id"],
                "expected_revision": saved["revision"],
                "document_hash": report["document_hash"],
                "media_id": wrong["media_id"],
                "request_id": "b" * 32,
            }
            before = ControlledDetector.calls_total
            blocked = await c.post("/api/authoring/image-runs", json=payload)
            assert blocked.status_code == 422
            assert ControlledDetector.calls_total == before
            assert (
                await c.get(f"/api/authoring/image-runs?skill_id={saved['skill_id']}")
            ).json() == []
            media = (
                await c.post(
                    "/api/authoring/media",
                    content=png(),
                    headers={"Content-Type": "image/png"},
                )
            ).json()
            payload.update(media_id=media["media_id"], request_id="c" * 32)
            run = await c.post("/api/authoring/image-runs", json=payload)
            assert run.status_code == 202
            await settle(app)
            record = (
                await c.get("/api/authoring/image-runs/" + run.json()["run_id"])
            ).json()
            assert record["status"] == "succeeded", record["error"]
            assert record["model_calls"] == 1
            assert {v["key"]: v["value"] for v in record["results"][1]["items"]} == {
                "left": 1,
                "right": 0,
            }
            assert {v["key"]: v["value"] for v in record["results"][2]["items"]} == {
                "left": True,
                "right": False,
            }

    asyncio.run(scenario())


@pytest.mark.parametrize("group", ["total", "category"])
def test_region_union_count_does_not_double_count_overlapping_zones(
    tmp_path: Path, group: str
) -> None:
    data = region_draft()
    data["branches"][0]["conditions"][2]["parameters"]["group_by"] = group
    report = compile_document(data)
    assert report.status == "compiled", report.issues

    class CenterDetector:
        def detect(self, image, phrases, **kwargs):
            return [{"phrase": phrases[0], "bbox": [0.45, 0.4, 0.55, 0.6]}]

    image = tmp_path / "original.png"
    image.write_bytes(png())
    artifact = report.artifact
    result = ExecutionEngine(
        build_default_registry(),
        build_default_implementations(),
        ExecutionServices(CenterDetector(), tmp_path / "result"),
    ).execute(artifact.spec, image)
    number = result.values[artifact.output_bindings[1]["node_id"]]
    assert len(number.items) == 1 and number.items[0].value == 1


def test_full_frame_region_outside_can_report_explicit_zero(tmp_path: Path) -> None:
    data = region_draft()
    data["resources"] = []
    data["scene_profiles"] = []
    data["branches"][0]["conditions"][1]["parameters"].update(
        scope="full_frame", inside=False
    )
    data["branches"][0]["conditions"][2]["parameters"].update(
        scope="full_frame", group_by="total"
    )
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    image = tmp_path / "original.png"
    image.write_bytes(png())
    artifact = report.artifact
    result = ExecutionEngine(
        build_default_registry(),
        build_default_implementations(),
        ExecutionServices(ControlledDetector(CONNECTION), tmp_path / "result"),
    ).execute(artifact.spec, image)
    assert result.values[artifact.output_bindings[0]["node_id"]].items == []
    assert result.values[artifact.output_bindings[1]["node_id"]].items[0].value == 0


@pytest.mark.parametrize(
    ("chain_logic", "center", "expected"),
    [("AND", 0.8, False), ("AND", 0.3, True), ("OR", 0.8, True)],
)
def test_complete_or_chains_keep_filters_and_manual_logic_without_repair(
    tmp_path: Path, chain_logic: str, center: float, expected: bool
) -> None:
    """OR combines complete chains; deliberately broad manual OR stays broad."""
    data = region_draft()
    data["scene_profiles"][0]["collections"][0]["items"] = data["scene_profiles"][0][
        "collections"
    ][0]["items"][:1]
    branch = data["branches"][0]
    branch["logic"] = "OR"
    branch["conditions"] = []
    for label in ("alpha", "beta"):
        branch["conditions"].append(
            {
                "key": f"chain_{label}",
                "name": f"约束链{label}",
                "operator": chain_logic,
                "children": [
                    {
                        "key": f"detect_{label}",
                        "name": f"检测{label}",
                        "capability_id": "target.detect",
                        "parameters": {"targets": [label]},
                    },
                    {
                        "key": f"inside_{label}",
                        "name": f"区域内{label}",
                        "capability_id": "spatial.membership",
                        "parameters": {
                            "source": f"condition:detect_{label}",
                            "scope": "resource:zones",
                        },
                    },
                ],
            }
        )
    data["results"] = [
        {
            "key": "decision",
            "name": "组合是否满足",
            "source_ref": "branch:b",
            "result_kind": "boolean",
        },
        {
            "key": "objects",
            "name": "区域内目标",
            "source_ref": "condition:inside_alpha",
            "result_kind": "entities",
        },
    ]
    snapshot = deepcopy(data)
    report = compile_document(data)
    assert data == snapshot
    assert report.status == "compiled", report.issues
    artifact = report.artifact
    assert artifact is not None
    assert sum(n.op == "rex.ground@1.1" for n in artifact.spec.nodes) == 1

    class Detector:
        calls = 0

        def detect(self, image, phrases, **kwargs):
            self.calls += 1
            return [
                {"phrase": p, "bbox": [center - 0.05, 0.4, center + 0.05, 0.6]}
                for p in phrases
            ]

    detector = Detector()
    image = tmp_path / "original.png"
    image.write_bytes(png())
    result = ExecutionEngine(
        build_default_registry(),
        build_default_implementations(),
        ExecutionServices(detector, tmp_path / "result"),
    ).execute(artifact.spec, image)
    assert detector.calls == 1
    decision = result.values[artifact.output_bindings[0]["node_id"]]
    assert decision.items[0].value is expected
    objects = result.values[artifact.output_bindings[1]["node_id"]]
    assert len(objects.items) == (1 if center < 0.6 else 0)


@pytest.mark.parametrize(
    "mutation",
    [
        lambda d: d["resources"][0].update(resource_type="direction"),
        lambda d: d["resources"][0].update(paired_region_key="zones"),
        lambda d: d["scene_profiles"][0]["collections"][0]["items"][0][
            "geometry"
        ].update(unknown_setting=True),
        lambda d: d["scene_profiles"][0]["collections"][0]["items"][0]["geometry"].pop(
            "source_width"
        ),
        lambda d: d["scene_profiles"][0].update(collections=[]),
        lambda d: d["branches"][0]["conditions"][2]["parameters"].update(
            scope="full_frame"
        ),
        lambda d: d["branches"][0]["conditions"][1]["parameters"].update(
            minimum_overlap=101
        ),
    ],
)
def test_region_unsupported_settings_remain_blocked(mutation) -> None:
    data = region_draft()
    mutation(data)
    report = compile_document(data)
    assert report.status == "blocked" and report.artifact is None

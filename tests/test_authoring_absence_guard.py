"""Future non-occurrence needs a completed observation contract, not an empty set."""
from __future__ import annotations

import asyncio
import json
from copy import deepcopy

import httpx
import pytest

from backend.app import create_app
from backend.authoring.compilation import compile_draft
from backend.authoring.schema import AuthoringDraft
from backend.generation import PlannerConnection
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry


def absence_document(duration=2):
    return {
        "display_name": "锚点后观察其他事件", "media_requirement": "video",
        "branches": [
            {"key": key, "name": key, "media_type": "video", "conditions": [
                {"key": "detect_" + key, "name": key, "capability_id": "target.detect",
                 "parameters": {"targets": [key]}}]}
            for key in ("marker_a", "marker_b")
        ],
        "patterns": [{"key": "missing_after", "name": "锚点后五秒未发生", "mode": "absence",
                      "branch_keys": ["marker_a", "marker_b"], "window_seconds": 5}],
        "results": [{"key": "missing", "name": "未发生事件", "source_ref": "pattern:missing_after",
                     "result_kind": "events"}],
        "scene_profiles": [{"scene_profile_id": "source", "display_name": "source.mp4",
                            "source_video": {"video_id": "video_" + "1" * 32, "sha256": "a" * 64,
                                             "width": 100, "height": 100, "fps": 1,
                                             "frame_count": duration, "duration": duration, "bytes": 100}}],
    }


def compile_document(data):
    registry = build_default_registry()
    return compile_draft(AuthoringDraft.model_validate(data), registry, build_business_capability_registry(registry))


@pytest.mark.parametrize("duration", [2, 30])
def test_absence_never_compiles_from_nominal_source_length_or_missing_future_events(duration):
    # Nominal video duration cannot prove the executed sampled window was observed.
    data = absence_document(duration)
    before = deepcopy(data)
    report = compile_document(data)
    assert data == before
    assert report.status == "blocked" and report.artifact is None
    assert not report.models_called and not report.can_run
    assert any(issue.target == "missing_after" and issue.path == "mode"
               and "完整观察窗口" in issue.message for issue in report.issues)


@pytest.mark.parametrize("mode", ["any", "sequence"])
def test_supported_positive_event_composition_is_not_downgraded(mode):
    data = absence_document()
    data["patterns"][0]["mode"] = mode
    data["patterns"][0]["window_seconds"] = None
    if mode == "sequence":
        data["patterns"][0]["transition"] = {"maximum_seconds": 5}
    report = compile_document(data)
    assert report.status == "compiled", report.issues
    assert report.artifact is not None
    assert not any(node.op == "temporal.absence@1.0" for node in report.artifact.spec.nodes)


def test_model_absence_request_is_preserved_but_cannot_bypass_manual_execution_boundary(tmp_path):
    data = absence_document()
    business = {key: value for key, value in data.items() if key not in {"display_name", "scene_profiles"}}
    business["scene_profiles"] = []
    calls = []

    async def completion(messages):
        calls.append(messages)
        return json.dumps(business), "stop"

    async def scenario():
        app = create_app(tmp_path, planner_connection=PlannerConnection("https://planner.invalid/v1", "test", "TEST_ONLY_SECRET"),
                         planner_completion=completion)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176") as client:
            response = await client.post("/api/authoring/generate", json={
                "display_name": "观察未发生", "instruction": "甲出现后五秒内乙未出现才输出事件。",
                "media_requirement": "video", "consent": True})
            assert response.status_code == 200, response.text
            preview = response.json()
            assert len(calls) == 1
            assert preview["document"]["patterns"][0]["mode"] == "absence"
            assert preview["document"]["patterns"][0]["window_seconds"] == 5
            assert preview["compilation"]["status"] == "blocked"
            assert preview["compilation"]["artifact"] is None
            assert any(issue["target"] == "missing_after" and issue["path"] == "mode"
                       and "完整观察窗口" in issue["message"] for issue in preview["compilation"]["issues"])

    asyncio.run(scenario())

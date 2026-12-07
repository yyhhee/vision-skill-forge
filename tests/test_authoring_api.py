"""Local draft API only: no credentials, inference or original-service access."""
from __future__ import annotations

import asyncio
from copy import deepcopy

import httpx
import pytest

from backend.app import create_app
from backend.authoring.schema import AuthoringDraft


def run(tmp_path, action):
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app(tmp_path)), base_url="http://127.0.0.1:6176") as client:
            await action(client)
    asyncio.run(scenario())


def configured():
    return {
        "display_name": "手工测试，不需一句话",
        "branches": [{"key": "b1", "name": "目标", "media_type": "image", "conditions": [
            {"key": "detect", "name": "检测", "capability_id": "target.detect", "parameters": {"targets": ["sofa", "chair"]}}
        ]}],
        "results": [{"key": "out", "name": "目标列表", "source_ref": "branch:b1", "result_kind": "entities"}],
    }


def test_blank_creation_and_openapi_never_claim_run(tmp_path):
    async def scenario(c):
        assert (await c.get("/api/authoring/skills")).json() == []
        response = await c.post("/api/authoring/skills", json={"display_name": "空白技能"})
        assert response.status_code == 201
        row = response.json()
        assert row["document"]["branches"] == []
        assert row["document"]["source_type"] == "manual"
        assert not row["validation"]["can_run"]
        assert not row["validation"]["can_compile"]
        assert "original_instruction" not in row["document"]
        assert (await c.get("/api/authoring/health")).json()["models_called"] is False
        paths = (await c.get("/openapi.json")).json()["paths"]
        assert not any("plan" in p for p in paths)
        assert "/api/authoring/image-runs" in paths
        assert "/api/authoring/compile" in paths
        assert (await c.post("/api/authoring/run")).status_code == 404
    run(tmp_path, scenario)


def test_save_reload_persists_exact_business_structure(tmp_path):
    expected = {}
    async def write(c):
        row = (await c.post("/api/authoring/skills", json={"display_name": "测试"})).json()
        response = await c.put("/api/authoring/skills/" + row["skill_id"], json={"expected_revision": 1, "document": configured()})
        assert response.status_code == 200, response.text
        expected.update(response.json())
        assert expected["revision"] == 2
        assert expected["validation"]["draft_valid"] is True
    run(tmp_path, write)
    async def read(c):
        # Fresh application and connection, not an in-memory fake repository.
        loaded = (await c.get("/api/authoring/skills/" + expected["skill_id"])).json()
        assert loaded == expected
        assert (await c.get("/api/authoring/skills")).json() == [expected]
        assert (await c.post("/api/authoring/validate", json=loaded["document"])).json() == loaded["validation"]
    run(tmp_path, read)


def test_stale_and_concurrent_saves_do_not_overwrite(tmp_path):
    async def scenario(c):
        row = (await c.post("/api/authoring/skills", json={"display_name": "原始"})).json()
        route = "/api/authoring/skills/" + row["skill_id"]
        a, b = configured(), configured()
        a["display_name"], b["display_name"] = "甲", "乙"
        responses = await asyncio.gather(c.put(route, json={"expected_revision": 1, "document": a}), c.put(route, json={"expected_revision": 1, "document": b}))
        assert sorted(r.status_code for r in responses) == [200, 409]
        winner = next(r.json() for r in responses if r.status_code == 200)
        assert (await c.get(route)).json() == winner
        assert (await c.put(route, json={"expected_revision": 1, "document": configured()})).status_code == 409
        assert (await c.get(route)).json() == winner
    run(tmp_path, scenario)


def test_delete_requires_current_revision_and_preserves_other_skills(tmp_path):
    async def scenario(c):
        first = (await c.post("/api/authoring/skills", json={"display_name": "待删除"})).json()
        other = (await c.post("/api/authoring/skills", json={"display_name": "保留"})).json()
        route = "/api/authoring/skills/" + first["skill_id"]
        assert (await c.put(route, json={"expected_revision": 1, "document": configured()})).status_code == 200
        assert (await c.delete(route, params={"expected_revision": 1})).status_code == 409
        assert (await c.get(route)).status_code == 200
        assert (await c.delete(route, params={"expected_revision": 2})).json() == {"deleted": True}
        assert (await c.get(route)).status_code == 404
        assert (await c.get("/api/authoring/skills/" + other["skill_id"])).status_code == 200
    run(tmp_path, scenario)


def test_nested_group_and_video_pattern_are_preserved_not_rebuilt(tmp_path):
    doc = configured()
    doc["media_requirement"] = "video"
    doc["branches"][0]["media_type"] = "video"
    atom = doc["branches"][0]["conditions"][0]
    second = deepcopy(atom)
    second["key"] = "detect2"
    doc["branches"][0]["conditions"] = [{"key": "nested", "name": "括号组", "operator": "OR", "children": [atom, second]}]
    doc["patterns"] = [{"key":"sequence", "name":"先后组", "mode":"sequence", "branch_keys":["b1"], "window_seconds":12}]
    doc["final_decision"] = {"name":"最终判定", "source_refs":["pattern:sequence"], "combination":"AND"}
    expected = AuthoringDraft.model_validate(doc).model_dump(mode="json")
    async def scenario(c):
        row = (await c.post("/api/authoring/skills", json={"display_name":"待编辑"})).json()
        route = "/api/authoring/skills/" + row["skill_id"]
        response = await c.put(route, json={"expected_revision":1, "document":doc})
        assert response.status_code == 200, response.text
        assert response.json()["document"] == expected
        assert (await c.get(route)).json()["document"] == expected
        assert "pattern_compile_pending" in {i["code"] for i in response.json()["validation"]["issues"]}
        assert response.json()["validation"]["can_compile"] is False
    run(tmp_path, scenario)


@pytest.mark.parametrize("case,code", [
    ("missing_target", "required_parameter"), ("unknown_capability", "unknown_capability"),
    ("unknown_parameter", "unknown_parameter"), ("wrong_type", "parameter_type"),
    ("image_time", "image_time"), ("time_duration", "time_duration"),
    ("bad_output", "output_type"), ("missing_output", "missing_output"),
    ("missing_source", "invalid_source"), ("cycle", "source_cycle"), ("duplicate", "duplicate_id"),
])
def test_semantic_issues_are_explicit_but_incomplete_drafts_can_save(tmp_path, case, code):
    doc = configured()
    condition = doc["branches"][0]["conditions"][0]
    if case == "missing_target": condition["parameters"]["targets"] = []
    elif case == "unknown_capability": condition["capability_id"] = "invented.execute"
    elif case == "unknown_parameter": condition["parameters"]["invented"] = True
    elif case == "wrong_type": condition["parameters"]["targets"] = "chair"
    elif case == "image_time": doc["branches"][0]["time"] = {"mode": "continuous", "duration_seconds": 2}
    elif case == "time_duration": doc["media_requirement"] = "video"; doc["branches"][0].update(media_type="video", time={"mode": "continuous"})
    elif case == "bad_output": doc["results"][0]["result_kind"] = "count"
    elif case == "missing_output": doc["results"] = []
    elif case == "duplicate": doc["results"][0]["key"] = "detect"
    else:
        condition.update(capability_id="target.select", parameters={"source": "condition:missing", "labels": ["chair"]})
        # Use a registered source-accepting capability, derived from its manifest.
    async def scenario(c):
        if case in {"missing_source", "cycle"}:
            items = (await c.get("/api/authoring/capabilities")).json()["items"]
            definition = next(d for d in items if any(p["editor"] == "source_select" for p in d["parameters"]))
            condition["capability_id"] = definition["capability_id"]
            condition["parameters"] = {p["parameter_id"]: ("branch:b1" if case == "cycle" else "condition:missing") for p in definition["parameters"] if p["editor"] == "source_select"}
        response = await c.post("/api/authoring/validate", json=doc)
        assert response.status_code == 200, response.text
        assert code in {i["code"] for i in response.json()["issues"]}
        row = (await c.post("/api/authoring/skills", json={"display_name": "草稿"})).json()
        saved = await c.put("/api/authoring/skills/" + row["skill_id"], json={"expected_revision": 1, "document": doc})
        assert saved.status_code == 200, saved.text
        assert saved.json()["validation"] == response.json()
    run(tmp_path, scenario)


@pytest.mark.parametrize("case", ["NOT", "secret", "prototype", "infinite", "blank"])
def test_structurally_unsafe_payload_never_overwrites(tmp_path, case):
    async def scenario(c):
        row = (await c.post("/api/authoring/skills", json={"display_name": "安全原稿"})).json()
        doc = configured()
        if case == "NOT": doc["final_decision"] = {"name": "非法", "combination": "NOT", "source_refs": ["branch:b1"]}
        elif case == "secret": doc["branches"][0]["conditions"][0]["parameters"]["api_key"] = "DO_NOT_ECHO_THIS"
        elif case == "prototype": doc["branches"][0]["conditions"][0]["parameters"]["__proto__"] = {"polluted": True}
        elif case == "blank": doc["display_name"] = "   "
        if case == "infinite":
            response = await c.post("/api/authoring/validate", content='{"display_name":"test","trigger_policy":{"cooldown_seconds":Infinity}}', headers={"content-type": "application/json"})
        else:
            response = await c.put("/api/authoring/skills/" + row["skill_id"], json={"expected_revision": 1, "document": doc})
        assert response.status_code == 422, response.text
        assert "DO_NOT_ECHO_THIS" not in response.text
        assert (await c.get("/api/authoring/skills/" + row["skill_id"])).json() == row
    run(tmp_path, scenario)


def test_local_boundary_size_and_missing_identity(tmp_path):
    async def scenario(c):
        assert (await c.get("/api/authoring/skills", headers={"origin": "https://evil.invalid"})).status_code == 403
        assert (await c.get("/api/authoring/skills", headers={"host": "evil.invalid"})).status_code == 403
        assert (await c.post("/api/authoring/validate", content="x" * 1_000_001)).status_code == 413
        assert (await c.get("/api/authoring/skills/missing")).status_code == 404
        assert (await c.post("/api/authoring/skills", json={"display_name": " "})).status_code == 422
        response = await c.get("/api/authoring/capabilities")
        assert response.headers["cache-control"] == "no-store"
        assert any(d["capability_id"] == "target.detect" for d in response.json()["items"])
    run(tmp_path, scenario)


def test_damaged_database_fails_closed_without_disclosure_or_reset(tmp_path):
    path = tmp_path / "drafts.sqlite3"
    raw = b"damaged-sqlite-content"
    path.write_bytes(raw)
    async def scenario(c):
        response = await c.get("/api/authoring/skills")
        assert response.status_code == 503
        assert "不会回退为演示数据" in response.json()["message"]
        assert str(tmp_path) not in response.text
        assert path.read_bytes() == raw
    run(tmp_path, scenario)

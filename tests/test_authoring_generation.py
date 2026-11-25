"""Controlled protocol tests, not a claim about real LLM semantic accuracy."""

from __future__ import annotations

import asyncio
import json
from copy import deepcopy
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from openai import APIStatusError

from backend.app import create_app
from backend.authoring.schema import AuthoringDraft
from backend.generation import (
    MAX_COMPLETION_TOKENS,
    MAX_RESPONSE,
    OpenAICompletion,
    PlannerConnection,
    PlannerProtocolError,
    parse_content,
    system_prompt,
)


def content() -> dict[str, Any]:
    return {
        "media_requirement": "image",
        "branches": [
            {
                "key": "objects",
                "name": "检测车辆",
                "media_type": "image",
                "conditions": [
                    {
                        "key": "vehicles",
                        "name": "车辆",
                        "capability_id": "target.detect",
                        "parameters": {
                            "targets": ["vehicle"],
                            "business_label": "车辆",
                        },
                    }
                ],
            }
        ],
        "results": [
            {
                "key": "result",
                "name": "车辆列表",
                "source_ref": "condition:vehicles",
                "result_kind": "entities",
            }
        ],
    }


class ControlledCompletion:
    def __init__(
        self,
        value: dict[str, Any] | None = None,
        raw: str | None = None,
        finish: str = "stop",
        error: bool = False,
    ) -> None:
        self.value = value if value is not None else content()
        self.raw, self.finish, self.error = raw, finish, error
        self.calls: list[list[dict[str, str]]] = []

    async def __call__(self, messages: list[dict[str, str]]) -> tuple[str, str]:
        self.calls.append(messages)
        if self.error:
            raise RuntimeError("provider failure with TEST_ONLY_SECRET")
        return (
            (
                self.raw
                if self.raw is not None
                else json.dumps(self.value, ensure_ascii=False)
            ),
            self.finish,
        )


CONNECTION = PlannerConnection(
    "https://planner.invalid/v1", "test-planner", "TEST_ONLY_SECRET"
)
REQUEST = {
    "display_name": "测试生成",
    "instruction": "识别车辆。",
    "media_requirement": "image",
    "consent": True,
}


def test_prompt_separates_data_dependencies_from_truth_and_execution() -> None:
    prompt = system_prompt([])
    assert "source 引用只提供数据" in prompt
    assert "不能把未筛选来源与筛选结果并列 OR" in prompt
    assert "组合完整链" in prompt
    assert "数量为0等判断不要求来源非空" in prompt
    assert "每条检测短语只表达一个可定位的完整视觉概念" in prompt
    assert "省略 save_policy/evidence_policy" in prompt
    assert "P08" not in prompt


def test_prompt_uses_actual_projection_contract_and_preserves_requested_scope() -> None:
    from backend.authoring.validation import result_kinds_for
    from backend.generation import capability_snapshot
    from core.business_capabilities import build_business_capability_registry
    from core.registry import build_default_registry

    catalog = build_business_capability_registry(build_default_registry())
    snapshot = capability_snapshot(catalog)
    prompt = system_prompt(snapshot)
    marker = "当前草稿来源类型与允许的 result_kind（与校验器相同；空数组表示尚无已声明兼容投影）:\n"
    contracts = json.JSONDecoder().raw_decode(prompt.split(marker)[1])[0]
    for kind in {item["output_type"] for item in snapshot} | {"condition_set"}:
        assert contracts[kind] == result_kinds_for(kind)
    assert "events" not in contracts["condition_set"]
    assert "events" in contracts["event_set"]
    assert "不得删除或补写 key 的前缀/后缀" in prompt
    assert "用户要求标注和数量时分别配置实体与计数结果" in prompt
    assert "不能无依据增加目标数量、姿态、位置、材质或子类型限制" in prompt
    assert "完整覆盖原语义" in prompt and "无法确定覆盖时分别声明或保留待确认" in prompt
    assert "不能把计数值当作区域身份" in prompt


def test_prompt_distinguishes_pattern_mode_and_real_scene_pairing() -> None:
    from backend.authoring.schema import AuthoringPattern

    prompt = system_prompt([])
    modes = AuthoringPattern.model_json_schema()["properties"]["mode"]["enum"]
    assert "sequence" in modes and "transition" not in modes
    assert 'mode="sequence"' in prompt
    assert "transition 不是 mode 的可选值" in prompt
    assert "paired_region_key 填写已声明 region 资源的原始 key" in prompt
    assert "不加 resource: 前缀" in prompt
    assert "paired_resource_id，由用户标注时明确选择" in prompt
    assert "不能凭文字编造实例ID、坐标或配对完成状态" in prompt


def test_prompt_requires_stable_identity_through_alternative_state_changes() -> None:
    prompt = system_prompt([])
    assert "不能将不同状态的原始检测结果先 target.merge、再直接跟踪" in prompt
    assert "每种状态各用 subject.same_attributes 匹配回该主体" in prompt
    assert "连续身份使用基础主体类别，状态类别仅作为证据" in prompt
    assert "不得把未匹配的基础主体放入合并结果" in prompt
    assert "object 优先引用同一主体的轨迹条件" in prompt
    assert "P12" not in prompt


def run(
    root: Path,
    action: Any,
    completion: Any = None,
    connection: PlannerConnection = CONNECTION,
) -> None:
    async def scenario() -> None:
        app = create_app(
            root, planner_connection=connection, planner_completion=completion
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as client:
            await action(client)

    asyncio.run(scenario())


def test_one_call_preview_then_atomic_adopt_edit_reload_compile(tmp_path: Path) -> None:
    completion = ControlledCompletion()

    async def scenario(c: httpx.AsyncClient) -> None:
        status = (await c.get("/api/authoring/generation-model")).json()
        assert status["configured"] and not status["connection_checked"]
        assert "TEST_ONLY_SECRET" not in json.dumps(status)
        response = await c.post("/api/authoring/generate", json=REQUEST)
        assert response.status_code == 200, response.text
        preview = response.json()
        assert len(completion.calls) == preview["model_calls"] == 1
        assert preview["compilation"]["status"] == "compiled"
        assert not preview["compilation"]["can_run"]
        assert (await c.get("/api/authoring/skills")).json() == []
        document = preview["document"]
        assert document["source_type"] == "natural_language"
        assert document["generation"]["original_instruction"] == REQUEST["instruction"]
        spec = preview["compilation"]["artifact"]["spec"]
        assert spec["source_type"] == "natural_language"
        assert spec["original_instruction"] == REQUEST["instruction"]
        assert sum(n["op"] == "rex.ground@1.1" for n in spec["nodes"]) == 1
        payload = {"creation_id": "a" * 32, "document": deepcopy(document)}
        first = await c.post("/api/authoring/skills/from-draft", json=payload)
        again = await c.post("/api/authoring/skills/from-draft", json=payload)
        assert first.status_code == again.status_code == 201
        assert first.json() == again.json()
        row = first.json()
        assert len((await c.get("/api/authoring/skills")).json()) == 1
        document["description"] = "人工调整说明不触发再生成"
        document["branches"][0]["name"] = "手工改分支"
        updated = await c.put(
            "/api/authoring/skills/" + row["skill_id"],
            json={"expected_revision": 1, "document": document},
        )
        assert updated.status_code == 200
        loaded = (await c.get("/api/authoring/skills/" + row["skill_id"])).json()
        assert loaded["document"] == document
        assert len(completion.calls) == 1
        assert (
            await c.post("/api/authoring/skills/from-draft", json=payload)
        ).status_code == 409

    run(tmp_path, scenario, completion)
    records = list((tmp_path / "generations").glob("*.json"))
    assert len(records) == 1
    record = json.loads(records[0].read_text(encoding="utf-8"))
    assert record["status"] == "generated_for_review"
    assert record["model_calls"] == 1
    assert "TEST_ONLY_SECRET" not in records[0].read_text(encoding="utf-8")
    system = completion.calls[0][0]["content"]
    assert "maps_to" not in system and "compiler_recipe" not in system
    assert "先局部/小目标" in system and "pending_decisions" in system


def test_generation_and_manual_creation_preserve_unbound_region_direction_groups(tmp_path: Path) -> None:
    """A declared multi-instance group stays editable and unbound in both entry paths."""
    value = content()
    value["media_requirement"] = "video"
    branch = value["branches"][0]
    branch["media_type"] = "video"
    branch["conditions"][0]["role"] = "support"
    branch["conditions"].extend([
        {"key": "tracks", "name": "目标轨迹", "role": "support", "capability_id": "motion.track",
         "parameters": {"source": "condition:vehicles"}},
        {"key": "opposed", "name": "区域内反向运动", "capability_id": "motion.direction",
         "parameters": {"source": "condition:tracks", "scope": "resource:zones",
                        "reference": "resource:headings", "relation": "opposite", "angle": 120}},
    ])
    branch["time"] = {"mode": "continuous", "duration_seconds": 1,
                      "identity_scope": "track", "identity_source_ref": "condition:tracks"}
    value["resources"] = [
        {"key": "zones", "name": "检查区域", "resource_type": "region", "semantic_role": "user_defined",
         "media_types": ["video"], "minimum_items": 2},
        {"key": "headings", "name": "区域参考方向", "resource_type": "direction", "semantic_role": "user_defined",
         "media_types": ["video"], "minimum_items": 2, "paired_region_key": "zones"},
    ]
    value["results"][0].update(source_ref="branch:objects", result_kind="events")
    completion = ControlledCompletion(value)
    request = {**REQUEST, "media_requirement": "video",
               "instruction": "在两个检查区域各标参考方向，目标反向运动持续1秒则输出事件。"}

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.post("/api/authoring/generate", json=request)
        assert response.status_code == 200, response.text
        preview = response.json()
        generated = preview["document"]
        assert generated["scene_profiles"] == []
        assert generated["resources"][1]["paired_region_key"] == "zones"
        assert generated["resources"][1]["minimum_items"] == 2
        assert preview["compilation"]["status"] == "blocked"
        assert not preview["compilation"]["can_run"]
        manual = AuthoringDraft.model_validate({"display_name": request["display_name"], **value})
        from backend.authoring.compilation import compile_draft
        from core.business_capabilities import build_business_capability_registry
        from core.registry import build_default_registry

        registry = build_default_registry()
        manual_report = compile_draft(manual, registry, build_business_capability_registry(registry))
        assert [(i.code, i.path) for i in manual_report.issues] == [
            (i["code"], i["path"]) for i in preview["compilation"]["issues"]
        ]
        assert manual_report.status == "blocked"
        adopted = await c.post("/api/authoring/skills/from-draft", json={"creation_id": "b" * 32, "document": generated})
        assert adopted.status_code == 201, adopted.text
        loaded = (await c.get("/api/authoring/skills/" + adopted.json()["skill_id"])).json()["document"]
        assert loaded == generated
        assert len(completion.calls) == 1

    run(tmp_path, scenario, completion)


@pytest.mark.parametrize(
    "case", ["missing", "invalid_url", "consent", "blank", "credential"]
)
def test_guarded_input_never_calls_or_saves(tmp_path: Path, case: str) -> None:
    completion = ControlledCompletion()
    request = deepcopy(REQUEST)
    connection = CONNECTION
    expected = 422
    if case == "missing":
        connection = PlannerConnection()
        expected = 503
    if case == "invalid_url":
        connection = PlannerConnection("https://x.invalid?api_key=bad", "m", "x")
        expected = 503
    if case == "consent":
        request["consent"] = False
    if case == "blank":
        request["instruction"] = "  "
    if case == "credential":
        request["instruction"] = "TEST_ONLY_SECRET"

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.post("/api/authoring/generate", json=request)
        assert response.status_code == expected
        assert "TEST_ONLY_SECRET" not in response.text
        assert not completion.calls
        assert (await c.get("/api/authoring/skills")).json() == []

    run(tmp_path, scenario, completion, connection)


@pytest.mark.parametrize(
    "case",
    [
        "prose",
        "truncated",
        "duplicate_json",
        "unknown",
        "duplicate_id",
        "wrong_media",
        "coordinates",
        "script",
        "large",
        "secret",
        "transport",
    ],
)
def test_bad_model_output_fails_closed_without_retry(tmp_path: Path, case: str) -> None:
    value = content()
    args: dict[str, Any] = {"value": value}
    if case == "prose":
        args["raw"] = "Here is a plan: " + json.dumps(value)
    if case == "truncated":
        args["finish"] = "length"
    if case == "duplicate_json":
        args["raw"] = '{"branches":[],"branches":[]}'
    if case == "unknown":
        value["branches"][0]["conditions"][0]["capability_id"] = "invented.execute"
    if case == "duplicate_id":
        value["results"][0]["key"] = "vehicles"
    if case == "wrong_media":
        value["media_requirement"] = "video"
    if case == "coordinates":
        value["scene_profiles"] = [
            {"scene_profile_id": "s", "display_name": "虚构坐标", "collections": []}
        ]
    if case == "script":
        value["code"] = "execute()"
    if case == "large":
        args["raw"] = "x" * 240001
    if case == "secret":
        args["raw"] = '{"description":"TEST_ONLY_SECRET"}'
    if case == "transport":
        args["error"] = True
    completion = ControlledCompletion(**args)

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.post("/api/authoring/generate", json=REQUEST)
        assert response.status_code == 502, response.text
        assert len(completion.calls) == 1
        assert "TEST_ONLY_SECRET" not in response.text
        assert (await c.get("/api/authoring/skills")).json() == []

    run(tmp_path, scenario, completion)
    audit = next((tmp_path / "generations").glob("*.json")).read_text(encoding="utf-8")
    assert "TEST_ONLY_SECRET" not in audit and '"status": "failed"' in audit
    if case != "transport":
        assert (
            json.loads(audit)["protocol_reason"]
            == {
                "prose": "invalid_json",
                "truncated": "output_limit",
                "duplicate_json": "duplicate_json_key",
                "unknown": "catalog_violation",
                "duplicate_id": "catalog_violation",
                "wrong_media": "media_mismatch",
                "coordinates": "scene_coordinates",
                "script": "invalid_schema",
                "large": "output_limit",
                "secret": "credential_output",
            }[case]
        )


@pytest.mark.parametrize(
    ("raw", "finish", "reason", "field", "limited"),
    [
        ("", "length", "output_limit", "response", True),
        (json.dumps(content()), "length", "output_limit", "response", True),
        ("x" * (MAX_RESPONSE + 1), "stop", "output_limit", "response", True),
        ("", "stop", "empty_response", "response", False),
        ("{}", "content_filter", "incomplete_response", "finish_reason", False),
        ("{}", "TEST_ONLY_SECRET", "incomplete_response", "finish_reason", False),
    ],
    ids=[
        "length-empty",
        "length-json",
        "character-limit",
        "empty-response",
        "filtered-response",
        "untrusted-finish-reason",
    ],
)
def test_protocol_diagnostics_distinguish_length_without_retry_or_adoption(
    tmp_path: Path, raw: str, finish: str, reason: str, field: str, limited: bool
) -> None:
    completion = ControlledCompletion(raw=raw, finish=finish)

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.post("/api/authoring/generate", json=REQUEST)
        assert response.status_code == 502
        assert ("输出超出限制，未采用草稿" in response.text) is limited
        assert len(completion.calls) == 1
        assert (await c.get("/api/authoring/skills")).json() == []

    run(tmp_path, scenario, completion)
    record = json.loads(
        next((tmp_path / "generations").glob("*.json")).read_text(encoding="utf-8")
    )
    assert record["status"] == "failed"
    assert record["error_code"] == "planner_protocol"
    assert record["protocol_reason"] == reason
    assert record["invalid_fields"] == [field]
    assert record["finish_reason"] == (
        "unknown" if finish == "TEST_ONLY_SECRET" else finish
    )
    assert record["response_characters"] == len(raw)
    assert record["response_limits"] == {
        "max_tokens": MAX_COMPLETION_TOKENS,
        "max_characters": MAX_RESPONSE,
    }
    assert "preview" not in record and "TEST_ONLY_SECRET" not in json.dumps(record)


def test_schema_diagnostics_keep_known_paths_without_echoing_extra_keys() -> None:
    value = content()
    value["branches"][0]["conditions"][0]["capability_id"] = 2
    value["TEST_ONLY_SECRET"] = "untrusted extra value"
    with pytest.raises(PlannerProtocolError) as caught:
        parse_content(json.dumps(value), "stop")
    assert caught.value.reason == "invalid_schema"
    assert "branches.0.conditions.0.capability_id" in caught.value.fields
    assert "<field>" in caught.value.fields
    assert "TEST_ONLY_SECRET" not in json.dumps(caught.value.fields)


@pytest.mark.parametrize("issue", ["final_source", "output_source", "output_type"])
def test_invalid_references_and_output_types_remain_visible_not_repaired(
    tmp_path: Path, issue: str
) -> None:
    value = content()
    value["branches"][0]["key"] = "branch_objects"
    if issue == "final_source":
        value["final_decision"] = {
            "name": "最终判定",
            "source_refs": ["branch:objects"],
        }
    elif issue == "output_source":
        value["results"][0]["source_ref"] = "condition:missing"
    else:
        value["branches"][0]["conditions"].append(
            {
                "key": "bicycles",
                "name": "自行车",
                "capability_id": "target.detect",
                "parameters": {"targets": ["bicycle"]},
            }
        )
        value["results"][0].update(
            source_ref="branch:branch_objects", result_kind="events"
        )
    completion = ControlledCompletion(value)

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.post("/api/authoring/generate", json=REQUEST)
        assert response.status_code == 200, response.text
        preview = response.json()
        assert issue in {item["code"] for item in preview["validation"]["issues"]}
        assert not preview["validation"]["draft_valid"]
        assert preview["compilation"]["status"] == "blocked"
        assert preview["compilation"]["artifact"] is None
        # No fuzzy reference correction or silent event constructor is inserted.
        assert (
            preview["document"]["results"][0]["source_ref"]
            == value["results"][0]["source_ref"]
        )
        assert len(completion.calls) == 1

    run(tmp_path, scenario, completion)


def test_complex_draft_preserved_pending_and_lowering_blocked(tmp_path: Path) -> None:
    value = content()
    value["branches"][0]["conditions"].append(
        {
            "key": "color",
            "name": "颜色占比",
            "capability_id": "attribute.color",
            "parameters": {"source": "condition:vehicles", "color": "red"},
        }
    )
    value["results"][0]["source_ref"] = "condition:color"
    value["pending_decisions"] = [
        {
            "key": "review",
            "prompt": "请确认占比要求",
            "reason": "没有指定",
            "required_before": "run",
        }
    ]
    completion = ControlledCompletion(value)

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.post("/api/authoring/generate", json=REQUEST)
        assert response.status_code == 200, response.text
        preview = response.json()
        assert (
            preview["document"]["branches"][0]["conditions"][1]["capability_id"]
            == "attribute.color"
        )
        assert preview["compilation"]["status"] == "blocked"
        assert preview["compilation"]["artifact"] is None
        assert preview["document"]["pending_decisions"][0]["key"] == "review"

    run(tmp_path, scenario, completion)


def test_concurrent_generation_is_rejected_not_queued(tmp_path: Path) -> None:
    async def scenario() -> None:
        entered, release = asyncio.Event(), asyncio.Event()

        async def delayed(messages: list[dict[str, str]]) -> tuple[str, str]:
            entered.set()
            await release.wait()
            return json.dumps(content()), "stop"

        app = create_app(
            tmp_path, planner_connection=CONNECTION, planner_completion=delayed
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as c:
            first = asyncio.create_task(c.post("/api/authoring/generate", json=REQUEST))
            await entered.wait()
            assert (
                await c.post("/api/authoring/generate", json=REQUEST)
            ).status_code == 409
            release.set()
            assert (await first).status_code == 200

    asyncio.run(scenario())


def test_storage_failure_before_request_has_no_model_call(tmp_path: Path) -> None:
    completion = ControlledCompletion()

    async def scenario(c: httpx.AsyncClient) -> None:
        with patch(
            "backend.generation.write_json", side_effect=OSError("TEST_ONLY_SECRET")
        ):
            response = await c.post("/api/authoring/generate", json=REQUEST)
        assert response.status_code == 503 and not completion.calls
        assert "TEST_ONLY_SECRET" not in response.text

    run(tmp_path, scenario, completion)


def test_manual_source_and_fenced_json_validation() -> None:
    manual = AuthoringDraft(display_name="manual")
    assert manual.source_type == "manual" and manual.generation is None
    assert parse_content("```json\n" + json.dumps(content()) + "\n```", "stop").branches
    with pytest.raises(PlannerProtocolError):
        parse_content("[1]", "stop")
    with pytest.raises(ValueError):
        AuthoringDraft(display_name="missing", source_type="natural_language")
    assert "TEST_ONLY_SECRET" not in repr(CONNECTION)


@pytest.mark.parametrize("status", [400, 401, 402, 403, 404, 429, 500])
def test_provider_status_redacted_and_not_retried(tmp_path: Path, status: int) -> None:
    calls = []

    async def failed(messages: list[dict[str, str]]) -> tuple[str, str]:
        calls.append(messages)
        raise APIStatusError(
            "TEST_ONLY_SECRET",
            response=httpx.Response(
                status,
                request=httpx.Request(
                    "POST", "https://planner.invalid/v1/chat/completions"
                ),
            ),
            body={"secret": "TEST_ONLY_SECRET"},
        )

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.post("/api/authoring/generate", json=REQUEST)
        assert response.status_code == 502 and len(calls) == 1
        assert "TEST_ONLY_SECRET" not in response.text
        if status == 402:
            assert "402" in response.text

    run(tmp_path, scenario, failed)
    record = json.loads(
        next((tmp_path / "generations").glob("*.json")).read_text(encoding="utf-8")
    )
    assert record["http_status"] == status and "TEST_ONLY_SECRET" not in json.dumps(
        record
    )


def test_openai_adapter_uses_only_explicit_model_and_zero_retries() -> None:
    async def scenario() -> None:
        client = AsyncMock()
        response = type(
            "Response",
            (),
            {
                "choices": [
                    type(
                        "Choice",
                        (),
                        {
                            "message": type("Message", (), {"content": "{}"})(),
                            "finish_reason": "stop",
                        },
                    )()
                ]
            },
        )()
        client.chat.completions.create.return_value = response
        with patch("backend.generation.AsyncOpenAI") as constructor:
            constructor.return_value.__aenter__ = AsyncMock(return_value=client)
            constructor.return_value.__aexit__ = AsyncMock()
            assert await OpenAICompletion(CONNECTION)(
                [{"role": "user", "content": "任务"}]
            ) == ("{}", "stop")
            assert constructor.call_args.kwargs["max_retries"] == 0
            assert (
                client.chat.completions.create.call_args.kwargs["model"]
                == CONNECTION.model
            )
            response.choices = []
            with pytest.raises(PlannerProtocolError):
                await OpenAICompletion(CONNECTION)([])

    asyncio.run(scenario())


def test_generated_draft_executes_through_same_image_service(tmp_path: Path) -> None:
    from tests.test_image_validation import (
        CONNECTION as VISION,
    )
    from tests.test_image_validation import (
        ControlledDetector,
        png,
        settle,
    )

    async def scenario() -> None:
        app = create_app(
            tmp_path,
            planner_connection=CONNECTION,
            planner_completion=ControlledCompletion(),
            model_connection=VISION,
            detector_factory=ControlledDetector,
        )
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as c:
            preview = (await c.post("/api/authoring/generate", json=REQUEST)).json()
            saved = (
                await c.post(
                    "/api/authoring/skills/from-draft",
                    json={"document": preview["document"], "creation_id": "f" * 32},
                )
            ).json()
            media = (
                await c.post(
                    "/api/authoring/media",
                    content=png(),
                    headers={"Content-Type": "image/png"},
                )
            ).json()
            response = await c.post(
                "/api/authoring/image-runs",
                json={
                    "skill_id": saved["skill_id"],
                    "expected_revision": saved["revision"],
                    "document_hash": preview["compilation"]["document_hash"],
                    "media_id": media["media_id"],
                    "request_id": "b" * 32,
                },
            )
            assert response.status_code == 202, response.text
            await settle(app)
            record = (
                await c.get("/api/authoring/image-runs/" + response.json()["run_id"])
            ).json()
            assert record["status"] == "succeeded", record.get("error")
            assert record["model_calls"] == 1
            assert record["results"][0]["items"][0]["label"] == "车辆"

    asyncio.run(scenario())

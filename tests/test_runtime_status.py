"""Real local directory/journal reads, not model or preset effect acceptance."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from copy import deepcopy
from pathlib import Path
from typing import Any
from unittest.mock import patch

import httpx
import pytest

from backend.app import create_app
from backend.authoring.compilation import COMPILER_VERSION, SUPPORTED_CAPABILITIES
from backend.runtime_status import runtime_catalog
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry
from operators import build_default_implementations


def run(root: Path, action: Callable[[httpx.AsyncClient], Awaitable[None]]) -> None:
    async def scenario() -> None:
        app = create_app(root)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as client:
            await action(client)

    asyncio.run(scenario())


def journal(
    root: Path, n: int, skill: str, created: str, **kwargs: Any
) -> dict[str, Any]:
    value = {
        "run_id": f"run_{n:032x}",
        "status": "succeeded",
        "skill_id": skill,
        "revision": 3,
        "display_name": "运行时保存的名称",
        "created_at": created,
        "results": [],
        "model_calls": 1,
        **kwargs,
    }
    directory = root / "image-runs" / value["run_id"]
    directory.mkdir(parents=True)
    (directory / "run.json").write_text(json.dumps(value), encoding="utf-8")
    return value


def test_runtime_catalog_uses_actual_registries_and_handlers_without_models(
    tmp_path: Path,
) -> None:
    registry = build_default_registry()
    business = build_business_capability_registry(registry)
    handlers = build_default_implementations()

    async def scenario(c: httpx.AsyncClient) -> None:
        with patch(
            "backend.images.model.RexGateway",
            side_effect=AssertionError("no model client"),
        ):
            response = await c.get("/api/authoring/runtime-catalog")
        assert response.status_code == 200
        data = response.json()
        assert data["read_only"] and data["models_called"] is False
        assert data["compiler_version"] == COMPILER_VERSION
        assert {b["capability_id"] for b in data["business"]} == {
            b.capability_id for b in business.definitions()
        }
        assert {
            b["capability_id"] for b in data["business"] if b["supported_image"]
        } == {
            b.capability_id
            for b in business.definitions()
            if b.capability_id in SUPPORTED_CAPABILITIES
            and "image" in b.media_requirements
            and all(op in handlers for op in b.atoms)
        }
        assert {
            b["capability_id"] for b in data["business"] if b["supported_video"]
        } == {
            b.capability_id
            for b in business.definitions()
            if b.capability_id in SUPPORTED_CAPABILITIES
            and "video" in b.media_requirements
            and all(op in handlers for op in b.atoms)
        }
        video_only = [
            b
            for b in data["business"]
            if "video" in b["media_requirements"]
            and "image" not in b["media_requirements"]
            and b["capability_id"] in SUPPORTED_CAPABILITIES
        ]
        assert video_only
        assert all(
            b["supported_video"] and not b["supported_image"] for b in video_only
        )
        assert "以" in data["boundary"] and "编译" in data["boundary"]
        assert len(data["atoms"]) == len(registry.definitions())
        assert {a["op_id"] for a in data["atoms"] if a["implemented"]} == set(handlers)
        assert any(b["orchestration_slot"] != "condition" for b in data["business"])
        assert all("supported_image" not in a for a in data["atoms"])
        assert "api_key" not in response.text and "http://" not in response.text
        assert (
            await c.post("/api/authoring/runtime-catalog", json={})
        ).status_code == 405
        assert (await c.get("/api/authoring/skills")).json() == []

    run(tmp_path, scenario)


def test_missing_handler_is_not_advertised_as_supported_image() -> None:
    registry = build_default_registry()
    business = build_business_capability_registry(registry)
    with patch("backend.runtime_status.build_default_implementations", return_value={}):
        data = runtime_catalog(registry, business)
    assert not any(b["supported_image"] for b in data["business"])
    assert not any(b["supported_video"] for b in data["business"])
    assert not any(a["implemented"] for a in data["atoms"])


def test_global_history_keeps_saved_identity_and_filters_without_a_current_skill(
    tmp_path: Path,
) -> None:
    first = "skill_" + "1" * 32
    second = "skill_" + "2" * 32
    earlier = journal(tmp_path, 1, first, "2026-10-26T00:00:00+00:00")
    later = journal(tmp_path, 2, second, "2026-10-26T09:00:00+08:00")
    snapshot = deepcopy(later)

    async def scenario(c: httpx.AsyncClient) -> None:
        assert (await c.get("/api/authoring/skills")).json() == []
        response = await c.get("/api/authoring/image-runs")
        assert response.status_code == 200
        rows = response.json()
        assert [r["run_id"] for r in rows] == [later["run_id"], earlier["run_id"]]
        assert (
            rows[0]["display_name"] == "运行时保存的名称" and rows[0]["revision"] == 3
        )
        filtered = (
            await c.get("/api/authoring/image-runs", params={"skill_id": first})
        ).json()
        assert [r["run_id"] for r in filtered] == [earlier["run_id"]]
        assert (
            await c.get(
                "/api/authoring/image-runs", params={"skill_id": "skill_" + "3" * 32}
            )
        ).json() == []
        assert (
            await c.get("/api/authoring/image-runs/" + later["run_id"])
        ).json() == snapshot

    run(tmp_path, scenario)
    assert (
        json.loads((tmp_path / "image-runs" / later["run_id"] / "run.json").read_text())
        == snapshot
    )


def test_global_history_is_bounded_and_orders_actual_times(tmp_path: Path) -> None:
    skill = "skill_" + "1" * 32
    for n in range(101):
        journal(tmp_path, n, skill, "2026-10-26T00:00:00+00:00")

    async def scenario(c: httpx.AsyncClient) -> None:
        rows = (await c.get("/api/authoring/image-runs")).json()
        assert len(rows) == 100
        assert rows[0]["run_id"] == f"run_{100:032x}"
        assert rows[-1]["run_id"] == f"run_{1:032x}"

    run(tmp_path, scenario)


@pytest.mark.parametrize(
    "identifier", ["", "../secret", "skill_bad", "run_" + "1" * 32]
)
def test_invalid_history_filter_is_rejected_without_echoing_private_input(
    tmp_path: Path, identifier: str
) -> None:
    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.get(
            "/api/authoring/image-runs", params={"skill_id": identifier}
        )
        assert response.status_code == 422
        assert "../secret" not in response.text

    run(tmp_path, scenario)


@pytest.mark.parametrize(
    "mutation",
    [
        {"revision": True},
        {"created_at": "invalid"},
        {"created_at": "2026-10-26T00:00:00"},
        {"skill_id": None},
        {"display_name": ""},
    ],
)
def test_corrupt_summary_fails_closed_and_does_not_rewrite_journal(
    tmp_path: Path, mutation: dict[str, Any]
) -> None:
    value = journal(
        tmp_path, 1, "skill_" + "1" * 32, "2026-10-26T00:00:00+00:00", **mutation
    )
    path = tmp_path / "image-runs" / value["run_id"] / "run.json"
    before = path.read_bytes()

    async def scenario(c: httpx.AsyncClient) -> None:
        response = await c.get("/api/authoring/image-runs")
        assert response.status_code == 503
        assert "invalid run" not in response.text

    run(tmp_path, scenario)
    assert path.read_bytes() == before


def test_empty_history_does_not_seed_data(tmp_path: Path) -> None:
    async def scenario(c: httpx.AsyncClient) -> None:
        assert (await c.get("/api/authoring/image-runs")).json() == []
        assert not (tmp_path / "image-runs").exists()

    run(tmp_path, scenario)


def test_global_video_history_is_distinct_read_only_and_orders_actual_times(
    tmp_path: Path,
) -> None:
    first, second = "skill_" + "1" * 32, "skill_" + "2" * 32
    image = journal(tmp_path, 1, first, "2026-10-26T09:00:00+00:00")
    videos = []
    for n, skill, created in [
        (2, first, "2026-10-26T08:00:00+08:00"),
        (3, second, "2026-10-26T01:00:00+00:00"),
    ]:
        row = {
            **image,
            "schema_version": "video-run.1",
            "media_kind": "video",
            "run_id": f"run_{n:032x}",
            "skill_id": skill,
            "created_at": created,
        }
        directory = tmp_path / "video-runs" / row["run_id"]
        directory.mkdir(parents=True)
        (directory / "run.json").write_text(json.dumps(row), encoding="utf-8")
        videos.append(row)
    before = {str(p): p.read_bytes() for p in tmp_path.rglob("run.json")}

    async def scenario(c: httpx.AsyncClient) -> None:
        with patch(
            "backend.images.model.RexGateway", side_effect=AssertionError("no model")
        ):
            response = await c.get("/api/authoring/video-runs")
            assert response.status_code == 200
            assert [r["run_id"] for r in response.json()] == [
                videos[1]["run_id"],
                videos[0]["run_id"],
            ]
            assert all(r["media_kind"] == "video" for r in response.json())
            selected = await c.get(
                "/api/authoring/video-runs", params={"skill_id": first}
            )
            assert [r["run_id"] for r in selected.json()] == [videos[0]["run_id"]]
            assert (
                await c.get("/api/authoring/video-runs/" + videos[0]["run_id"])
            ).json() == videos[0]
            assert [
                r["run_id"] for r in (await c.get("/api/authoring/image-runs")).json()
            ] == [image["run_id"]]
            assert (await c.get("/api/authoring/skills")).json() == []

    run(tmp_path, scenario)
    assert before == {str(p): p.read_bytes() for p in tmp_path.rglob("run.json")}


def test_empty_global_video_history_does_not_seed_or_infer(tmp_path: Path) -> None:
    async def scenario(c: httpx.AsyncClient) -> None:
        assert (await c.get("/api/authoring/video-runs")).json() == []
        assert not (tmp_path / "video-runs").exists()

    run(tmp_path, scenario)

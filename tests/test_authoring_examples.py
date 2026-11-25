"""Legacy example discovery never changes files, drafts or calls a model."""

import asyncio
import hashlib
import json

import httpx
import pytest
from fastapi import FastAPI

from backend.app import create_app
from backend.examples import ROOT, example_routes


def test_all_examples_preserve_exact_sources_and_do_not_seed(tmp_path):
    paths = sorted(ROOT.rglob("*.json"))
    before = {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}

    async def scenario():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(tmp_path)),
            base_url="http://127.0.0.1:6176",
        ) as c:
            rows = (await c.get("/api/authoring/examples")).json()["items"]
            assert len(rows) == 13
            assert len({r["id"] for r in rows}) == 13
            for row in rows:
                original = json.loads(
                    (ROOT / f"{row['id']}.json").read_text(encoding="utf-8")
                )
                assert row["instruction"] == original["original_instruction"]
                assert not row["new_version_verified"]
                assert row["creation_mode"] == "regenerate_from_description"
                assert (
                    await c.get(f"/api/authoring/examples/{row['id']}")
                ).json() == row
                source = (
                    await c.get(f"/api/authoring/examples/{row['id']}/source/execution")
                ).json()
                assert source["document"] == original
                assert (
                    source["sha256"]
                    == row["source_sha256"]
                    == before[ROOT / f"{row['id']}.json"]
                )
                editor = await c.get(
                    f"/api/authoring/examples/{row['id']}/source/editor"
                )
                assert editor.status_code == (
                    200 if row["has_editor_document"] else 404
                )
            assert [r["id"][:3] for r in rows if r["has_editor_document"]] == [
                "P09",
                "P10",
            ]
            assert (await c.get("/api/authoring/skills")).json() == []
            for path in (
                "../.env",
                "P00_other",
                "P14_other",
                "P09_no_helmet/source/secret",
                "P09_fake",
            ):
                assert (
                    await c.get("/api/authoring/examples/" + path)
                ).status_code == 404

    asyncio.run(scenario())
    assert before == {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    assert not (tmp_path / "generations").exists()


@pytest.mark.parametrize("content", ["bad JSON", "[]", '{"display_name":"缺少描述"}'])
def test_corrupt_source_blocks_without_replacement(tmp_path, content):
    (tmp_path / "P01_test.json").write_text(content, encoding="utf-8")
    app = FastAPI()
    app.include_router(example_routes(tmp_path))

    async def scenario():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as c:
            assert (await c.get("/api/authoring/examples")).status_code == 503

    asyncio.run(scenario())


def test_reference_lineage_is_saved_and_reloaded_without_running(tmp_path):
    async def scenario():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(tmp_path)),
            base_url="http://127.0.0.1:6176",
        ) as c:
            source = (await c.get("/api/authoring/examples/P13_bridge_damage")).json()
            payload = {
                "creation_id": "f" * 32,
                "document": {
                    "display_name": "参考来源测试",
                    "reference_example": {
                        "id": source["id"],
                        "name": source["name"],
                        "source_sha256": source["source_sha256"],
                        "creation_mode": "regenerate_from_description",
                    },
                },
            }
            row = (
                await c.post("/api/authoring/skills/from-draft", json=payload)
            ).json()
            assert (
                row["document"]["reference_example"]
                == payload["document"]["reference_example"]
            )
            assert not row["validation"]["can_run"]
            assert (
                await c.get("/api/authoring/skills/" + row["skill_id"])
            ).json() == row
            assert (
                await c.post("/api/authoring/skills/from-draft", json=payload)
            ).json() == row

    asyncio.run(scenario())

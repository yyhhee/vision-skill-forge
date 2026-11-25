"""Read-only discovery of bundled legacy examples, never a runtime/template fallback."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
import anyio

from .saved_examples import LoadExample, SavedExamples
from .authoring.schema import AuthoringDraft, SavedDraft
from .authoring.validation import validate_draft

ROOT = Path(__file__).resolve().parents[1] / "presets_v2"
CASE_ID = re.compile(r"P(?:0[1-9]|1[0-3])_[a-z0-9_]+\Z")


def source_file(case_id: str, kind: str, root: Path = ROOT) -> Path:
    if not CASE_ID.fullmatch(case_id) or kind not in {"execution", "editor"}:
        raise HTTPException(404, "未找到这个内置案例资料。")
    base = root if kind == "execution" else root / "editor_documents"
    path = (base / f"{case_id}.json").resolve()
    if not path.is_relative_to(root.resolve()) or not path.is_file():
        raise HTTPException(404, "这个案例没有提供对应原文件；不会重建或补造配置。")
    return path


def read_source(case_id: str, kind: str, root: Path = ROOT) -> dict[str, Any]:
    raw = source_file(case_id, kind, root).read_bytes()
    try:
        document = json.loads(raw)
    except (ValueError, UnicodeError):
        raise HTTPException(
            503, "案例原文件无法解析，已停止读取；不会替换为其它案例。"
        ) from None
    if not isinstance(document, dict):
        raise HTTPException(503, "案例原文件不是配置对象，已停止读取。")
    return {"sha256": hashlib.sha256(raw).hexdigest(), "document": document}


def example_summary(case_id: str, root: Path = ROOT) -> dict[str, Any]:
    source = read_source(case_id, "execution", root)
    doc = source["document"]
    name, instruction = doc.get("display_name"), doc.get("original_instruction")
    inputs = doc.get("input")
    media = inputs.get("accept") if isinstance(inputs, dict) else None
    if (
        not isinstance(name, str)
        or not name.strip()
        or not isinstance(instruction, str)
        or not instruction.strip()
        or not isinstance(media, list)
        or not media
        or any(m not in {"image", "video"} for m in media)
    ):
        raise HTTPException(503, "案例元数据不完整，不能用于新建；原文件仍保留。")
    editor = root / "editor_documents" / f"{case_id}.json"
    return {
        "id": case_id,
        "name": name,
        "instruction": instruction,
        "media": media,
        "source_sha256": source["sha256"],
        "has_editor_document": editor.is_file()
        and editor.resolve().is_relative_to(root.resolve()),
        "new_version_verified": False,
        "creation_mode": "regenerate_from_description",
        "boundary": "保留原配置供核对；按原描述调用当前LLM生成新草稿，不是原执行图无损迁移。新版效果须重新验证。",
    }


def example_routes(root: Path = ROOT, *, saved: SavedExamples | None = None) -> APIRouter:
    router = APIRouter(prefix="/api/authoring/examples")

    @router.get("")
    async def examples() -> dict[str, list[dict[str, Any]]]:
        items = [
                example_summary(p.stem, root)
                for p in sorted(root.glob("P*.json"))
                if CASE_ID.fullmatch(p.stem)
            ]
        if saved:
            rows = {row["skill_id"]: row for row in await saved.store.list()}
            def describe():
                for item in items:
                    item["saved_template"] = saved.summary(saved.bundle(item["id"]), rows)
            await anyio.to_thread.run_sync(describe)
        return {"items": items}

    @router.get("/{case_id}")
    async def example(case_id: str) -> dict[str, Any]:
        item = example_summary(case_id, root)
        if saved:
            rows = {row["skill_id"]: row for row in await saved.store.list()}
            item["saved_template"] = await anyio.to_thread.run_sync(lambda: saved.summary(saved.bundle(case_id), rows))
        return item

    if saved:
        @router.post("/{case_id}/load", response_model=SavedDraft)
        async def load(case_id: str, payload: LoadExample):
            row = await saved.load(case_id, payload)
            document = AuthoringDraft.model_validate(row["document"])
            return SavedDraft(**{**row, "document": document, "validation": validate_draft(document, saved.catalog)})

    @router.get("/{case_id}/source/{kind}")
    def source(case_id: str, kind: str) -> dict[str, Any]:
        return read_source(case_id, kind, root)

    return router

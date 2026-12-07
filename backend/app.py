from __future__ import annotations

import json
import os
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry

from .authoring.compilation import CompilationReport, compile_draft
from .authoring.schema import (
    AuthoringDraft,
    CreateDraft,
    CreateFromDraft,
    SavedDraft,
    SaveDraft,
)
from .authoring.store import DraftStore, MissingDraft, RevisionConflict
from .authoring.validation import result_kinds_for, validate_draft
from .examples import example_routes
from .generation import Generator, PlannerConnection, generation_routes
from .images.model import ModelConnection
from .images.routes import image_lifespan, image_routes
from .images.service import ImageRuns
from .process_evidence import ProcessEvidence, process_evidence_routes
from .runtime_status import runtime_routes
from .saved_examples import CopySkill, SavedExamples
from .videos.routes import video_lifespan, video_routes
from .videos.service import VideoRuns


class BodyLimit:
    def __init__(self, app, limit: int = 1_000_000):
        self.app, self.limit = app, limit

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] not in {"POST", "PUT"}:
            return await self.app(scope, receive, send)
        limit = 100*1024*1024 if scope.get("path") == "/api/authoring/video-media" else 10 * 1024 * 1024 if scope.get("path") == "/api/authoring/media" else self.limit
        chunks, size = [], 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            size += len(message.get("body", b""))
            if size > limit:
                return await JSONResponse({"message": "视频超过100MB，未上传。" if limit == 100*1024*1024 else "图片超过10MB，未上传。" if limit != self.limit else "草稿文件超过1MB，未保存。"}, status_code=413)(scope, receive, send)
            chunks.append(message)
            if not message.get("more_body", False):
                break

        async def replay():
            return chunks.pop(0) if chunks else await receive()

        await self.app(scope, replay, send)


def create_app(data_root: Path | None = None, *, model_connection: ModelConnection | None = None, detector_factory=None, planner_connection: PlannerConnection | None = None, planner_completion=None) -> FastAPI:
    """Local authoring, one-call generation, deterministic compile and image checks."""
    app = FastAPI(title="Vision Skill Forge — Authoring API", version="0.2.0")
    app.add_middleware(BodyLimit)
    registry = build_default_registry()
    catalog = build_business_capability_registry(registry)
    root = data_root or Path(os.environ.get("VSF_AUTHORING_DATA", str(Path(__file__).resolve().parents[1] / "data" / "authoring")))
    store = DraftStore(root)
    connection = model_connection if model_connection is not None else ModelConnection.from_environment()
    images = ImageRuns(root, store, registry, catalog, connection, **({"detector_factory":detector_factory} if detector_factory else {}))
    videos = VideoRuns(root, store, registry, catalog, connection, image_runs=images, **({"detector_factory": detector_factory} if detector_factory else {}))
    @asynccontextmanager
    async def media_lifespan(app):
        async with image_lifespan(images)(app), video_lifespan(videos)(app):
            yield
    app.router.lifespan_context = media_lifespan
    app.include_router(image_routes(images))
    app.state.image_runs = images
    app.state.video_runs = videos
    app.include_router(video_routes(videos))
    process = ProcessEvidence(images, videos)
    app.state.process_evidence = process
    app.include_router(process_evidence_routes(process))
    generator = Generator(root, registry, catalog, planner_connection or PlannerConnection.from_environment(), planner_completion)
    app.include_router(generation_routes(generator))
    app.include_router(example_routes(saved=SavedExamples(store, registry, catalog)))
    app.include_router(runtime_routes(registry, catalog))

    @app.middleware("http")
    async def local_boundary(request: Request, call_next):
        if request.url.hostname not in {"127.0.0.1", "localhost", "testserver"}:
            return JSONResponse({"message": "当前草稿服务仅允许本机访问。"}, status_code=403)
        origin = request.headers.get("origin")
        if origin and origin not in {"http://127.0.0.1:6175", "http://localhost:6175", "http://127.0.0.1:6176", "http://localhost:6176"}:
            return JSONResponse({"message": "请求来源未获准访问本机草稿服务。"}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        # Never echo a rejected secret/oversized input in FastAPI's default detail.
        return JSONResponse({"message": "草稿结构无效，原文件未覆盖。", "issues": [{"path": ".".join(str(p) for p in e["loc"]), "message": e["msg"]} for e in exc.errors()]}, status_code=422)

    @app.exception_handler(sqlite3.Error)
    @app.exception_handler(json.JSONDecodeError)
    @app.exception_handler(OSError)
    async def storage_unavailable(request: Request, exc: Exception):
        return JSONResponse({"message": "服务端草稿存储暂不可用，未确认保存成功。请保留当前输入并检查存储；不会回退为演示数据。"}, status_code=503)

    def result(row: dict) -> SavedDraft:
        document = AuthoringDraft.model_validate(row["document"])
        return SavedDraft(**{**row, "document": document, "validation": validate_draft(document, catalog)})

    @app.get("/api/authoring/health")
    async def health():
        return {"status": "ready", "mode": "authoring_generation_and_image_validation", "models_called": False, "model_probe": False}

    @app.get("/api/authoring/capabilities")
    async def capabilities():
        return {"schema_version": "authoring.1", "items": [{**d.model_dump(mode="json"), "authoring_result_kinds": result_kinds_for(d.output_value_type)} for d in catalog.definitions() if d.orchestration_slot == "condition"]}

    @app.get("/api/authoring/skills", response_model=list[SavedDraft])
    async def list_skills():
        return [result(row) for row in await store.list()]

    @app.post("/api/authoring/skills", response_model=SavedDraft, status_code=201)
    async def create_skill(payload: CreateDraft):
        document = AuthoringDraft(display_name=payload.display_name, media_requirement=payload.media_requirement)
        return result(await store.create(document))

    @app.get("/api/authoring/skills/{skill_id}", response_model=SavedDraft)
    async def get_skill(skill_id: str):
        try:
            return result(await store.get(skill_id))
        except MissingDraft:
            raise HTTPException(404, "未找到服务端技能；不会替换为演示模板。") from None

    @app.delete("/api/authoring/skills/{skill_id}")
    async def delete_skill(skill_id: str, expected_revision: int = Query(ge=1)):
        try:
            await store.delete(skill_id, expected_revision)
            return {"deleted": True}
        except MissingDraft:
            raise HTTPException(404, "技能已不存在，请刷新技能库。") from None
        except RevisionConflict:
            raise HTTPException(409, "技能已被修改，请刷新后重新确认删除。") from None

    @app.post("/api/authoring/skills/from-draft", response_model=SavedDraft, status_code=201)
    async def create_from_draft(payload: CreateFromDraft):
        report = validate_draft(payload.document, catalog)
        if any(i.code.startswith("duplicate") for i in report.issues):
            raise HTTPException(422, "草稿标识重复，未新建技能。")
        try:
            return result(await store.create(payload.document, payload.creation_id))
        except RevisionConflict:
            raise HTTPException(409, "此新建请求已保存过其它内容，请先重新加载服务器列表核对；未覆盖。") from None

    @app.put("/api/authoring/skills/{skill_id}", response_model=SavedDraft)
    async def save_skill(skill_id: str, payload: SaveDraft):
        try:
            return result(await store.save(skill_id, payload.document, payload.expected_revision))
        except MissingDraft:
            raise HTTPException(404, "未找到服务端技能，未保存。") from None
        except RevisionConflict:
            raise HTTPException(409, "服务器已有新版本。当前输入仍保留，请先导出备份，再显式重新加载；未覆盖服务器。") from None

    @app.post("/api/authoring/skills/{skill_id}/copy", response_model=SavedDraft, status_code=201)
    async def copy_skill(skill_id: str, payload: CopySkill):
        try:
            return result(await store.copy(skill_id, payload.expected_revision, payload.request_id, payload.display_name))
        except MissingDraft:
            raise HTTPException(404, "原技能不存在，未建立副本；请先重新读取技能库。") from None
        except RevisionConflict:
            raise HTTPException(409, "原技能已有新版本或副本请求已使用，请重新读取后另存；未覆盖任何技能。") from None

    @app.post("/api/authoring/validate")
    async def validate_skill(document: AuthoringDraft):
        return validate_draft(document, catalog)

    @app.post("/api/authoring/preview")
    async def preview_skill(document: AuthoringDraft) -> dict:
        """Canonical import preview, with no database write or compilation."""
        return {"document": document.model_dump(mode="json"), "validation": validate_draft(document, catalog)}

    @app.post("/api/authoring/compile", response_model=CompilationReport)
    def compile_skill(document: AuthoringDraft, media_kind: Literal['image','video'] | None = None) -> CompilationReport:
        """Compile current input in a worker thread, without storage or model calls."""
        return compile_draft(document, registry, catalog, media_kind=media_kind)

    return app

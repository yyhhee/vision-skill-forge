"""Local image endpoints; browser cannot submit paths, executables or model URLs."""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import Annotated, Any

import anyio
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse

from ..authoring.store import MissingDraft
from .service import ImageRuns, RunBlocked, StartImageRun
from .storage import ImageInputError


def image_routes(service: ImageRuns) -> APIRouter:
    router = APIRouter(prefix="/api/authoring")

    @router.get("/vision")
    async def model_status() -> dict[str, Any]:
        return service.connection.public()

    @router.post("/media", status_code=201)
    async def upload(request: Request) -> dict[str, Any]:
        if request.headers.get("content-type", "").split(";")[0] not in {
            "image/png",
            "image/jpeg",
            "image/webp",
        }:
            raise HTTPException(
                415, "请选择PNG、JPEG或WebP图片；不接受文件路径、URL或视频。"
            )
        try:
            return await anyio.to_thread.run_sync(
                service.images.upload, await request.body()
            )
        except ImageInputError as exc:
            raise HTTPException(422, str(exc)) from None

    @router.get("/media/{media_id}")
    async def media_metadata(media_id: str) -> dict[str, Any]:
        try:
            return await anyio.to_thread.run_sync(service.images.verify, media_id)
        except FileNotFoundError:
            raise HTTPException(
                404, "原图不存在；请重新选择原图，已保存的标注不会被替换。"
            ) from None
        except ImageInputError as exc:
            raise HTTPException(422, str(exc)) from None

    @router.get("/media/{media_id}/image")
    async def original(media_id: str) -> FileResponse:
        try:
            await anyio.to_thread.run_sync(service.images.verify, media_id)
            return FileResponse(
                service.images.image_path(media_id),
                media_type="image/png",
                headers={"X-Content-Type-Options": "nosniff"},
            )
        except FileNotFoundError:
            raise HTTPException(404, "图片不存在；不会替换为示例图片。") from None
        except ImageInputError as exc:
            raise HTTPException(422, str(exc)) from None

    @router.post("/image-runs", status_code=202)
    async def start(payload: StartImageRun) -> dict[str, Any]:
        try:
            return await service.start(payload)
        except (MissingDraft, FileNotFoundError):
            raise HTTPException(404, "技能或图片不存在；未调用模型。") from None
        except RunBlocked as exc:
            raise HTTPException(exc.status, str(exc)) from None
        except ImageInputError as exc:
            raise HTTPException(422, str(exc)) from None

    @router.get("/image-runs")
    async def list_runs(
        skill_id: Annotated[str | None, Query(pattern=r"^skill_[0-9a-f]{32}$")] = None,
    ) -> list[dict[str, Any]]:
        return await anyio.to_thread.run_sync(service.list, skill_id)

    @router.get("/image-runs/{run_id}")
    async def get_run(run_id: str) -> dict[str, Any]:
        try:
            return await anyio.to_thread.run_sync(service.read, run_id)
        except FileNotFoundError:
            raise HTTPException(
                404, "未找到真实运行记录；不会替换为模拟记录。"
            ) from None

    @router.get("/image-runs/{run_id}/annotations/{node_id}")
    async def annotated(run_id: str, node_id: str) -> FileResponse:
        try:
            row = await anyio.to_thread.run_sync(service.read, run_id)
            if (
                row["status"] != "succeeded"
                or node_id not in {r.get("render_node_id") for r in row["results"]}
                or not node_id.startswith("step_")
                or not node_id[5:].isdigit()
            ):
                raise FileNotFoundError
            return FileResponse(
                service.path(run_id) / "artifacts" / f"{node_id}.png",
                media_type="image/png",
                headers={"X-Content-Type-Options": "nosniff"},
            )
        except FileNotFoundError:
            raise HTTPException(404, "当前结果没有已完成的标注图片。") from None

    return router


def image_lifespan(
    service: ImageRuns,
) -> Callable[[FastAPI], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        await anyio.to_thread.run_sync(service.recover)
        yield
        # Do not abandon a billable request when a browser tab closes. On an
        # actual process interruption, next startup marks the journal interrupted.
        if service.tasks:
            import asyncio

            await asyncio.gather(*service.tasks, return_exceptions=True)

    return lifespan

"""Local file-only video verification API; no client paths, URLs or executables."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Annotated

import anyio
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse

from ..authoring.store import MissingDraft
from ..images.service import RunBlocked
from ..images.storage import ImageInputError
from .service import StartVideoRun, VideoRuns
from .storage import VideoInputError


def video_routes(service: VideoRuns) -> APIRouter:
    router = APIRouter(prefix="/api/authoring")

    @router.post("/video-media", status_code=201)
    async def upload(request: Request):
        if request.headers.get("content-type", "").split(";")[0] not in {
            "video/mp4",
            "video/quicktime",
            "video/x-msvideo",
            "video/webm",
        }:
            raise HTTPException(
                415, "请选择MP4、MOV、AVI或WebM视频文件；不接受路径或网络地址。"
            )
        try:
            return await anyio.to_thread.run_sync(
                service.videos.upload, await request.body()
            )
        except (VideoInputError, ImageInputError) as exc:
            raise HTTPException(422, str(exc)) from None

    @router.get("/video-media/{video_id}")
    async def metadata(video_id: str):
        try:
            return await anyio.to_thread.run_sync(service.videos.verify, video_id)
        except FileNotFoundError:
            raise HTTPException(
                404, "原视频不存在；请重新上传，不会替换为演示视频。"
            ) from None
        except (VideoInputError, ImageInputError) as exc:
            raise HTTPException(422, str(exc)) from None

    @router.get("/video-media/{video_id}/preview")
    async def preview(video_id: str):
        try:
            path = await anyio.to_thread.run_sync(service.videos.preview_path, video_id)
            return FileResponse(
                path,
                media_type="image/png",
                headers={"X-Content-Type-Options": "nosniff"},
            )
        except FileNotFoundError:
            raise HTTPException(404, "视频首帧不存在，请重新上传。") from None
        except (VideoInputError, ImageInputError) as exc:
            raise HTTPException(422, str(exc)) from None

    @router.get("/video-media/{video_id}/video")
    async def original_video(video_id: str):
        try:
            await anyio.to_thread.run_sync(service.videos.verify, video_id)
            content_type = await anyio.to_thread.run_sync(
                service.videos.content_type, video_id
            )
            return FileResponse(
                service.videos.original_path(video_id),
                media_type=content_type,
                headers={"X-Content-Type-Options": "nosniff"},
            )
        except FileNotFoundError:
            raise HTTPException(
                404, "原视频不存在，请重新上传；不会替换为其它视频。"
            ) from None
        except (VideoInputError, ImageInputError) as exc:
            raise HTTPException(422, str(exc)) from None

    @router.post("/video-runs", status_code=202)
    async def start(payload: StartVideoRun):
        try:
            return await service.start(payload)
        except (MissingDraft, FileNotFoundError):
            raise HTTPException(404, "技能或视频不存在，未调用模型。") from None
        except RunBlocked as exc:
            raise HTTPException(exc.status, str(exc)) from None
        except (VideoInputError, ImageInputError) as exc:
            raise HTTPException(422, str(exc)) from None

    @router.get("/video-runs")
    async def list_runs(
        skill_id: Annotated[str | None, Query(pattern=r"^skill_[0-9a-f]{32}$")] = None,
    ):
        return await anyio.to_thread.run_sync(service.list, skill_id)

    @router.get("/video-runs/{run_id}")
    async def get_run(run_id: str):
        try:
            return await anyio.to_thread.run_sync(service.read, run_id)
        except FileNotFoundError:
            raise HTTPException(404, "未找到这个视频运行记录，不会重新推理。") from None

    @router.get("/video-runs/{run_id}/artifacts/{node_id}")
    async def artifact(run_id: str, node_id: str):
        try:
            path, content_type = await anyio.to_thread.run_sync(
                service.artifact_path, run_id, node_id
            )
            if not path.is_file():
                raise FileNotFoundError
            return FileResponse(
                path,
                media_type=content_type,
                headers={"X-Content-Type-Options": "nosniff"},
            )
        except FileNotFoundError:
            raise HTTPException(404, "当前结果没有已完成的标注媒体。") from None

    @router.get("/video-runs/{run_id}/posters/{node_id}")
    async def poster(run_id: str, node_id: str):
        try:
            path, content_type = await anyio.to_thread.run_sync(
                service.artifact_path, run_id, node_id, True
            )
            if not path.is_file():
                raise FileNotFoundError
            return FileResponse(
                path,
                media_type=content_type,
                headers={"X-Content-Type-Options": "nosniff"},
            )
        except FileNotFoundError:
            raise HTTPException(404, "当前结果没有已完成的视频首帧。") from None

    return router


def video_lifespan(service: VideoRuns):
    @asynccontextmanager
    async def lifespan(app):
        await anyio.to_thread.run_sync(service.recover)
        yield
        if service.tasks:
            await asyncio.gather(*service.tasks, return_exceptions=True)

    return lifespan

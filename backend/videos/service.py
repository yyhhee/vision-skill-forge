"""One whole-plan, bounded real video verification with immutable evidence."""

from __future__ import annotations

import asyncio
import hashlib
import math
import re
import shutil
import subprocess
import time
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import anyio
import cv2
from pydantic import Field

from core.context import ExecutionServices, ObjectSet, RenderedMedia
from core.executor import ExecutionEngine
from core.schema import StrictModel
from operators import build_default_implementations

from ..authoring.compilation import CompilationArtifact, compile_draft, fingerprint
from ..authoring.schema import AuthoringDraft
from ..authoring.store import DraftStore
from ..images.model import (
    ModelConnection,
    ModelProtocolError,
    RecordingRex,
    protocol_error_message,
    request_settings_for_spec,
)
from ..images.service import ImageRuns, JournaledDetector, RunBlocked, stamp
from ..images.storage import opaque_path, read_json, write_json
from ..process_evidence import capture_process_evidence, unavailable_capture
from .storage import MAX_SAMPLED_PIXELS, VideoInputError, VideoStorage

MAX_VIDEO_MODEL_CALLS = 300
MAX_OUTPUT_BYTES = 200 * 1024 * 1024
_NODE_ID = re.compile(r"^step_[0-9]+$")


def _file_digest(path: Path, limit: int = MAX_OUTPUT_BYTES) -> str:
    if not 0 < path.stat().st_size <= limit:
        raise OSError("artifact size invalid")
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


class StartVideoRun(StrictModel):
    skill_id: str = Field(pattern=r"^skill_[0-9a-f]{32}$")
    expected_revision: int = Field(ge=1, strict=True)
    document_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    video_id: str = Field(pattern=r"^video_[0-9a-f]{32}$")
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class VideoBudgetError(ValueError):
    pass


class VideoEncodingError(ValueError):
    pass


def _ffmpeg_executable() -> str | None:
    try:
        import imageio_ffmpeg

        executable = imageio_ffmpeg.get_ffmpeg_exe()
        if Path(executable).is_file():
            return executable
    except (ImportError, RuntimeError, OSError):
        pass
    return shutil.which("ffmpeg")


def _video_codec(path: Path) -> str:
    capture = cv2.VideoCapture(str(path))
    try:
        if not capture.isOpened():
            raise VideoEncodingError("annotated video could not be decoded")
        fourcc = int(capture.get(cv2.CAP_PROP_FOURCC))
        return "".join(
            chr((fourcc >> (8 * index)) & 0xFF) for index in range(4)
        ).lower()
    finally:
        capture.release()


def _browser_video(raw: Path) -> Path:
    """Keep raw output; only a checked H.264 result is advertised as playable."""
    if _video_codec(raw) in {"avc1", "h264"}:
        return raw
    executable = _ffmpeg_executable()
    if not executable:
        raise VideoEncodingError("no H264 encoder available")
    browser = raw.with_name(raw.stem + ".browser.mp4")
    try:
        subprocess.run(
            [
                executable,
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(raw),
                "-map",
                "0:v:0",
                "-an",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(browser),
            ],
            check=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=90,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if _video_codec(browser) not in {"avc1", "h264"}:
            raise VideoEncodingError("browser codec verification failed")
        return browser
    except (OSError, subprocess.SubprocessError, VideoEncodingError):
        raise VideoEncodingError("H264 encoding unavailable") from None


def sampling_contract(
    artifact: CompilationArtifact, media: dict[str, Any]
) -> dict[str, Any]:
    """Verify the explicit plan's finite work before consuming inference resources."""
    samples = [
        node
        for node in artifact.spec.nodes
        if node.enabled and node.op.startswith("video.sample@")
    ]
    if len(samples) != 1:
        raise RunBlocked("视频计划需要且只能包含一个明确的抽帧步骤；未调用模型。", 422)
    p = samples[0].params
    fps, end, limit, start = (
        p.get("fps"),
        p.get("end_seconds"),
        p.get("max_frames"),
        p.get("start_seconds", 0),
    )
    if (
        p.get("mode") != "fps"
        or isinstance(fps, bool)
        or not isinstance(fps, (int, float))
        or not math.isfinite(fps)
        or not 0 < fps <= 10
        or isinstance(end, bool)
        or not isinstance(end, (int, float))
        or not math.isfinite(end)
        or not 0 < end <= 120
        or isinstance(limit, bool)
        or not isinstance(limit, int)
        or not 1 <= limit <= 300
        or isinstance(start, bool)
        or not isinstance(start, (int, float))
        or not math.isfinite(start)
        or not 0 <= start < end
    ):
        raise RunBlocked(
            "视频抽帧须明确设置每秒帧数、处理时长和最大帧数，且不超过10帧/秒、120秒和300帧；未调用模型。",
            422,
        )
    first = round(start * media["fps"])
    stop = min(media["frame_count"], round(end * media["fps"]))
    step = max(1, round(media["fps"] / fps))
    indices = list(range(first, stop, step))[:limit]
    if not indices:
        raise RunBlocked("所选采样范围没有可读取的视频帧，请修改时间范围。", 422)
    render_count = sum(node.op.startswith("output.draw@") for node in artifact.spec.nodes if node.enabled)
    if len(indices) * media["width"] * media["height"] * max(1, render_count) > MAX_SAMPLED_PIXELS:
        raise RunBlocked(
            "本次采样及标注输出总量超过12800万像素，请减少输出数量、最大采样帧数或处理时长；未调用模型。",
            422,
        )
    width, height = media["width"], media["height"]
    for node in artifact.spec.nodes:
        if not node.enabled:
            continue
        if (
            node.op.startswith("image.resize@")
            and node.params.get("mode") == "long_side"
        ):
            side = node.params.get("long_side")
            if (
                isinstance(side, (int, float))
                and not isinstance(side, bool)
                and side > 0
            ):
                ratio = side / max(width, height)
                width, height = (
                    max(1, round(width * ratio)),
                    max(1, round(height * ratio)),
                )
    multiplier = 1
    for node in artifact.spec.nodes:
        if not node.enabled or not node.op.startswith("image.tile@"):
            continue
        tile = node.params
        tw, th = tile.get("tile_width"), tile.get("tile_height")
        ox, oy = tile.get("overlap_x"), tile.get("overlap_y")
        if (
            any(
                isinstance(value, bool) or not isinstance(value, (int, float))
                for value in (tw, th, ox, oy)
            )
            or tw <= 0
            or th <= 0
            or not 0 <= ox <= 0.8
            or not 0 <= oy <= 0.8
        ):
            raise RunBlocked("切片大小或重叠比例无效，未调用模型。", 422)
        # A conservative upper bound; it never lowers a configured number of tiles.
        columns = 1 + max(0, math.ceil((width - tw) / max(1, int(tw * (1 - ox)))))
        rows = 1 + max(0, math.ceil((height - th) / max(1, int(th * (1 - oy)))))
        multiplier *= columns * rows + int(bool(tile.get("include_full_frame")))
    grounds = sum(
        node.enabled and node.op.startswith("rex.ground@")
        for node in artifact.spec.nodes
    )
    estimated_calls = len(indices) * multiplier * grounds
    if estimated_calls > MAX_VIDEO_MODEL_CALLS:
        raise RunBlocked(
            "当前采样及切片配置预计超过300次视觉请求，请减少采样或切片；未调用模型。",
            422,
        )
    return {
        "sample_node_id": samples[0].id,
        "source_fps": media["fps"],
        "source_duration": media["duration"],
        "requested_fps": fps,
        "effective_sample_fps": media["fps"] / step,
        "requested_end_seconds": end,
        "maximum_frames": limit,
        "expected_frame_indices": indices,
        "expected_frames": len(indices),
        "estimated_max_model_calls": estimated_calls,
        "limited_by_max_frames": len(range(first, stop, step)) > limit,
        "limited_by_duration": stop < media["frame_count"],
    }


class VideoRuns:
    def __init__(
        self,
        root: Path,
        store: DraftStore,
        registry,
        catalog,
        connection: ModelConnection,
        detector_factory: Callable[[ModelConnection], Any] = RecordingRex,
        image_runs: ImageRuns | None = None,
        compiler: Callable = compile_draft,
    ) -> None:
        self.root, self.store, self.registry, self.catalog = (
            root,
            store,
            registry,
            catalog,
        )
        self.connection, self.detector_factory, self.compiler = (
            connection,
            detector_factory,
            compiler,
        )
        self.videos = VideoStorage(root)
        self.image_runs = image_runs
        self.lock = image_runs.lock if image_runs else asyncio.Lock()
        self.tasks: set[asyncio.Task[None]] = set()
        self.active = False
        self.unavailable: set[str] = set()

    def path(self, run_id: str) -> Path:
        return opaque_path(self.root / "video-runs", run_id, "run")

    def read(self, run_id: str) -> dict[str, Any]:
        if run_id in self.unavailable:
            raise OSError("video journal unavailable")
        row = read_json(self.path(run_id) / "run.json")
        if (
            row.get("run_id") != run_id
            or row.get("schema_version") != "video-run.1"
            or row.get("status")
            not in {"queued", "running", "succeeded", "failed", "interrupted"}
        ):
            raise OSError("invalid video journal")
        if (
            not re.fullmatch(r"skill_[0-9a-f]{32}", str(row.get("skill_id", "")))
            or not isinstance(row.get("revision"), int)
            or isinstance(row.get("revision"), bool)
            or row["revision"] < 1
        ):
            raise OSError("invalid video run identity")
        try:
            timestamp = datetime.fromisoformat(row["created_at"])
            if (
                timestamp.utcoffset() is None
                or not isinstance(row["display_name"], str)
                or not row["display_name"].strip()
                or row.get("media_kind") != "video"
            ):
                raise ValueError
            calls = row.get("model_calls")
            if (
                isinstance(calls, bool)
                or not isinstance(calls, int)
                or not 0 <= calls <= MAX_VIDEO_MODEL_CALLS
            ):
                raise ValueError
        except (ValueError, TypeError, KeyError):
            raise OSError("invalid video run metadata") from None
        return row

    def list(self, skill_id: str | None = None) -> list[dict[str, Any]]:
        rows = [
            self.read(path.parent.name)
            for path in (self.root / "video-runs").glob("run_*/run.json")
        ]
        return [
            {
                key: row[key]
                for key in (
                    "run_id",
                    "status",
                    "skill_id",
                    "revision",
                    "display_name",
                    "created_at",
                    "media_kind",
                )
            }
            for row in sorted(
                rows,
                key=lambda item: (
                    datetime.fromisoformat(item["created_at"]).timestamp(),
                    item["run_id"],
                ),
                reverse=True,
            )
            if skill_id is None or row["skill_id"] == skill_id
        ][:100]

    def recover(self) -> None:
        for path in (self.root / "video-runs").glob("run_*/run.json"):
            row = self.read(path.parent.name)
            if row["status"] in {"queued", "running"}:
                row.update(
                    status="interrupted",
                    finished_at=stamp(),
                    error={
                        "code": "process_interrupted",
                        "message": "上次服务在视频验证完成前停止；没有自动重新推理。",
                    },
                )
                write_json(path, row)

    async def start(self, request: StartVideoRun) -> dict[str, Any]:
        async with self.lock:
            run_id = "run_" + request.request_id
            if (self.path(run_id) / "run.json").exists():
                row = await anyio.to_thread.run_sync(self.read, run_id)
                if row["request"] != request.model_dump(mode="json"):
                    raise RunBlocked("此请求标识已用于另一个视频输入，未重复运行。")
                return row
            if self.active or self.image_runs and self.image_runs.active:
                raise RunBlocked("当前已有图片或视频正在处理，请等待完成。")
            saved = await self.store.get(request.skill_id)
            draft = AuthoringDraft.model_validate(saved["document"])
            if (
                saved["revision"] != request.expected_revision
                or fingerprint(draft.model_dump(mode="json")) != request.document_hash
            ):
                raise RunBlocked("保存版本已变化，请保存并重新检查配置后再运行。")
            report = await anyio.to_thread.run_sync(
                lambda: self.compiler(
                    draft, self.registry, self.catalog, media_kind="video"
                )
            )
            if not report.artifact:
                raise RunBlocked(
                    "当前保存草稿未通过视频编译，请处理配置问题；未调用模型。", 422
                )
            if not self.connection.configured:
                raise RunBlocked("视觉模型服务未配置，不会生成模拟结果。", 503)
            media = await anyio.to_thread.run_sync(self.videos.verify, request.video_id)
            artifact = report.artifact
            if "video" not in artifact.spec.input.accept:
                raise RunBlocked("当前计划不接受视频输入，未调用模型。", 422)
            self._check_scene(artifact, media)
            sampling = sampling_contract(artifact, media)
            row = {
                "schema_version": "video-run.1",
                "media_kind": "video",
                "run_id": run_id,
                "status": "queued",
                "skill_id": request.skill_id,
                "revision": saved["revision"],
                "display_name": draft.display_name,
                "created_at": stamp(),
                "finished_at": None,
                "request": request.model_dump(mode="json"),
                "media": media,
                "sampling": sampling,
                "sampled_timeline": [],
                "model": {**self.connection.public(), "request_settings": request_settings_for_spec(artifact.spec)},
                "video_encoding": {
                    "requested_codec": "h264",
                    "encoder_available": bool(_ffmpeg_executable()),
                },
                "artifact": artifact.model_dump(mode="json"),
                "results": [],
                "trace": [],
                "model_responses": [],
                "model_calls": 0,
                "elapsed_ms": 0,
                "error": None,
            }
            await anyio.to_thread.run_sync(self._create, row)
            self.active = True
            if self.image_runs:
                self.image_runs.active = True
            task = asyncio.create_task(self._execute(row, artifact))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
            return row.copy()

    @staticmethod
    def _check_scene(artifact: CompilationArtifact, media: dict[str, Any]) -> None:
        snapshot = artifact.draft_snapshot.model_dump(mode="json")
        profiles = snapshot.get("scene_profiles", [])
        selected = snapshot.get("active_scene_profile_id")
        scene = (
            next(
                (item for item in profiles if item["scene_profile_id"] == selected),
                None,
            )
            if selected
            else profiles[0]
            if len(profiles) == 1
            else None
        )
        if not scene or not any(
            collection.get("items") for collection in scene.get("collections", [])
        ):
            return
        source = scene.get("source_video")
        if not source or any(
            source.get(key) != media[key]
            for key in (
                "sha256",
                "width",
                "height",
                "frame_count",
                "fps",
                "duration",
                "bytes",
                "preview_frame_index",
            )
        ):
            raise RunBlocked(
                "当前区域或方向标注未绑定到这个视频，请选择已标注的原视频或重新标注。",
                422,
            )
        preview = scene.get("source_image")
        if not preview or any(
            preview.get(key) != media["preview_image"][key]
            for key in ("sha256", "pixel_image_sha256", "width", "height")
        ):
            raise RunBlocked(
                "当前标注图片不是这个视频的首帧，请重新关联视频并标注。", 422
            )

    def _create(self, row: dict[str, Any]) -> None:
        directory = self.path(row["run_id"])
        directory.mkdir(parents=True, exist_ok=False)
        write_json(directory / "run.json", row)

    async def _execute(
        self, row: dict[str, Any], artifact: CompilationArtifact
    ) -> None:
        try:
            await anyio.to_thread.run_sync(self._work, row, artifact)
        except Exception:
            self.unavailable.add(row["run_id"])
        finally:
            self.active = False
            if self.image_runs:
                self.image_runs.active = False

    def _work(self, row: dict[str, Any], artifact: CompilationArtifact) -> None:
        directory, started = self.path(row["run_id"]), time.perf_counter()
        detector: Any = None
        observed: JournaledDetector | None = None
        services = ExecutionServices(
            None,
            directory / "artifacts",
            {"run_id": row["run_id"], "media_asset_id": row["media"]["video_id"]},
        )
        row["status"] = "running"
        write_json(directory / "run.json", row)
        try:
            self.videos.verify(row["media"]["video_id"])
            detector = self.detector_factory(self.connection)

            def before_request(count: int) -> None:
                if count > MAX_VIDEO_MODEL_CALLS:
                    raise VideoBudgetError("video request budget exhausted")
                row["model_calls"] = count
                write_json(directory / "run.json", row)

            observed = JournaledDetector(detector, before_request)
            services.rex = observed
            implementations = build_default_implementations()
            sample_impl = implementations["video.sample@1.1"]

            def checked_sample(inputs, params, context, node_id):
                frames = sample_impl(inputs, params, context, node_id)
                expected = row["sampling"]["expected_frame_indices"]
                if [frame.frame_index for frame in frames.items] != expected or any(
                    abs(frame.timestamp - frame.frame_index / row["media"]["fps"])
                    > 1e-6
                    for frame in frames.items
                ):
                    raise VideoInputError(
                        "视频未完整提供所配置的采样帧；没有调用模型。"
                    )
                row["sampled_timeline"] = [
                    {"frame_index": frame.frame_index, "timestamp": frame.timestamp}
                    for frame in frames.items
                ]
                write_json(directory / "run.json", row)
                return frames

            implementations["video.sample@1.1"] = checked_sample
            result = ExecutionEngine(self.registry, implementations, services).execute(
                artifact.spec, self.videos.original_path(row["media"]["video_id"])
            )
            outputs = []
            for binding in artifact.output_bindings:
                value = result.values[binding["node_id"]]
                items = (
                    [
                        {
                            "id": item.id,
                            "label": item.label,
                            "phrase": item.phrase,
                            "bbox": list(item.bbox),
                            "frame_index": item.frame_index,
                            "timestamp": item.timestamp,
                            "source_node": item.source_node,
                        }
                        for item in value.items
                    ]
                    if isinstance(value, ObjectSet)
                    else [asdict(item) for item in value.items]
                )
                rendered = result.values.get(binding.get("render_node_id"))
                artifact_kind = None
                integrity = {}
                if isinstance(rendered, RenderedMedia):
                    path = Path(rendered.path).resolve()
                    if (
                        path.parent != services.output_dir.resolve()
                        or not path.is_file()
                        or path.stat().st_size > MAX_OUTPUT_BYTES
                    ):
                        raise OSError("invalid video artifact")
                    artifact_kind = rendered.kind
                    if rendered.kind == "video":
                        raw_path = path
                        path = _browser_video(raw_path)
                        integrity.update(
                            browser_codec="h264",
                            browser_playable=True,
                            raw_artifact_file=raw_path.name,
                        )
                    integrity["artifact_file"] = path.name
                    integrity.update(
                        artifact_sha256=_file_digest(path),
                        artifact_bytes=path.stat().st_size,
                    )
                    if rendered.kind == "video":
                        cap = cv2.VideoCapture(str(path))
                        try:
                            ok, poster = cap.read()
                            poster_path = (
                                services.output_dir
                                / f"{binding['render_node_id']}.poster.png"
                            )
                            if not ok or not cv2.imwrite(str(poster_path), poster):
                                raise OSError("video poster unavailable")
                            integrity["poster_sha256"] = _file_digest(poster_path)
                        finally:
                            cap.release()
                outputs.append(
                    {
                        **binding,
                        "items": items,
                        "render_node_id": binding.get("render_node_id"),
                        "artifact_kind": artifact_kind,
                        **integrity,
                    }
                )
            try:
                process_evidence = capture_process_evidence(directory, row, artifact, result)
            except Exception:  # noqa: BLE001 - diagnostic capture cannot fail a successful run.
                process_evidence = unavailable_capture()
            row.update(
                status="succeeded",
                results=outputs,
                process_evidence=process_evidence,
                trace=[asdict(entry) for entry in result.trace],
            )
        except Exception as exc:
            failures = services.state.get("failure_trace", [])
            model_step = bool(
                failures and failures[-1].operator.startswith("rex.ground@")
            )
            code = (
                "model_protocol"
                if isinstance(exc, ModelProtocolError)
                else "video_encode"
                if isinstance(exc, VideoEncodingError)
                else "request_budget"
                if isinstance(exc, VideoBudgetError)
                else "video_decode"
                if isinstance(exc, VideoInputError)
                else "model_connection"
                if model_step
                else "execution"
            )
            diagnostic = (
                exc.diagnostics if isinstance(exc, ModelProtocolError) else None
            )
            row.update(
                status="failed",
                results=[],
                trace=[
                    {**asdict(entry), "error": "执行步骤失败" if entry.error else None}
                    for entry in failures
                ],
                error={
                    "code": code,
                    "message": protocol_error_message(diagnostic)
                    if diagnostic
                    else {
                        "video_encode": "模型已执行，但标注视频无法编码为浏览器支持的H.264；已保留原始记录，未生成可用预览。",
                        "request_budget": "实际视觉请求超过300次，已停止且未接受部分结果，请减少采样或切片。",
                        "video_decode": "视频无法完整读取所配置的帧，请重新上传或转换视频。",
                        "model_connection": "视觉模型请求失败或超时，未生成视频结果。",
                    }.get(code, "视频原子执行失败，请检查失败步骤；未生成业务结果。"),
                    **({"diagnostics": diagnostic} if diagnostic else {}),
                },
            )
        finally:
            if detector is not None:
                row["model_calls"] = min(
                    observed.calls if observed else 0, MAX_VIDEO_MODEL_CALLS
                )
                row["model_responses"] = getattr(detector, "responses", [])
                try:
                    detector.close()
                except Exception:
                    row["warnings"] = ["模型连接关闭时发生错误，已保留记录，未重试。"]
            row.update(
                finished_at=stamp(), elapsed_ms=(time.perf_counter() - started) * 1000
            )
            write_json(directory / "run.json", row)

    def artifact_path(
        self, run_id: str, node_id: str, poster: bool = False
    ) -> tuple[Path, str]:
        row = self.read(run_id)
        binding = next(
            (item for item in row["results"] if item.get("render_node_id") == node_id),
            None,
        )
        if (
            row["status"] != "succeeded"
            or not binding
            or not _NODE_ID.fullmatch(node_id)
        ):
            raise FileNotFoundError
        kind = binding.get("artifact_kind")
        if poster:
            if kind != "video":
                raise FileNotFoundError
            path = self.path(run_id) / "artifacts" / f"{node_id}.poster.png"
            if not path.is_file() or _file_digest(path) != binding.get("poster_sha256"):
                raise FileNotFoundError
            return path, "image/png"
        if kind not in {"video", "image"}:
            raise FileNotFoundError
        filename = binding.get("artifact_file")
        allowed = (
            {f"{node_id}.mp4", f"{node_id}.browser.mp4"}
            if kind == "video"
            else {f"{node_id}.png"}
        )
        if filename not in allowed:
            raise FileNotFoundError
        path = self.path(run_id) / "artifacts" / filename
        if (
            not path.is_file()
            or path.stat().st_size != binding.get("artifact_bytes")
            or _file_digest(path) != binding.get("artifact_sha256")
        ):
            raise FileNotFoundError
        return path, "video/mp4" if kind == "video" else "image/png"

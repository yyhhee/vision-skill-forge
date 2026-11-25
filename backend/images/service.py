"""One-at-a-time image verification with immutable inputs and no fake success."""

from __future__ import annotations

import asyncio
import re
import time
from collections.abc import Callable
from dataclasses import asdict
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from typing import Any, cast

import anyio
from PIL import Image
from pydantic import Field

from core.business_capabilities import BusinessCapabilityRegistry
from core.context import ExecutionServices, ObjectSet
from core.executor import ExecutionEngine, Implementation
from core.registry import OperatorRegistry
from core.schema import StrictModel
from operators import build_default_implementations

from ..authoring.compilation import CompilationArtifact, compile_draft, fingerprint
from ..authoring.scene_binding import input_binding_error
from ..authoring.schema import AuthoringDraft
from ..authoring.store import DraftStore
from ..process_evidence import capture_process_evidence, unavailable_capture
from .model import (
    ImageDetector,
    ModelConnection,
    ModelProtocolError,
    RecordingRex,
    protocol_error_message,
    request_settings_for_spec,
)
from .storage import ImageStorage, opaque_path, read_json, write_json


def stamp() -> str:
    return datetime.now(timezone.utc).isoformat()


class StartImageRun(StrictModel):
    skill_id: str = Field(pattern=r"^skill_[0-9a-f]{32}$")
    expected_revision: int = Field(ge=1, strict=True)
    document_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    media_id: str = Field(pattern=r"^media_[0-9a-f]{32}$")
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class RunBlocked(ValueError):
    def __init__(self, message: str, status: int = 409) -> None:
        super().__init__(message)
        self.status = status


class JournaledDetector:
    """Persist a request attempt before handing pixels to the selected adapter."""

    def __init__(
        self, inner: ImageDetector, before_request: Callable[[int], None]
    ) -> None:
        self.inner, self.before_request = inner, before_request
        self.calls = 0

    def detect(
        self, image: Image.Image, phrases: list[str], *, query_prompt: str | None = None,
        repetition_penalty: float = 1.05,
    ) -> list[dict[str, Any]]:
        self.calls += 1
        self.before_request(self.calls)
        kwargs: dict[str, Any] = {"query_prompt": query_prompt}
        if repetition_penalty != 1.05:
            kwargs["repetition_penalty"] = repetition_penalty
        return self.inner.detect(image, phrases, **kwargs)


class ImageRuns:
    """Bounded local runner. No automatic resume, routing, retry or deployment."""

    def __init__(
        self,
        root: Path,
        store: DraftStore,
        registry: OperatorRegistry,
        catalog: BusinessCapabilityRegistry,
        connection: ModelConnection,
        detector_factory: Callable[[ModelConnection], Any] = RecordingRex,
    ) -> None:
        self.root, self.store, self.registry, self.catalog = (
            root,
            store,
            registry,
            catalog,
        )
        self.connection, self.detector_factory = connection, detector_factory
        self.images = ImageStorage(root)
        self.lock = asyncio.Lock()
        self.tasks: set[asyncio.Task[None]] = set()
        self.active = False
        self.unavailable: set[str] = set()

    def path(self, run_id: str) -> Path:
        return opaque_path(self.root / "image-runs", run_id, "run")

    def read(self, run_id: str) -> dict[str, Any]:
        if run_id in self.unavailable:
            raise OSError("run persistence unavailable")
        row = read_json(self.path(run_id) / "run.json")
        if row.get("run_id") != run_id or row.get("status") not in {
            "queued",
            "running",
            "succeeded",
            "failed",
            "interrupted",
        }:
            raise OSError("invalid run journal")
        if (
            not isinstance(row.get("skill_id"), str)
            or not re.fullmatch(r"skill_[0-9a-f]{32}", row["skill_id"])
            or isinstance(row.get("revision"), bool)
            or not isinstance(row.get("revision"), int)
            or row["revision"] < 1
            or not isinstance(row.get("display_name"), str)
            or not row["display_name"].strip()
            or not isinstance(row.get("created_at"), str)
        ):
            raise OSError("invalid run summary")
        try:
            created = datetime.fromisoformat(row["created_at"])
            if created.utcoffset() is None:
                raise ValueError
        except ValueError:
            raise OSError("invalid run timestamp") from None
        return row

    def list(self, skill_id: str | None = None) -> list[dict[str, Any]]:
        rows = [
            self.read(p.parent.name)
            for p in (self.root / "image-runs").glob("run_*/run.json")
        ]
        return sorted(
            [
                {
                    "run_id": r["run_id"],
                    "status": r["status"],
                    "skill_id": r["skill_id"],
                    "revision": r["revision"],
                    "display_name": r["display_name"],
                    "created_at": r["created_at"],
                }
                for r in rows
                if skill_id is None or r["skill_id"] == skill_id
            ],
            key=lambda r: (datetime.fromisoformat(r["created_at"]), r["run_id"]),
            reverse=True,
        )[:100]

    def recover(self) -> None:
        """A process restart interrupts pending work; it never reruns a model."""
        for p in (self.root / "image-runs").glob("run_*/run.json"):
            row = self.read(p.parent.name)
            if row["status"] in {"queued", "running"}:
                row.update(
                    status="interrupted",
                    finished_at=stamp(),
                    error={
                        "code": "process_interrupted",
                        "message": "上次服务在完成前停止；没有自动恢复或重新调用模型。",
                    },
                )
                write_json(p, row)

    async def start(self, request: StartImageRun) -> dict[str, Any]:
        async with self.lock:
            run_id = "run_" + request.request_id
            if (self.path(run_id) / "run.json").exists():
                row = await anyio.to_thread.run_sync(self.read, run_id)
                if row["request"] != request.model_dump(mode="json"):
                    raise RunBlocked("此请求标识已用于不同输入；未启动第二次推理。")
                return row
            if self.active:
                raise RunBlocked(
                    "当前已有一张图片正在处理；请等待完成，不会排队或重复推理。"
                )
            saved = await self.store.get(request.skill_id)
            draft = AuthoringDraft.model_validate(saved["document"])
            if (
                saved["revision"] != request.expected_revision
                or fingerprint(draft.model_dump(mode="json")) != request.document_hash
            ):
                raise RunBlocked(
                    "保存版本已变化；请保存、重新编译检查后再运行，未调用模型。"
                )
            report = await anyio.to_thread.run_sync(
                partial(compile_draft, draft, self.registry, self.catalog, media_kind="image")
            )
            if not report.artifact:
                raise RunBlocked(
                    "当前保存草稿未通过编译；请处理编译问题，未调用模型。", 422
                )
            if not self.connection.configured:
                raise RunBlocked(
                    "服务端视觉模型未配置；不会使用演示连接或生成模拟检测结果。", 503
                )
            media = await anyio.to_thread.run_sync(self.images.verify, request.media_id)
            artifact = report.artifact
            render_count = sum(node.op.startswith("output.draw@") for node in artifact.spec.nodes if node.enabled)
            if media["width"] * media["height"] * max(1, render_count) > 128_000_000:
                raise RunBlocked("本次图片及标注输出总量超过12800万像素，请减少业务证据输出数量；未调用模型。", 422)
            binding_error = input_binding_error(artifact.spec, media)
            if binding_error:
                raise RunBlocked(binding_error, 422)
            row = {
                "schema_version": "image-run.1",
                "run_id": run_id,
                "status": "queued",
                "skill_id": request.skill_id,
                "revision": saved["revision"],
                "display_name": draft.display_name,
                "created_at": stamp(),
                "finished_at": None,
                "request": request.model_dump(mode="json"),
                "media": media,
                "model": {**self.connection.public(), "request_settings": request_settings_for_spec(artifact.spec)},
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
            task = asyncio.create_task(self._execute(row, artifact))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
            return row.copy()

    def _create(self, row: dict[str, Any]) -> None:
        directory = self.path(row["run_id"])
        directory.mkdir(parents=True, exist_ok=False)
        write_json(directory / "run.json", row)

    async def _execute(
        self, row: dict[str, Any], artifact: CompilationArtifact
    ) -> None:
        try:
            await anyio.to_thread.run_sync(self._work, row, artifact)
        except Exception:  # noqa: BLE001
            self.unavailable.add(row["run_id"])
        finally:
            self.active = False

    def _work(self, row: dict[str, Any], artifact: CompilationArtifact) -> None:
        directory = self.path(row["run_id"])
        started = time.perf_counter()
        detector: Any = None
        observed: JournaledDetector | None = None
        services = ExecutionServices(
            None,
            directory / "artifacts",
            {"run_id": row["run_id"], "media_asset_id": row["media"]["media_id"]},
        )
        row["status"] = "running"
        write_json(directory / "run.json", row)
        try:
            self.images.verify(row["media"]["media_id"])
            detector = self.detector_factory(self.connection)

            def before_request(count: int) -> None:
                row["model_calls"] = count
                write_json(directory / "run.json", row)

            observed = JournaledDetector(detector, before_request)
            services.rex = observed
            implementations = cast(
                Callable[[], dict[str, Implementation]], build_default_implementations
            )()
            result = ExecutionEngine(self.registry, implementations, services).execute(
                artifact.spec,
                (
                    self.images.image_path(row["media"]["media_id"]).with_name(
                        "original.bin"
                    )
                    if any(n.op == "media.image_bound@1.0" for n in artifact.spec.nodes)
                    else self.images.image_path(row["media"]["media_id"])
                ),
            )
            results = []
            for binding in artifact.output_bindings:
                value = result.values[binding["node_id"]]
                items = (
                    [
                        {
                            "id": v.id,
                            "label": v.label,
                            "phrase": v.phrase,
                            "bbox": list(v.bbox),
                            "frame_index": v.frame_index,
                            "timestamp": v.timestamp,
                            "source_node": v.source_node,
                        }
                        for v in value.items
                    ]
                    if isinstance(value, ObjectSet)
                    else [asdict(v) for v in value.items]
                )
                results.append(
                    {
                        **binding,
                        "items": items,
                        "render_node_id": binding.get("render_node_id"),
                    }
                )
            try:
                process_evidence = capture_process_evidence(directory, row, artifact, result)
            except Exception:  # noqa: BLE001 - diagnostic capture cannot fail a successful run.
                process_evidence = unavailable_capture()
            row.update(
                status="succeeded",
                results=results,
                process_evidence=process_evidence,
                trace=[asdict(t) for t in result.trace],
            )
        except Exception as exc:  # noqa: BLE001
            # Deliberately do not persist exception strings: provider errors can
            # contain credentials, URL query strings or private filesystem paths.
            failure_trace = services.state.get("failure_trace", [])
            model_step = bool(
                failure_trace and failure_trace[-1].operator.startswith("rex.ground@")
            )
            code = (
                "model_protocol"
                if isinstance(exc, ModelProtocolError)
                else "model_connection" if model_step else "execution"
            )
            diagnostics = (
                exc.diagnostics if isinstance(exc, ModelProtocolError) else None
            )
            row.update(
                status="failed",
                results=[],
                trace=[
                    {**asdict(t), "error": "执行步骤失败" if t.error else None}
                    for t in services.state.get("failure_trace", [])
                ],
                error={
                    "code": code,
                    "message": (
                        protocol_error_message(diagnostics)
                        if code == "model_protocol"
                        else (
                            "视觉模型请求失败或超时；未生成业务结果，请检查模型服务与连接配置。"
                            if code == "model_connection"
                            else "原子执行失败；未生成业务结果，请查看失败步骤。"
                        )
                    ),
                    **({"diagnostics": diagnostics} if diagnostics is not None else {}),
                },
            )
        finally:
            if detector is not None:
                row["model_calls"] = observed.calls if observed is not None else 0
                row["model_responses"] = getattr(detector, "responses", [])
                try:
                    detector.close()
                except Exception:  # noqa: BLE001
                    row["warnings"] = [
                        "模型连接关闭时发生错误；已保留本次结果，未重试推理。"
                    ]
            row.update(
                finished_at=stamp(), elapsed_ms=(time.perf_counter() - started) * 1000
            )
            write_json(directory / "run.json", row)

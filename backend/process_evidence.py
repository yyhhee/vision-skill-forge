"""Recorded, bounded process evidence; viewing and drawing never call a model.

Business results and journals remain immutable. Explicit preview requests create
an integrity-checked companion cache, using the recorded typed values only.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import re
import shutil
from copy import deepcopy
from dataclasses import fields, is_dataclass
from itertools import pairwise
from pathlib import Path
from typing import Any
from uuid import uuid4

import anyio
import cv2
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from PIL import Image

from core.context import (
    ConditionSet,
    EventSet,
    ExecutionServices,
    Frame,
    FrameSet,
    ObjectSet,
    Region,
    RegionSet,
    ScalarSet,
    Track,
    TrackSet,
    VectorSet,
    VisualObject,
)
from core.registry import build_default_registry
from operators import build_default_implementations

from .images.storage import write_json

MAX_STAGES = 100
MAX_STAGE_RECORDS = 5000
MAX_METADATA_ITEMS = 5000
MAX_STAGE_BYTES = 4 * 1024 * 1024
MAX_TOTAL_BYTES = 16 * 1024 * 1024
MAX_MANIFEST_BYTES = 2 * 1024 * 1024
MAX_PREVIEW_TOTAL_BYTES = 1024 * 1024
PREVIEW_RECORDS = 100
MAX_PREVIEW_BYTES = 64 * 1024
MAX_RENDER_PIXELS = 128_000_000
MAX_RENDER_BYTES = 200 * 1024 * 1024
MAX_CACHE_BYTES = 512 * 1024 * 1024
_STAGE_ID = re.compile(r"^stage_(?:0|[1-9][0-9]{0,3})$")
_HASH = re.compile(r"^[0-9a-f]{64}$")
_OBJECT_FIELDS = (
    "id",
    "label",
    "phrase",
    "bbox",
    "frame_index",
    "timestamp",
    "source_node",
    "track_id",
    "source_entity_id",
    "original_size",
    "localization_score",
)


class ProcessEvidenceError(ValueError):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def _encode(value: Any, maximum: int | None = None) -> bytes:
    output = bytearray()
    encoder = json.JSONEncoder(
        ensure_ascii=False, allow_nan=False, separators=(",", ":")
    )
    for chunk in encoder.iterencode(value):
        if maximum is not None and len(chunk) > maximum:
            raise ProcessEvidenceError("过程证据超过保存上限。")
        encoded = chunk.encode("utf-8")
        if maximum is not None and len(output) + len(encoded) > maximum:
            raise ProcessEvidenceError("过程证据超过保存上限。")
        output.extend(encoded)
    return bytes(output)


def _fingerprint(value: Any) -> str:
    return hashlib.sha256(_encode(value)).hexdigest()


def _file_digest(path: Path) -> str:
    if not path.is_file() or not 0 < path.stat().st_size <= MAX_RENDER_BYTES:
        raise ProcessEvidenceError("过程标注文件无效或超过允许大小。", 409)
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _bounded_json(path: Path, maximum: int) -> tuple[dict, bytes]:
    with path.open("rb") as handle:
        raw = handle.read(maximum + 1)
    if len(raw) > maximum:
        raise ProcessEvidenceError("过程证据文件超过保存上限。")
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ProcessEvidenceError("过程证据格式无效。")
    return value, raw


def _child(directory: Path, name: str) -> Path:
    path = (directory / name).resolve()
    if path.parent != directory.resolve():
        raise ProcessEvidenceError("过程证据路径无效。", 404)
    return path


def _object(item: VisualObject) -> dict:
    # Whitelist before serialization: raw_output may contain the full model
    # response on every observation and must never be multiplied into snapshots.
    return {key: _plain(getattr(item, key)) for key in _OBJECT_FIELDS}


def _plain(value: Any, depth: int = 0) -> Any:
    """Strip large raw model responses before copying or encoding any metadata."""
    if depth > 24:
        raise ProcessEvidenceError("过程证据嵌套超过保存上限。")
    if is_dataclass(value):
        return {
            item.name: _plain(getattr(value, item.name), depth + 1)
            for item in fields(value)
            if item.name.lower() != "raw_output"
        }
    if isinstance(value, dict):
        if len(value) > MAX_METADATA_ITEMS:
            raise ProcessEvidenceError("过程证据字段数量超过保存上限。")
        return {
            key: _plain(item, depth + 1)
            for key, item in value.items()
            if isinstance(key, str) and key.lower() != "raw_output"
        }
    if isinstance(value, (list, tuple)):
        if len(value) > MAX_METADATA_ITEMS:
            raise ProcessEvidenceError("过程证据观察数量超过保存上限。")
        return [_plain(item, depth + 1) for item in value]
    if isinstance(value, str) and len(value) > MAX_STAGE_BYTES:
        raise ProcessEvidenceError("过程证据文本超过保存上限。")
    return value


def _typed_rows(value: Any, maximum: int) -> tuple[list[dict], str, str, int]:
    kind = type(value).__name__
    count = (
        len(value.items)
        if hasattr(value, "items") and isinstance(value.items, list)
        else 0
    )
    if isinstance(value, ObjectSet):
        return (
            [_object(item) for item in value.items[:maximum]],
            "entities",
            f"目标观察记录{count}条，不代表跨帧去重后的目标数量。",
            count,
        )
    if isinstance(value, TrackSet):
        observations = sum(len(track.history) for track in value.items)
        rows = []
        remaining = maximum
        complete = observations <= maximum and count <= maximum
        for track in value.items[:maximum]:
            if remaining <= 0 and not complete:
                break
            history = [
                _object(item)
                for item in (track.history if complete else track.history[:remaining])
            ]
            remaining -= len(history)
            rows.append(
                {
                    "id": track.id,
                    "label": track.label,
                    "history": history,
                    "history_record_count": len(track.history),
                }
            )
        return (
            rows,
            "tracks",
            f"轨迹{count}条，共{observations}条轨迹内观察记录。",
            max(count, observations),
        )
    if isinstance(value, (ScalarSet, ConditionSet, EventSet, VectorSet)):
        rows = [_plain(item) for item in value.items[:maximum]]
        if isinstance(value, ConditionSet):
            yes = sum(item.value is True for item in value.items)
            no = sum(item.value is False for item in value.items)
            return (
                rows,
                "decision",
                f"判断记录{count}条：满足{yes}条，未满足{no}条。",
                count,
            )
        if isinstance(value, EventSet):
            return rows, "events", f"事件{count}条。", count
        return rows, "value", f"观察记录{count}条；各条数值以表格为准。", count
    return [], "value", f"{kind}暂只提供步骤摘要，未保存可定位的逐条证据。", count


def _media_identity(row: dict) -> dict:
    media = row["media"]
    keys = (
        ("video_id", "sha256", "width", "height", "fps", "frame_count", "duration")
        if row.get("media_kind") == "video"
        else ("media_id", "sha256", "pixel_image_sha256", "width", "height")
    )
    return {key: media[key] for key in keys}


def _original_frames(result, width: int, height: int) -> FrameSet:
    for value in result.values.values():
        if (
            isinstance(value, FrameSet)
            and value.items
            and all(
                frame.image.size == (width, height)
                and frame.original_size == (width, height)
                for frame in value.items
            )
        ):
            return value
    raise ProcessEvidenceError("未保留与原始画面一致的采样帧。")


def _context(binding: dict, artifact, result) -> dict:
    nodes = {node.id: node for node in artifact.spec.nodes}
    root = artifact.source_nodes.get(binding.get("branch_ref"), binding["node_id"])
    pending, seen = [root], set()
    regions, directions = {}, []
    while pending:
        identifier = pending.pop()
        if identifier in seen or identifier not in nodes:
            continue
        seen.add(identifier)
        node = nodes[identifier]
        value = result.values.get(identifier)
        if isinstance(value, RegionSet):
            for region in value.items:
                if region.id in regions and regions[region.id] != _plain(region):
                    raise ProcessEvidenceError("区域证据身份冲突。")
                regions[region.id] = _plain(region)
        if isinstance(value, VectorSet) and node.op.startswith(
            ("direction.manual@", "direction.manual_set@", "direction.image_axis@")
        ):
            directions.extend(_plain(item) for item in value.items)
        for port in node.inputs.values():
            pending.extend(
                ref[1:]
                for ref in (port if isinstance(port, list) else [port])
                if ref.startswith("$")
            )
    return {"regions": list(regions.values()), "directions": directions}


def capture_process_evidence(directory: Path, row: dict, artifact, result) -> dict:
    """Best-effort companion capture; callers never discard business success."""
    bindings = artifact.process_bindings
    if not bindings:
        return {
            "schema_version": "process-evidence.1",
            "status": "unavailable",
            "message": "此运行计划未声明过程证据；历史结果不会自动重跑。",
            "stages": [],
        }
    identity = _media_identity(row)
    frames = _original_frames(result, identity["width"], identity["height"])
    timeline = [
        {"frame_index": item.frame_index, "timestamp": item.timestamp}
        for item in frames.items
    ]
    folder = _child(directory, "process-evidence")
    folder.mkdir(exist_ok=True)
    used_bytes, preview_bytes, stages = 0, 0, []
    nodes = {node.id: node for node in artifact.spec.nodes}
    for binding in bindings[:MAX_STAGES]:
        value = result.values.get(binding["node_id"])
        count = (
            len(value.items)
            if hasattr(value, "items") and isinstance(value.items, list)
            else 0
        )
        stage = {
            key: binding.get(key)
            for key in (
                "stage_id",
                "source_ref",
                "name",
                "stage_type",
                "role",
                "time",
                "branch_time",
            )
        }
        stage.update(
            value_type=type(value).__name__,
            record_count=count,
            status="recorded",
            renderable=False,
            message=None,
            render=None,
        )
        try:
            rows, result_kind, summary, observations = _typed_rows(
                value, MAX_STAGE_RECORDS
            )
            node = nodes[binding["node_id"]]
            if isinstance(value, ScalarSet) and node.op.startswith(
                ("measure.count@", "measure.region_count@")
            ):
                result_kind = "count"
            supported = isinstance(
                value,
                (ObjectSet, TrackSet, ScalarSet, ConditionSet, EventSet, VectorSet),
            )
            complete = supported and observations <= MAX_STAGE_RECORDS
            previews = _typed_rows(value, PREVIEW_RECORDS)[0]
            try:
                preview_size = len(_encode(previews, MAX_PREVIEW_BYTES))
                if preview_bytes + preview_size > MAX_PREVIEW_TOTAL_BYTES:
                    raise ProcessEvidenceError("表格预览超过共享预算。")
                preview_bytes += preview_size
            except ProcessEvidenceError:
                previews = []
                stage["message"] = "表格预览超过大小上限；完整证据的可用状态单独显示。"
            stage.update(
                result_kind=result_kind,
                summary=summary,
                items=previews,
                items_complete=complete
                and observations <= PREVIEW_RECORDS
                and (bool(previews) or count == 0),
            )
            payload = (
                {
                    "schema_version": "process-stage.1",
                    "stage_id": binding["stage_id"],
                    "run_id": row["run_id"],
                    "plan_hash": artifact.plan_hash,
                    "source_ref": binding["source_ref"],
                    "node_id": binding["node_id"],
                    "record_count": count,
                    "result_kind": result_kind,
                    "media_identity": identity,
                    "media_kind": row.get("media_kind", "image"),
                    "value_type": type(value).__name__,
                    "items": rows,
                    "frames": timeline,
                    "context": _context(binding, artifact, result),
                }
                if complete
                else None
            )
            try:
                raw = _encode(payload, MAX_STAGE_BYTES) if payload is not None else b""
            except ProcessEvidenceError:
                complete, raw = False, b""
            if (
                not complete
                or len(raw) > MAX_STAGE_BYTES
                or used_bytes + len(raw) > MAX_TOTAL_BYTES - MAX_MANIFEST_BYTES
            ):
                stage.update(
                    status="summary_only",
                    items_complete=False,
                    message="过程证据超出保存上限或此类型暂不支持完整快照；仅提供明确标记的摘要。",
                )
            else:
                path = _child(folder, binding["stage_id"] + ".json")
                with path.open("xb") as handle:
                    handle.write(raw)
                stage["snapshot_sha256"] = hashlib.sha256(raw).hexdigest()
                stage["snapshot_bytes"] = len(raw)
                stage["renderable"] = isinstance(value, (ObjectSet, TrackSet))
                if not stage["renderable"]:
                    stage["message"] = "此步骤提供表格证据，不推测目标框。"
                used_bytes += len(raw)
        except ProcessEvidenceError:
            stage.update(
                status="summary_only",
                renderable=False,
                items=[],
                items_complete=False,
                result_kind=stage.get("result_kind", "value"),
                summary=f"本步骤共有{count}条记录，完整过程证据超过保存上限。",
                message="仅保留摘要；没有将部分目标当成完整证据。",
            )
        except Exception:  # noqa: BLE001 - diagnostics must not discard business success.
            stage.update(
                status="unavailable",
                renderable=False,
                items=[],
                items_complete=False,
                result_kind=stage.get("result_kind", "value"),
                summary="这一步的过程证据未能保存，业务结果仍单独保留。",
                message="过程证据保存失败；不会把缺失证据当成零目标。",
            )
        stages.append(stage)
    partial = len(bindings) > MAX_STAGES or any(
        stage["status"] != "recorded" for stage in stages
    )
    manifest = {
        "schema_version": "process-evidence.1",
        "status": "partial" if partial else "available",
        "message": "过程证据用于核对检测和判断，不代表最终告警。"
        + (
            f"部分步骤只保留摘要；共{len(bindings)}步，展示{len(stages)}步。"
            if partial
            else ""
        ),
        "total_stages": len(bindings),
        "stages": stages,
    }
    _encode(manifest, MAX_MANIFEST_BYTES)
    return manifest


def unavailable_capture() -> dict:
    return {
        "schema_version": "process-evidence.1",
        "status": "unavailable",
        "message": "本次过程证据未能保存，业务结果仍保留；不会当成零目标或自动重跑。",
        "stages": [],
    }


class ProcessEvidence:
    def __init__(self, images, videos):
        self.services = {"image-runs": images, "video-runs": videos}
        self.lock = asyncio.Lock()

    def _run(self, kind: str, run_id: str):
        service = self.services[kind]
        return service, service.read(run_id)

    def _snapshot(self, service, row: dict, stage_id: str) -> tuple[dict, dict]:
        if not _STAGE_ID.fullmatch(stage_id):
            raise ProcessEvidenceError("未找到该步骤。", 404)
        stage = next(
            (
                item
                for item in (row.get("process_evidence") or {}).get("stages", [])
                if item["stage_id"] == stage_id
            ),
            None,
        )
        if (
            row["status"] != "succeeded"
            or not stage
            or stage.get("status") != "recorded"
        ):
            raise ProcessEvidenceError(
                "该记录没有完整的步骤证据，请使用新的验证记录。", 409
            )
        folder = _child(service.path(row["run_id"]), "process-evidence")
        snapshot, raw = _bounded_json(
            _child(folder, stage_id + ".json"), MAX_STAGE_BYTES
        )
        binding = next(
            (
                item
                for item in row.get("artifact", {}).get("process_bindings", [])
                if item.get("stage_id") == stage_id
            ),
            None,
        )
        if (
            not _HASH.fullmatch(stage.get("snapshot_sha256", ""))
            or hashlib.sha256(raw).hexdigest() != stage["snapshot_sha256"]
            or len(raw) != stage.get("snapshot_bytes")
            or snapshot.get("schema_version") != "process-stage.1"
            or snapshot.get("stage_id") != stage_id
            or snapshot.get("run_id") != row["run_id"]
            or snapshot.get("plan_hash") != row["artifact"]["plan_hash"]
            or snapshot.get("media_identity") != _media_identity(row)
            or not isinstance(snapshot.get("items"), list)
            or len(snapshot["items"]) > MAX_STAGE_RECORDS
            or snapshot.get("value_type") != stage.get("value_type")
            or snapshot.get("record_count") != stage.get("record_count")
            or snapshot.get("record_count") != len(snapshot["items"])
            or snapshot.get("result_kind") != stage.get("result_kind")
            or not binding
            or snapshot.get("source_ref") != binding.get("source_ref")
            or snapshot.get("node_id") != binding.get("node_id")
            or snapshot.get("source_ref") != stage.get("source_ref")
        ):
            raise ProcessEvidenceError("保存的过程证据校验不一致，未采用。", 409)
        return stage, snapshot

    def manifest(self, kind: str, run_id: str) -> dict:
        service, row = self._run(kind, run_id)
        saved = row.get("process_evidence")
        if not saved:
            return {
                "schema_version": "process-evidence.1",
                "status": "unavailable",
                "message": "此记录未保存过程证据；查看不会重新检测，请在新验证后查看。",
                "stages": [],
            }
        manifest = deepcopy(saved)
        for stage in manifest.get("stages", []):
            if stage.get("status") != "recorded":
                continue
            try:
                self._snapshot(service, row, stage["stage_id"])
                stage["render"] = self._cached(
                    kind, service, row, stage, required=False, verify_media=False
                )
            except (
                ProcessEvidenceError,
                FileNotFoundError,
                OSError,
                ValueError,
                KeyError,
                TypeError,
            ):
                stage.update(
                    status="unavailable",
                    renderable=False,
                    items=[],
                    items_complete=False,
                    render=None,
                    message="此步骤证据缺失或校验不一致，未采用；原业务结果未修改。",
                )
                manifest["status"] = "partial"
        return manifest

    def _cache_folder(self, service, run_id: str, stage_id: str) -> Path:
        base = _child(service.path(run_id), "process-previews")
        return _child(base, stage_id)

    def _cached(
        self, kind, service, row, stage, *, required: bool, verify_media: bool = True
    ) -> dict | None:
        directory = self._cache_folder(service, row["run_id"], stage["stage_id"])
        metadata = _child(directory, "render.json")
        if not metadata.is_file() and not required:
            return None
        saved, _ = _bounded_json(metadata, 64_000)
        descriptor = saved.get("render_descriptor")
        if (
            saved.get("status") != "ready"
            or saved.get("stage_id") != stage["stage_id"]
            or saved.get("artifact_kind")
            != ("video" if kind == "video-runs" else "image")
            or saved.get("process_only") is not True
            or saved.get("models_called") is not False
            or saved.get("source_snapshot_sha256") != stage.get("snapshot_sha256")
            or saved.get("plan_hash") != row["artifact"]["plan_hash"]
            or not isinstance(descriptor, dict)
            or descriptor.get("schema_version") != "process-render.1"
            or descriptor.get("op") != "output.draw@1.1"
            or descriptor.get("source_ref") != stage.get("source_ref")
            or _fingerprint(descriptor) != saved.get("render_descriptor_sha256")
            or descriptor.get("source_snapshot_sha256") != stage["snapshot_sha256"]
            or descriptor.get("plan_hash") != row["artifact"]["plan_hash"]
            or descriptor.get("media_identity") != _media_identity(row)
        ):
            raise ProcessEvidenceError("过程标注缓存与原证据不一致。", 409)
        for filename, expected, size in [
            (
                "media.mp4" if saved["artifact_kind"] == "video" else "media.png",
                saved["artifact_sha256"],
                saved["artifact_bytes"],
            ),
            *(
                [("poster.png", saved["poster_sha256"], saved["poster_bytes"])]
                if saved["artifact_kind"] == "video"
                else []
            ),
        ]:
            path = _child(directory, filename)
            if (
                not isinstance(expected, str)
                or not _HASH.fullmatch(expected)
                or isinstance(size, bool)
                or not isinstance(size, int)
                or not 0 < size <= MAX_RENDER_BYTES
                or not path.is_file()
                or path.stat().st_size != size
            ):
                raise ProcessEvidenceError("过程标注文件大小或元数据不一致。", 409)
            # Listing stays bounded by metadata and stat calls. Every explicit
            # render/cache reuse and every media response verifies the full hash.
            if verify_media and _file_digest(path) != expected:
                raise ProcessEvidenceError("过程标注文件校验不一致。", 409)
        prefix = f"/api/authoring/{kind}/{row['run_id']}/process-evidence/{stage['stage_id']}"
        return {
            key: saved[key]
            for key in (
                "status",
                "stage_id",
                "artifact_kind",
                "artifact_sha256",
                "artifact_bytes",
                "process_only",
                "models_called",
                "message",
            )
        } | {
            "artifact_url": prefix + "/media",
            "poster_url": prefix + "/poster"
            if saved["artifact_kind"] == "video"
            else None,
        }

    def _frames(self, kind: str, service, row: dict, snapshot: dict) -> FrameSet:
        identity = snapshot["media_identity"]
        frames = snapshot["frames"]
        if (
            not frames
            or len(frames) > 300
            or len(frames) * identity["width"] * identity["height"] > MAX_RENDER_PIXELS
            or any(
                isinstance(item.get("frame_index"), bool)
                or not isinstance(item.get("frame_index"), int)
                or item["frame_index"] < 0
                or isinstance(item.get("timestamp"), bool)
                or not isinstance(item.get("timestamp"), (int, float))
                or not math.isfinite(item["timestamp"])
                for item in frames
            )
            or any(
                a["frame_index"] >= b["frame_index"] or a["timestamp"] >= b["timestamp"]
                for a, b in pairwise(frames)
            )
        ):
            raise ProcessEvidenceError("过程标注采样范围无效或超过像素预算。")
        if kind == "image-runs":
            actual = service.images.verify(row["media"]["media_id"])
            if any(actual[key] != identity[key] for key in identity):
                raise ProcessEvidenceError("原图片与过程证据不一致。", 409)
            if frames != [{"frame_index": 0, "timestamp": 0.0}]:
                raise ProcessEvidenceError("图片过程证据的帧信息无效。")
            with Image.open(service.images.image_path(identity["media_id"])) as image:
                return FrameSet(
                    [
                        Frame(
                            image.convert("RGB"),
                            (identity["width"], identity["height"]),
                            0,
                            0.0,
                        )
                    ],
                    source_kind="image",
                )
        actual = service.videos.verify(row["media"]["video_id"])
        if any(actual[key] != identity[key] for key in identity):
            raise ProcessEvidenceError("原视频与过程证据不一致。", 409)
        if frames != row.get("sampled_timeline"):
            raise ProcessEvidenceError("过程证据与本次真实采样时间不一致。", 409)
        capture = cv2.VideoCapture(
            str(service.videos.original_path(identity["video_id"]))
        )
        found, wanted, index = (
            [],
            {item["frame_index"]: item["timestamp"] for item in frames},
            0,
        )
        try:
            if len(wanted) != len(frames):
                raise ProcessEvidenceError("过程采样帧重复。")
            while len(found) < len(frames):
                ok, bgr = capture.read()
                if not ok:
                    break
                if index in wanted:
                    timestamp = wanted[index]
                    if abs(timestamp - index / identity["fps"]) > 1e-6:
                        raise ProcessEvidenceError("过程采样时间无效。")
                    image = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
                    if image.size != (identity["width"], identity["height"]):
                        raise ProcessEvidenceError("原视频尺寸已发生变化。")
                    found.append(Frame(image, image.size, index, timestamp))
                index += 1
        finally:
            capture.release()
        if len(found) != len(frames):
            raise ProcessEvidenceError("原视频无法完整提供这些过程采样帧。")
        return FrameSet(found, source_kind="video", source_fps=identity["fps"])

    @staticmethod
    def _visual(item: dict) -> VisualObject:
        box = item.get("bbox")
        if (
            not isinstance(box, list)
            or len(box) != 4
            or any(
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not math.isfinite(value)
                or not 0 <= value <= 1
                for value in box
            )
            or box[0] >= box[2]
            or box[1] >= box[3]
            or isinstance(item.get("frame_index"), bool)
            or not isinstance(item.get("frame_index"), int)
            or item["frame_index"] < 0
            or isinstance(item.get("timestamp"), bool)
            or not isinstance(item.get("timestamp"), (int, float))
            or not math.isfinite(item["timestamp"])
            or any(
                not isinstance(item.get(key), str) or not item[key]
                for key in ("id", "label", "phrase", "source_node")
            )
        ):
            raise ProcessEvidenceError("目标过程证据的身份、坐标或时间无效。", 409)
        return VisualObject(**{key: item[key] for key in _OBJECT_FIELDS})

    def _render(self, kind: str, run_id: str, stage_id: str) -> dict:
        service, row = self._run(kind, run_id)
        stage, snapshot = self._snapshot(service, row, stage_id)
        if not stage.get("renderable") or snapshot["value_type"] not in {
            "ObjectSet",
            "TrackSet",
        }:
            raise ProcessEvidenceError("该步骤仅提供表格或摘要，不能推测目标框。", 409)
        cached = self._cached(kind, service, row, stage, required=False)
        if cached:
            return cached
        frames = self._frames(kind, service, row, snapshot)
        base = _child(service.path(run_id), "process-previews")
        base.mkdir(exist_ok=True)
        working = _child(base, ".work_" + uuid4().hex)
        working.mkdir()
        try:
            return self._materialize(
                kind, service, row, stage, snapshot, frames, working, base
            )
        except ProcessEvidenceError:
            raise
        except Exception:  # noqa: BLE001 - sanitize renderer failures and preserve the journal.
            raise ProcessEvidenceError(
                "过程标注未能生成；原业务结果保留，未重新检测。", 409
            ) from None
        finally:
            # Remove only this verified temporary cache, never the original run.
            if (
                working.exists()
                and not working.is_symlink()
                and working.resolve().parent == base.resolve()
                and re.fullmatch(r"\.work_[0-9a-f]{32}", working.name)
            ):
                try:
                    shutil.rmtree(working)
                except OSError:
                    pass

    def _materialize(
        self, kind, service, row, stage, snapshot, frames, working, base
    ) -> dict:
        stage_id, run_id = stage["stage_id"], row["run_id"]
        implementations = build_default_implementations()
        registry = build_default_registry()
        services = ExecutionServices(None, working, {"process_only": True})
        if snapshot["value_type"] == "ObjectSet":
            objects = ObjectSet([self._visual(item) for item in snapshot["items"]])
        else:
            tracks = TrackSet(
                [
                    Track(
                        item["id"],
                        item["label"],
                        [self._visual(value) for value in item["history"]],
                    )
                    for item in snapshot["items"]
                ]
            )
            objects = implementations["objects.from_tracks@1.0"](
                {"tracks": tracks}, {"selection": "all"}, services, "process_tracks"
            )
        timeline = {(frame.frame_index, frame.timestamp) for frame in frames.items}
        if any(
            (item.frame_index, item.timestamp) not in timeline for item in objects.items
        ):
            raise ProcessEvidenceError("目标证据引用了本次采样之外的帧。")
        context = snapshot["context"]
        from core.context import TimedValue

        inputs = {
            "frames": frames,
            "objects": objects,
            "regions": RegionSet([Region(**item) for item in context["regions"]]),
            "directions": VectorSet(
                [TimedValue(**item) for item in context["directions"]]
            ),
        }
        params = {
            **registry.require("output.draw@1.1").defaults,
            "show_track_id": snapshot["value_type"] == "TrackSet",
            "show_trajectory": snapshot["value_type"] == "TrackSet",
            "show_event_labels": False,
        }
        descriptor = {
            "schema_version": "process-render.1",
            "op": "output.draw@1.1",
            "params": params,
            "inputs": {
                "objects": "snapshot:" + stage_id,
                "frames": "recorded-sample-timeline",
                "context": "snapshot:" + stage_id,
            },
            "source_ref": stage["source_ref"],
            "source_snapshot_sha256": stage["snapshot_sha256"],
            "plan_hash": row["artifact"]["plan_hash"],
            "media_identity": snapshot["media_identity"],
            "preparation_op": "objects.from_tracks@1.0"
            if snapshot["value_type"] == "TrackSet"
            else None,
        }
        rendered = implementations["output.draw@1.1"](
            inputs, params, services, "process_preview"
        )
        path = Path(rendered.path).resolve()
        if path.parent != working.resolve() or rendered.kind not in {"image", "video"}:
            raise ProcessEvidenceError("过程标注返回了无效文件位置。")
        if rendered.kind == "video":
            from .videos.service import _browser_video

            path = _browser_video(path)
        target = _child(
            working, "media.mp4" if rendered.kind == "video" else "media.png"
        )
        path.replace(target)
        if not 0 < target.stat().st_size <= MAX_RENDER_BYTES:
            raise ProcessEvidenceError("过程标注文件超过允许大小。")
        metadata = {
            "status": "ready",
            "stage_id": stage_id,
            "artifact_kind": rendered.kind,
            "artifact_sha256": _file_digest(target),
            "artifact_bytes": target.stat().st_size,
            "process_only": True,
            "models_called": False,
            "message": "这是所选步骤的过程证据，不代表最终告警。",
            "source_snapshot_sha256": stage["snapshot_sha256"],
            "plan_hash": row["artifact"]["plan_hash"],
            "render_descriptor": descriptor,
            "render_descriptor_sha256": _fingerprint(descriptor),
        }
        if rendered.kind == "video":
            capture = cv2.VideoCapture(str(target))
            try:
                ok, image = capture.read()
                poster = _child(working, "poster.png")
                if not ok or not cv2.imwrite(str(poster), image):
                    raise ProcessEvidenceError("过程视频首帧生成失败。")
                metadata["poster_sha256"] = _file_digest(poster)
                metadata["poster_bytes"] = poster.stat().st_size
            finally:
                capture.release()
        write_json(_child(working, "render.json"), metadata)
        destination = self._cache_folder(service, run_id, stage_id)
        # Both resolved directories stay under this run's dedicated cache root.
        if working.parent != base.resolve() or destination.parent != base.resolve():
            raise ProcessEvidenceError("过程标注路径无效。")
        cache_bytes = sum(
            path.stat().st_size
            for directory in base.iterdir()
            if directory.is_dir()
            and directory.resolve().parent == base.resolve()
            and (_STAGE_ID.fullmatch(directory.name) or directory == working)
            for path in directory.iterdir()
            if path.is_file() and path.resolve().parent == directory.resolve()
        )
        if cache_bytes > MAX_CACHE_BYTES:
            raise ProcessEvidenceError(
                "本次运行的过程标注缓存超过512MB上限；原业务结果保留。", 409
            )
        working.replace(destination)
        return self._cached(kind, service, row, stage, required=True)

    async def render(self, kind: str, run_id: str, stage_id: str) -> dict:
        async with self.lock:
            return await anyio.to_thread.run_sync(self._render, kind, run_id, stage_id)

    def artifact(
        self, kind: str, run_id: str, stage_id: str, poster: bool = False
    ) -> tuple[Path, str]:
        service, row = self._run(kind, run_id)
        stage, _ = self._snapshot(service, row, stage_id)
        rendered = self._cached(kind, service, row, stage, required=True)
        if poster and rendered["artifact_kind"] != "video":
            raise ProcessEvidenceError("该图片没有视频首帧。", 404)
        filename = (
            "poster.png"
            if poster
            else "media.mp4"
            if rendered["artifact_kind"] == "video"
            else "media.png"
        )
        return _child(
            self._cache_folder(service, run_id, stage_id), filename
        ), "image/png" if poster or rendered[
            "artifact_kind"
        ] == "image" else "video/mp4"


def process_evidence_routes(service: ProcessEvidence) -> APIRouter:
    router = APIRouter(prefix="/api/authoring")

    def checked(kind: str):
        if kind not in service.services:
            raise HTTPException(404, "没有这类运行记录。")

    def error(exc):
        if isinstance(exc, ProcessEvidenceError):
            return HTTPException(exc.status, str(exc))
        return HTTPException(
            409, "过程证据或原始媒体暂不可用，未重新检测，原业务结果未修改。"
        )

    @router.get("/{kind}/{run_id}/process-evidence")
    async def get(kind: str, run_id: str):
        checked(kind)
        try:
            return await anyio.to_thread.run_sync(service.manifest, kind, run_id)
        except (
            ProcessEvidenceError,
            FileNotFoundError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
        ) as exc:
            raise error(exc) from None

    @router.post("/{kind}/{run_id}/process-evidence/{stage_id}/render")
    async def render(kind: str, run_id: str, stage_id: str):
        checked(kind)
        try:
            return await service.render(kind, run_id, stage_id)
        except (
            ProcessEvidenceError,
            FileNotFoundError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
        ) as exc:
            raise error(exc) from None

    @router.get("/{kind}/{run_id}/process-evidence/{stage_id}/media")
    async def media(kind: str, run_id: str, stage_id: str):
        checked(kind)
        try:
            path, mime = await anyio.to_thread.run_sync(
                service.artifact, kind, run_id, stage_id
            )
            return FileResponse(
                path, media_type=mime, headers={"X-Content-Type-Options": "nosniff"}
            )
        except (
            ProcessEvidenceError,
            FileNotFoundError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
        ) as exc:
            raise error(exc) from None

    @router.get("/{kind}/{run_id}/process-evidence/{stage_id}/poster")
    async def poster(kind: str, run_id: str, stage_id: str):
        checked(kind)
        try:
            path, mime = await anyio.to_thread.run_sync(
                service.artifact, kind, run_id, stage_id, True
            )
            return FileResponse(
                path, media_type=mime, headers={"X-Content-Type-Options": "nosniff"}
            )
        except (
            ProcessEvidenceError,
            FileNotFoundError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
        ) as exc:
            raise error(exc) from None

    return router

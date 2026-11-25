"""Opaque, immutable local video inputs and verified first-frame annotation media."""

from __future__ import annotations

import hashlib
import io
import math
import re
from pathlib import Path
from typing import Any
from uuid import uuid4

import cv2
from PIL import Image

from ..images.storage import ImageStorage, read_json, write_json

MAX_VIDEO_UPLOAD = 100 * 1024 * 1024
MAX_VIDEO_SECONDS = 120
MAX_VIDEO_PIXELS = 8_000_000
MAX_VIDEO_FPS = 240
MAX_VIDEO_FRAMES = MAX_VIDEO_SECONDS * MAX_VIDEO_FPS
MAX_SAMPLED_PIXELS = 128_000_000
_VIDEO_ID = re.compile(r"^video_[0-9a-f]{32}$")
_HASH = re.compile(r"^[0-9a-f]{64}$")


class VideoInputError(ValueError):
    """Sanitized, actionable video-input problem."""


def video_path(root: Path, video_id: str) -> Path:
    if not _VIDEO_ID.fullmatch(video_id):
        raise FileNotFoundError(video_id)
    path = (root / video_id).resolve()
    if path.parent != root.resolve():
        raise FileNotFoundError(video_id)
    return path


def _metadata(path: Path) -> tuple[dict[str, Any], Image.Image]:
    capture = cv2.VideoCapture(str(path))
    try:
        if not capture.isOpened():
            raise VideoInputError(
                "视频内容无法解码；请选择有效的MP4、MOV、AVI或WebM文件。"
            )
        fps = float(capture.get(cv2.CAP_PROP_FPS))
        count = float(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        width = float(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = float(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if any(not math.isfinite(v) or v <= 0 for v in (fps, count, width, height)):
            raise VideoInputError("视频未提供可靠的帧率、帧数或尺寸；未调用模型。")
        if any(v != int(v) for v in (count, width, height)):
            raise VideoInputError("视频尺寸或帧数无效；未调用模型。")
        duration = count / fps
        if (
            width * height > MAX_VIDEO_PIXELS
            or fps > MAX_VIDEO_FPS
            or count > MAX_VIDEO_FRAMES
            or duration > MAX_VIDEO_SECONDS
        ):
            raise VideoInputError(
                "视频须不超过120秒、800万像素及240帧/秒；请裁剪或转换后上传。"
            )
        ok, first = capture.read()
        if not ok or first is None or first.shape[:2] != (int(height), int(width)):
            raise VideoInputError("无法读取视频首帧；未调用模型。")
        return {
            "fps": fps,
            "frame_count": int(count),
            "width": int(width),
            "height": int(height),
            "duration": duration,
        }, Image.fromarray(cv2.cvtColor(first, cv2.COLOR_BGR2RGB))
    finally:
        capture.release()


def _preview_data(image: Image.Image) -> bytes:
    encoded = io.BytesIO()
    image.save(encoded, format="JPEG", quality=90)
    return encoded.getvalue()


def _content_type(header: bytes) -> str:
    if len(header) >= 12 and header[4:8] == b"ftyp":
        return "video/quicktime" if b"qt  " in header[8:40] else "video/mp4"
    if header[:4] == b"RIFF" and header[8:12] == b"AVI ":
        return "video/x-msvideo"
    if header[:4] == b"\x1aE\xdf\xa3" and b"webm" in header:
        return "video/webm"
    return "application/octet-stream"


class VideoStorage:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.images = ImageStorage(root)

    def directory(self, video_id: str) -> Path:
        return video_path(self.root / "video-media", video_id)

    def original_path(self, video_id: str) -> Path:
        return self.directory(video_id) / "original.bin"

    def upload(self, data: bytes) -> dict[str, Any]:
        if not data or len(data) > MAX_VIDEO_UPLOAD:
            raise VideoInputError("请选择不超过100MB的视频文件。")
        video_id = "video_" + uuid4().hex
        directory = self.directory(video_id)
        directory.mkdir(parents=True, exist_ok=False)
        original = directory / "original.bin"
        original.write_bytes(data)
        try:
            metadata, first = _metadata(original)
            preview = self.images.upload(_preview_data(first))
            row = {
                "video_id": video_id,
                "sha256": hashlib.sha256(data).hexdigest(),
                "bytes": len(data),
                "content_type": _content_type(data[:4096]),
                **metadata,
                "preview_frame_index": 0,
                "preview_image": {
                    **{
                        key: preview[key]
                        for key in (
                            "media_id",
                            "sha256",
                            "pixel_image_sha256",
                            "width",
                            "height",
                        )
                    },
                    "name": "视频首帧.png",
                },
            }
            write_json(directory / "video.json", row)
            return row
        except Exception:
            # Keep failed media in the isolated upload directory for diagnostics;
            # without video.json it is never addressable as a valid input.
            raise

    def verify(self, video_id: str) -> dict[str, Any]:
        row = read_json(self.directory(video_id) / "video.json")
        try:
            if (
                row.get("video_id") != video_id
                or not isinstance(row.get("sha256"), str)
                or not _HASH.fullmatch(row["sha256"])
                or isinstance(row.get("bytes"), bool)
                or not isinstance(row.get("bytes"), int)
                or not 1 <= row["bytes"] <= MAX_VIDEO_UPLOAD
            ):
                raise VideoInputError("服务器视频元数据无效；请重新上传。")
            original = self.original_path(video_id)
            if original.stat().st_size != row["bytes"]:
                raise VideoInputError("服务器视频大小已变化；请重新上传。")
            hasher = hashlib.sha256()
            with original.open("rb") as handle:
                for block in iter(lambda: handle.read(1024 * 1024), b""):
                    hasher.update(block)
            if hasher.hexdigest() != row["sha256"]:
                raise VideoInputError("服务器视频校验不一致；请重新上传。")
            if row.get("content_type") is not None:
                with original.open("rb") as handle:
                    if row["content_type"] != _content_type(handle.read(4096)):
                        raise VideoInputError(
                            "服务器视频容器与记录不一致；请重新上传。"
                        )
            decoded, first = _metadata(original)
            if (
                any(row.get(key) != value for key, value in decoded.items())
                or row.get("preview_frame_index") != 0
            ):
                raise VideoInputError("服务器视频尺寸或时间信息不一致；请重新上传。")
            preview = self.images.verify(row["preview_image"]["media_id"])
            if any(
                row["preview_image"].get(key) != preview[key]
                for key in (
                    "media_id",
                    "sha256",
                    "pixel_image_sha256",
                    "width",
                    "height",
                )
            ):
                raise VideoInputError("视频标注首帧校验不一致；请重新上传。")
            if preview["width"] != row["width"] or preview["height"] != row["height"]:
                raise VideoInputError("视频标注首帧尺寸不一致；请重新上传。")
            if hashlib.sha256(_preview_data(first)).hexdigest() != preview["sha256"]:
                raise VideoInputError("标注图片不是当前视频的首帧；请重新上传。")
            return row
        except (KeyError, TypeError, ValueError, OSError) as exc:
            if isinstance(exc, VideoInputError):
                raise
            if isinstance(exc, FileNotFoundError):
                raise
            raise VideoInputError(
                "服务器视频无法安全校验；请重新上传，未调用模型。"
            ) from None

    def preview_path(self, video_id: str) -> Path:
        row = self.verify(video_id)
        return self.images.image_path(row["preview_image"]["media_id"])

    def content_type(self, video_id: str) -> str:
        with self.original_path(video_id).open("rb") as handle:
            return _content_type(handle.read(4096))

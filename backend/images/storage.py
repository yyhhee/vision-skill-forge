"""Validated opaque identifiers, bounded images and atomically written journals."""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import time
import warnings
from collections.abc import Callable
from pathlib import Path
from typing import Any, TypeVar
from uuid import uuid4

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_UPLOAD = 10 * 1024 * 1024
MAX_PIXELS = 8_000_000
MAX_NORMALIZED_BYTES = MAX_PIXELS * 4 + 1_000_000
_ID = re.compile(r"^(media|run)_[0-9a-f]{32}$")
_HASH = re.compile(r"^[0-9a-f]{64}$")
_PERMISSION_RETRY_DELAYS = (0.02, 0.05, 0.1, 0.2)
_T = TypeVar("_T")


def _permission_retry(operation: Callable[[], _T]) -> _T:
    """Wait at most 370 ms for an OS file-handle conflict, then fail closed.

    Windows readers and antivirus scanners can briefly deny atomic replacement.
    Only PermissionError is retried; invalid JSON and other I/O failures retain
    their original error and are never treated as a transient or empty journal.
    """
    attempt = 0
    while True:
        try:
            return operation()
        except PermissionError:
            if attempt == len(_PERMISSION_RETRY_DELAYS):
                raise
            time.sleep(_PERMISSION_RETRY_DELAYS[attempt])
            attempt += 1


class ImageInputError(ValueError):
    """Safe human-facing input issue, never a decoder stack trace."""


def opaque_path(root: Path, identifier: str, kind: str) -> Path:
    """Only server-generated identifiers, never a user path or filename."""
    if not _ID.fullmatch(identifier) or not identifier.startswith(kind + "_"):
        raise FileNotFoundError(identifier)
    result = (root / identifier).resolve()
    if result.parent != root.resolve():
        raise FileNotFoundError(identifier)
    return result


def write_json(path: Path, value: dict[str, Any]) -> None:
    """Atomic replace prevents a partial terminal journal from looking complete."""
    temporary = path.with_name(path.name + "." + uuid4().hex + ".tmp")
    try:
        with temporary.open("x", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, allow_nan=False)
            handle.flush()
            os.fsync(handle.fileno())
        _permission_retry(lambda: temporary.replace(path))
    finally:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            # A locked temporary file is not a journal; do not mask the actual
            # persistence error or replace/truncate the previous complete file.
            pass


def read_json(path: Path) -> dict[str, Any]:
    """Corruption fails closed; the original bytes are not reset or deleted."""
    value = json.loads(_permission_retry(lambda: path.read_text(encoding="utf-8")))
    if not isinstance(value, dict):
        raise OSError("invalid journal")
    return value


class ImageStorage:
    def __init__(self, root: Path) -> None:
        self.root = root

    def upload(self, data: bytes) -> dict[str, Any]:
        """Decode, constrain and normalize EXIF before any model sees the image."""
        if not data or len(data) > MAX_UPLOAD:
            raise ImageInputError("请选择不超过10MB的图片。")
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(data)) as image:
                    if (
                        image.format not in {"PNG", "JPEG", "WEBP"}
                        or getattr(image, "n_frames", 1) != 1
                    ):
                        raise ImageInputError("仅支持静态PNG、JPEG或WebP图片。")
                    if image.width * image.height > MAX_PIXELS:
                        raise ImageInputError("图片超过800万像素，请先缩小后上传。")
                    image.load()
                    normalized = ImageOps.exif_transpose(image).convert("RGB")
        except (
            UnidentifiedImageError,
            OSError,
            Image.DecompressionBombError,
            Image.DecompressionBombWarning,
        ) as exc:
            raise ImageInputError("图片内容无效或无法安全解码；没有调用模型。") from exc
        media_id = "media_" + uuid4().hex
        directory = opaque_path(self.root / "media", media_id, "media")
        directory.mkdir(parents=True, exist_ok=False)
        (directory / "original.bin").write_bytes(data)
        normalized.save(directory / "image.png", format="PNG")
        row = {
            "media_id": media_id,
            "sha256": hashlib.sha256(data).hexdigest(),
            "pixel_image_sha256": hashlib.sha256(
                (directory / "image.png").read_bytes()
            ).hexdigest(),
            "width": normalized.width,
            "height": normalized.height,
            "bytes": len(data),
        }
        write_json(directory / "media.json", row)
        return row

    def media(self, media_id: str) -> dict[str, Any]:
        return read_json(
            opaque_path(self.root / "media", media_id, "media") / "media.json"
        )

    def image_path(self, media_id: str) -> Path:
        return opaque_path(self.root / "media", media_id, "media") / "image.png"

    def verify(self, media_id: str) -> dict[str, Any]:
        """Verify stored original and normalized pixels before reuse or download."""
        try:
            row = self.media(media_id)
            if (
                set(row)
                != {
                    "media_id",
                    "sha256",
                    "pixel_image_sha256",
                    "width",
                    "height",
                    "bytes",
                }
                or row.get("media_id") != media_id
                or any(
                    not isinstance(row.get(key), str) or not _HASH.fullmatch(row[key])
                    for key in ("sha256", "pixel_image_sha256")
                )
                or any(
                    isinstance(row.get(key), bool)
                    or not isinstance(row.get(key), int)
                    or not 1 <= row[key] <= bound
                    for key, bound in (
                        ("width", MAX_PIXELS),
                        ("height", MAX_PIXELS),
                        ("bytes", MAX_UPLOAD),
                    )
                )
                or row["width"] * row["height"] > MAX_PIXELS
            ):
                raise ImageInputError("服务器图片元数据无效；请重新上传，未调用模型。")
            directory = opaque_path(self.root / "media", media_id, "media")
            with (directory / "original.bin").open("rb") as handle:
                original = handle.read(MAX_UPLOAD + 1)
            with self.image_path(media_id).open("rb") as handle:
                pixels = handle.read(MAX_NORMALIZED_BYTES + 1)
            if (
                len(original) != row["bytes"]
                or len(original) > MAX_UPLOAD
                or len(pixels) > MAX_NORMALIZED_BYTES
                or hashlib.sha256(original).hexdigest() != row["sha256"]
                or hashlib.sha256(pixels).hexdigest() != row["pixel_image_sha256"]
            ):
                raise ImageInputError("服务器图片校验不一致；请重新上传，未调用模型。")
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(pixels)) as image:
                    if (
                        image.format != "PNG"
                        or getattr(image, "n_frames", 1) != 1
                        or image.size != (row["width"], row["height"])
                    ):
                        raise ImageInputError(
                            "服务器图片尺寸或格式与元数据不一致；请重新上传，未调用模型。"
                        )
                    image.load()
            return row
        except FileNotFoundError:
            raise
        except ImageInputError:
            raise
        except (
            OSError,
            ValueError,
            TypeError,
            KeyError,
            Image.DecompressionBombError,
            Image.DecompressionBombWarning,
        ):
            raise ImageInputError(
                "服务器图片无法校验；请重新上传，未调用模型。"
            ) from None

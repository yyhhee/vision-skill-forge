"""Explicit, saved media/model preparation settings; never hidden runtime defaults."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, field_validator

from core.schema import StrictModel


class ExecutionSettings(StrictModel):
    sample_fps: float = Field(default=1, gt=0, le=10)
    max_video_seconds: float = Field(default=30, gt=0, le=120)
    max_frames: int = Field(default=60, ge=1, le=300, strict=True)
    max_side: int = Field(default=1280, ge=256, le=4096, strict=True)
    tile_enabled: bool = False
    tile_width: int = Field(default=640, ge=128, le=2048, strict=True)
    tile_height: int = Field(default=640, ge=128, le=2048, strict=True)
    overlap_x: float = Field(default=0.2, ge=0, le=0.8)
    overlap_y: float = Field(default=0.2, ge=0, le=0.8)
    include_full_frame: bool = True
    dedup_metric: Literal["instance", "ios", "iou"] = "instance"
    dedup_threshold: float = Field(default=0.45, ge=0, le=1)
    dedup_keep: Literal["best_localization", "first"] = "best_localization"
    prompt_override: str | None = Field(default=None, max_length=2000)
    repetition_penalty: float = Field(default=1.05, ge=1, le=2, allow_inf_nan=False)

    @field_validator("repetition_penalty", mode="before")
    @classmethod
    def repetition_penalty_is_numeric(cls, value: Any) -> float | int:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            # Pydantic wraps ValueError as a validation issue; TypeError escapes.
            raise ValueError("防重复强度必须是1至2之间的数值。")  # noqa: TRY004
        return value

    @field_validator("prompt_override")
    @classmethod
    def nonblank_prompt(cls, value: str | None) -> str | None:
        if value is not None and (
            not value.strip()
            or any(
                ord(character) < 32 and character not in "\n\t" for character in value
            )
        ):
            raise ValueError(
                "提示词不能为空或包含控制字符；使用默认提示词时请清空覆写。"
            )
        return value

    def sample_params(self) -> dict[str, object]:
        return {
            "mode": "fps",
            "fps": self.sample_fps,
            "start_seconds": 0,
            "end_seconds": self.max_video_seconds,
            "max_frames": self.max_frames,
        }

    def resize_params(self) -> dict[str, object]:
        return {"mode": "long_side", "long_side": self.max_side}

    def tile_params(self) -> dict[str, object]:
        return {
            "tile_width": self.tile_width,
            "tile_height": self.tile_height,
            "overlap_x": self.overlap_x,
            "overlap_y": self.overlap_y,
            "include_full_frame": self.include_full_frame,
        }

    def dedup_params(self) -> dict[str, object]:
        return {
            "metric": self.dedup_metric,
            "threshold": self.dedup_threshold,
            "keep": self.dedup_keep,
        }

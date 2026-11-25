"""Versioned exact-region atoms; legacy @1.0 operators are unchanged."""

from __future__ import annotations

import hashlib
from copy import deepcopy
from pathlib import Path
from typing import Any, cast

from PIL import Image, ImageOps

from core.context import (
    ExecutionServices,
    Frame,
    FrameSet,
    ObjectSet,
    RegionSet,
    ScalarSet,
    TimedValue,
)
from core.region_geometry import matches, polygon


def media_image_bound(
    inputs: dict[str, Any],
    params: dict[str, Any],
    services: ExecutionServices,
    node_id: str,
) -> FrameSet:
    """Require exact original bytes and EXIF-normalized size before detection."""
    path = Path(inputs["media"])
    if hashlib.sha256(path.read_bytes()).hexdigest() != params["sha256"]:
        raise ValueError("标注原图指纹不一致，禁止套用坐标。")
    with Image.open(path) as source:
        image = ImageOps.exif_transpose(source).convert("RGB")
    if image.size != (params["width"], params["height"]):
        raise ValueError("标注原图尺寸不一致。")
    return FrameSet(
        [Frame(image, image.size)], source_path=str(path), source_kind="image"
    )


def filter_regions_exact(
    inputs: dict[str, Any],
    params: dict[str, Any],
    services: ExecutionServices,
    node_id: str,
) -> ObjectSet:
    """Filter by region union, preserving object identities and original boxes."""
    regions = [polygon(r.points) for r in cast(RegionSet, inputs["regions"]).items]
    if not regions:
        raise ValueError("区域集合为空，不能当成全图或区域外。")
    return ObjectSet(
        [
            deepcopy(item)
            for item in cast(ObjectSet, inputs["objects"]).items
            if any(
                matches(
                    item.bbox, p, params["membership_mode"], params["overlap_threshold"]
                )
                for p in regions
            )
            == (params["keep"] == "inside")
        ]
    )


def count_regions_exact(
    inputs: dict[str, Any],
    params: dict[str, Any],
    services: ExecutionServices,
    node_id: str,
) -> ScalarSet:
    """Count every region independently, including zero; overlap never steals owners."""
    return _count_regions(inputs, params, services, node_id, evidence=False)


def count_regions_with_evidence(inputs, params, services, node_id) -> ScalarSet:
    """The same count with exact contributor identities for result presentation."""
    return _count_regions(inputs, params, services, node_id, evidence=True)


def _count_regions(inputs, params, services, node_id, *, evidence) -> ScalarSet:
    regions = cast(RegionSet, inputs["regions"]).items
    objects = cast(ObjectSet, inputs["objects"]).items
    frames = cast(FrameSet, inputs["frames"]).items
    if not regions:
        raise ValueError("区域集合为空，无法逐区域计数。")
    output = []
    for region in regions:
        points = polygon(region.points)
        for frame in frames:
            contributors = [
                item
                for item in objects
                if item.frame_index == frame.frame_index
                and item.timestamp == frame.timestamp
                and matches(item.bbox, points, "center", 0.0)
            ]
            output.append(
                TimedValue(
                    region.id,
                    frame.timestamp,
                    len(contributors),
                    frame.frame_index,
                    {
                        "region_id": region.id,
                        "region_name": region.label,
                        "scope_type": "region",
                        **({"object_ids": [item.id for item in contributors], "count_source": node_id} if evidence else {}),
                    },
                )
            )
    return ScalarSet(output)

"""Exact geometry, identity, zero counts and legacy versions; no external model."""

from __future__ import annotations

import hashlib
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from core.context import (
    ExecutionServices,
    Frame,
    FrameSet,
    ObjectSet,
    Region,
    RegionSet,
)
from core.region_geometry import contains, matches, overlap_fraction, polygon
from operators.measure import measure_region_count
from operators.regions_exact import (
    count_regions_exact,
    filter_regions_exact,
    media_image_bound,
)
from tests.test_operator_semantics import obj

TRIANGLE = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)]


def test_actual_polygon_overlap_not_bounding_rectangle() -> None:
    assert overlap_fraction((0.75, 0.75, 0.9, 0.9), TRIANGLE) == 0
    assert overlap_fraction((0.2, 0.2, 0.8, 0.8), TRIANGLE) == pytest.approx(0.5)
    assert matches((0.2, 0.2, 0.8, 0.8), TRIANGLE, "overlap_ratio", 0.5)
    assert not matches((0.2, 0.2, 0.8, 0.8), TRIANGLE, "overlap_ratio", 0.51)
    assert matches((0.2, 0.2, 0.8, 0.8), TRIANGLE, "overlap", 0.99)
    assert contains((0.5, 0.5), TRIANGLE)
    assert not contains((0.75, 0.75), TRIANGLE)
    assert not matches((1.0, 0.0, 1.1, 0.1), TRIANGLE, "overlap_ratio", 0)
    assert not matches((0.0, 0.0, 0.0, 0.5), TRIANGLE, "center", 0)
    with pytest.raises(ValueError):
        matches((0.0, 0.0, 0.1, 0.1), TRIANGLE, "unknown", 0)


def test_concave_and_disconnected_clip_area_and_polygon_orientation() -> None:
    l_shape = polygon([[0, 0], [1, 0], [1, 0.3], [0.3, 0.3], [0.3, 1], [0, 1]])
    assert not contains((0.5, 0.5), l_shape)
    assert overlap_fraction((0, 0, 1, 1), l_shape) == pytest.approx(0.51)
    u_shape = polygon(
        [[0, 0], [1, 0], [1, 1], [0.8, 1], [0.8, 0.2], [0.2, 0.2], [0.2, 1], [0, 1]]
    )
    assert overlap_fraction((0, 0.4, 1, 1), u_shape) == pytest.approx(0.4)
    assert overlap_fraction((0, 0.4, 1, 1), list(reversed(u_shape))) == pytest.approx(
        0.4
    )
    assert overlap_fraction((2, 2, 3, 3), u_shape) == 0


@pytest.mark.parametrize(
    "points",
    [
        None,
        [],
        [[0, 0], [1, 1]],
        [[False, 0], [1, 0], [0, 1]],
        [[0, 0], [1, 0], [0, float("nan")]],
        [[0, 0], [1.1, 0], [0, 1]],
        [[0, 0], [1, 0], [0, 0]],
        [[0, 0], [0.5, 0], [1, 0]],
        [[0, 0], [1, 0.8], [0, 1], [0.8, 0]],
        [[0, 0], [0.001, 0.0008], [0, 0.001], [0.0008, 0]],
    ],
)
def test_bad_geometry_rejected_without_repair(points: Any) -> None:
    with pytest.raises(ValueError):
        polygon(points)


def test_filter_region_union_outside_and_preserved_identity(tmp_path: Path) -> None:
    regions = RegionSet([Region("tri", TRIANGLE, "三角形")])
    objects = ObjectSet(
        [obj("inside", (0.1, 0.1, 0.2, 0.2)), obj("outside", (0.7, 0.7, 0.9, 0.9))]
    )
    before = deepcopy(objects)
    services = ExecutionServices(None, tmp_path)
    p = {"membership_mode": "center", "overlap_threshold": 0.3, "keep": "inside"}
    result = filter_regions_exact(
        {"objects": objects, "regions": regions}, p, services, "filter"
    )
    assert [o.id for o in result.items] == ["inside"]
    assert result.items[0] is not objects.items[0] and objects == before
    p["keep"] = "outside"
    assert [
        o.id
        for o in filter_regions_exact(
            {"objects": objects, "regions": regions}, p, services, "filter"
        ).items
    ] == ["outside"]
    with pytest.raises(ValueError):
        filter_regions_exact(
            {"objects": objects, "regions": RegionSet([])}, p, services, "filter"
        )


def test_overlapping_regions_independent_zero_frames_and_legacy_first_assignment(
    tmp_path: Path,
) -> None:
    regions = RegionSet(
        [
            Region("left", [(0, 0), (0.6, 0), (0.6, 1), (0, 1)], "左"),
            Region("right", [(0.4, 0), (1, 0), (1, 1), (0.4, 1)], "右"),
        ]
    )
    frames = FrameSet(
        [
            Frame(
                Image.new("RGB", (10, 10)), (10, 10), frame_index=i, timestamp=float(i)
            )
            for i in (0, 1)
        ]
    )
    objects = ObjectSet([obj("shared", (0.45, 0.1, 0.55, 0.3))])
    inputs = {"objects": objects, "regions": regions, "frames": frames}
    services = ExecutionServices(None, tmp_path)
    new = count_regions_exact(inputs, {}, services, "count")
    assert {(i.key, i.frame_index): i.value for i in new.items} == {
        ("left", 0): 1,
        ("right", 0): 1,
        ("left", 1): 0,
        ("right", 1): 0,
    }
    assert all(i.metadata["region_name"] in {"左", "右"} for i in new.items)
    old = measure_region_count(inputs, {"membership_mode": "center"}, services, "old")
    assert {(i.key, i.frame_index): i.value for i in old.items} == {
        ("left", 0): 1,
        ("right", 0): 0,
        ("left", 1): 0,
        ("right", 1): 0,
    }
    with pytest.raises(ValueError):
        count_regions_exact({**inputs, "regions": RegionSet([])}, {}, services, "count")


def test_bound_image_checks_original_bytes_and_exif_normalized_size(
    tmp_path: Path,
) -> None:
    path = tmp_path / "original.jpg"
    image = Image.new("RGB", (40, 30), (20, 80, 160))
    exif = image.getexif()
    exif[274] = 6
    image.save(path, exif=exif)
    p = {
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "width": 30,
        "height": 40,
    }
    services = ExecutionServices(None, tmp_path)
    frames = media_image_bound({"media": path}, p, services, "image")
    assert frames.items[0].image.size == (30, 40)
    with pytest.raises(ValueError, match="尺寸"):
        media_image_bound({"media": path}, {**p, "width": 40}, services, "image")
    with pytest.raises(ValueError, match="指纹"):
        media_image_bound({"media": path}, {**p, "sha256": "0" * 64}, services, "image")

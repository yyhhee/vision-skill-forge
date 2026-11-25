"""Versioned direction measurement with a resolution-independent motion gate."""
from __future__ import annotations

import math
from copy import deepcopy

from core.context import ObjectSet, TrackSet, VectorSet
from .measure import measure_heading
from .tracking import track_iou


def measure_heading_ratio(inputs, params, services, node_id):
    """Apply the declared original-image diagonal ratio per track, before heading."""
    ratio = float(params["min_displacement_ratio"])
    if not math.isfinite(ratio) or not 0 <= ratio <= 1:
        raise ValueError("min_displacement_ratio must be between zero and one")
    output = []
    for track in inputs["tracks"].items:
        if not track.history:
            continue
        sizes = {tuple(item.original_size) for item in track.history}
        if len(sizes) != 1:
            raise ValueError("one track cannot mix original media resolutions")
        width, height = sizes.pop()
        if width <= 0 or height <= 0:
            raise ValueError("heading requires original media dimensions")
        effective = {**params, "min_displacement_pixels": math.hypot(width, height) * ratio}
        measured = measure_heading({"tracks": TrackSet([track])}, effective, services, node_id)
        output.extend(measured.items)
    return VectorSet(output)


def objects_copy(inputs, params, services, node_id):
    """An explicit branch-local entity snapshot before a mutating tracker."""
    return ObjectSet(deepcopy(inputs["objects"].items))


def track_iou_namespaced(inputs, params, services, node_id):
    """Independent trackers cannot accidentally share the same identity string."""
    output = track_iou({"objects": ObjectSet(deepcopy(inputs["objects"].items))}, params, services, node_id)
    for track in output.items:
        track.id = f"{node_id}:{track.id}"
        for sample in track.history:
            sample.track_id = track.id
    return output


__all__ = ["measure_heading_ratio", "objects_copy", "track_iou_namespaced"]

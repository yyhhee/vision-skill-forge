"""Exact, versioned result evidence; never infer membership from raw detections."""
from __future__ import annotations

from copy import deepcopy

from core.context import EvidenceRef, EvidenceSet


def _sets(value):
    return value if isinstance(value, list) else [value]


def evidence_from_count(inputs, params, services, node_id):
    objects = {}
    for source in _sets(inputs["objects"]):
        for item in source.items:
            key = (item.id, item.frame_index, item.timestamp)
            if key in objects and objects[key] != item:
                raise ValueError("conflicting object evidence identity")
            objects[key] = item
    events = inputs.get("events")
    output, seen_objects = [], set()
    for source in _sets(inputs["measurements"]):
        for sample in source.items:
            metadata = sample.metadata
            ids = metadata.get("object_ids")
            if not isinstance(ids, list) or any(not isinstance(value, str) for value in ids):
                raise ValueError("count evidence requires explicit contributor IDs")
            matching = []
            if params["mode"] == "event":
                if events is None:
                    raise ValueError("event evidence requires explicit events")
                matching = [event for event in events.items
                            if (event.entity_id == sample.key
                                or metadata.get("region_id") == event.metadata.get("region_id") is not None)
                            and event.metadata.get("qualification_start_time", event.start_time) <= sample.timestamp <= event.end_time]
                if not matching:
                    continue
            copied = deepcopy(metadata)
            copied["event_ids"] = [event.id for event in matching]
            output.append(EvidenceRef(
                f"{node_id}:measurement:{len(output)}", metadata["count_source"], "count",
                entity_id=sample.key, region_id=metadata.get("region_id"), frame_index=sample.frame_index,
                timestamp=sample.timestamp, value=sample.value, metadata=copied,
            ))
            for identifier in ids:
                key = (identifier, sample.frame_index, sample.timestamp)
                if key not in objects:
                    raise ValueError("count references missing exact-frame object evidence")
                item = objects[key]
                # A shared target in overlapping regions is drawn once; all
                # region associations stay available for causal event labels.
                group_key = (key, metadata.get("region_id"))
                if group_key in seen_objects:
                    continue
                seen_objects.add(group_key)
                output.append(EvidenceRef(
                    f"{node_id}:object:{len(output)}", item.source_node, "object",
                    entity_id=item.id, track_id=item.track_id, region_id=metadata.get("region_id"),
                    frame_index=item.frame_index, timestamp=item.timestamp, bbox=item.bbox,
                    metadata={"label": item.label, "phrase": item.phrase, "original_size": item.original_size,
                              "event_ids": [event.id for event in matching]},
                ))
    return EvidenceSet(output)

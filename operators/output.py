from __future__ import annotations

import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from core.context import (
    EventSet,
    Frame,
    FrameSet,
    ObjectSet,
    RegionSet,
    RenderedMedia,
    ScalarSet,
    TimedValue,
    VectorSet,
    VisualObject,
)


def _font(size=18):
    for path in (r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\simhei.ttf"):
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def _draw_arrow(draw, start, end, *, color="cyan", width=4):
    draw.line([start, end], fill=color, width=width)
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = math.hypot(dx, dy)
    if length <= 1e-9:
        return
    ux, uy = dx / length, dy / length
    head = min(16.0, max(8.0, length * 0.18))
    spread = head * 0.55
    base_x, base_y = end[0] - ux * head, end[1] - uy * head
    left = (base_x - uy * spread, base_y + ux * spread)
    right = (base_x + uy * spread, base_y - ux * spread)
    draw.polygon([end, left, right], fill=color)


def _label_position(anchor, index: int, line_height: int = 22):
    """Place labels sharing a top-left anchor on separate readable rows."""

    x, y = anchor
    return int(x), int(y + max(0, int(index)) * line_height)


def _compact_text(draw, text, font, maximum_width):
    """Bound presentation text without changing any saved business label."""
    text = str(text)
    if draw.textlength(text, font=font) <= maximum_width:
        return text
    while text and draw.textlength(text + "…", font=font) > maximum_width:
        text = text[:-1]
    return text + "…"


def _compact_label(draw, text, font, anchors, image_size, occupied, *, maximum_width=180):
    """Greedily place a short label; crowded labels may hide, boxes never do."""
    width, height = image_size
    text = _compact_text(draw, text, font, min(maximum_width, max(1, width - 8)))
    text_width = int(draw.textlength(text, font=font)) + 6
    line_height = 22
    for x, y in anchors:
        x = max(2, min(int(x), width - text_width - 2))
        y = max(0, min(int(y), height - line_height - 2))
        rectangle = (x, y, x + text_width, y + line_height)
        if any(rectangle[0] < other[2] and other[0] < rectangle[2]
               and rectangle[1] < other[3] and other[1] < rectangle[3] for other in occupied):
            continue
        occupied.append(rectangle)
        return text, (x + 3, y), rectangle
    return None


def _active_values(values, frame):
    if values is None:
        return []
    return [
        item
        for item in values.items
        if item.frame_index is None or item.frame_index == frame.frame_index
    ]


def _region_centers(regions):
    if regions is None:
        return {}
    result = {}
    for region in regions.items:
        if region.points:
            result[region.id] = (
                sum(point[0] for point in region.points) / len(region.points),
                sum(point[1] for point in region.points) / len(region.points),
            )
    return result


def _active_events_for_frame(events, frame, object_items, params):
    """Select event evidence visible on one rendered frame.

    Runtime event times remain causal.  Offline result media may additionally
    project a confirmed entity event back to the first observation of the same
    track/object, so viewers can follow the complete evidence trajectory instead
    of seeing the label appear only after enough motion frames were collected.
    """

    if events is None:
        return []
    mode = params.get("event_time_window", "event")
    first_seen: dict[str, float] = {}
    if mode == "track_history":
        for item in object_items:
            entity_id = item.track_id or item.id
            first_seen[entity_id] = min(
                item.timestamp,
                first_seen.get(entity_id, item.timestamp),
            )

    active = []
    for event in events.items:
        start_time = event.start_time
        if mode == "event" and params.get("_causal_events", False):
            trigger_time = event.metadata.get("trigger_time", start_time)
            if (
                isinstance(trigger_time, bool)
                or not isinstance(trigger_time, (int, float))
                or not math.isfinite(trigger_time)
            ):
                raise ValueError("event trigger time must be finite numeric evidence")
            start_time = max(start_time, trigger_time)
        if mode == "track_history" and event.entity_id != "global":
            start_time = min(start_time, first_seen.get(event.entity_id, start_time))
        if start_time <= frame.timestamp <= event.end_time:
            active.append(event)
    return active


def _annotate(
    frame,
    objects,
    regions,
    directions,
    measurements,
    events,
    params,
    evidence=None,
):
    image = frame.image.copy().convert("RGB")
    draw = ImageDraw.Draw(image)
    font = _font()
    object_items = []
    if objects is not None:
        for entity in objects.items:
            object_items.extend(entity.history if hasattr(entity, "history") else [entity])
    object_regions = {}
    if evidence is not None:
        visible = [item for item in evidence.items if item.frame_index == frame.frame_index and item.timestamp == frame.timestamp]
        region_ids = {item.region_id for item in visible if item.region_id is not None}
        if regions is not None:
            regions = RegionSet([region for region in regions.items if region.id in region_ids])
        measurements = ScalarSet([
            TimedValue(item.entity_id, item.timestamp, item.value, item.frame_index, item.metadata)
            for item in visible if item.evidence_type == "count"
        ])
        unique = {(item.id, item.frame_index, item.timestamp): item for item in object_items}
        for item in visible:
            if item.evidence_type != "object":
                continue
            key = (item.entity_id, item.frame_index, item.timestamp)
            object_regions.setdefault(key, set()).add(item.region_id)
            unique.setdefault(key, VisualObject(
                item.entity_id, item.metadata["label"], item.metadata["phrase"], item.bbox,
                item.frame_index, item.timestamp, item.source_node, track_id=item.track_id,
                original_size=tuple(item.metadata["original_size"]),
            ))
        object_items = list(unique.values())
        objects = ObjectSet(object_items)
    active_events = _active_events_for_frame(
        events, frame, object_items,
        {**params, "_causal_events": True} if evidence is not None else params,
    )
    active_by_entity = {event.entity_id: event.label for event in active_events}
    compact = evidence is not None or params.get("use_display_names", False)
    object_font = _font(14) if compact else font
    panel_lines = []
    panel = None
    if compact and measurements is not None and params.get("show_measurements", True):
        for item in _active_values(measurements, frame):
            name = item.metadata.get("region_name") or ("总数" if item.key == "global" else item.key)
            line = f"{name}: {item.value}"
            if events is not None and params.get("show_event_labels", True):
                line += " · 已触发" if item.key in active_by_entity else " · 观察中"
            panel_lines.append(line)
    if compact and not panel_lines and active_events and params.get("show_event_labels", True):
        # Entity events get one summary per event label, not the same long
        # alarm phrase stamped onto every contributing box.
        region_names = {region.id: region.label for region in regions.items} if regions is not None else {}
        regional = {event.entity_id for event in active_events if event.entity_id in region_names}
        panel_lines.extend(f"{region_names[identifier]} · 已触发" for identifier in sorted(regional))
        other = [event for event in active_events if event.entity_id not in regional]
        for label in dict.fromkeys(event.label for event in other):
            total = sum(event.label == label for event in other)
            panel_lines.append(f"{label} · {total} 项")
    if panel_lines:
        maximum_lines = max(1, min(10, (image.height - 16) // 23))
        if len(panel_lines) > maximum_lines:
            remaining = len(panel_lines) - maximum_lines + 1
            panel_lines = panel_lines[:maximum_lines - 1] + [f"另 {remaining} 项，详见结果表"]
        panel_lines = [_compact_text(draw, line, font, max(1, image.width - 30)) for line in panel_lines]
        widest = max(draw.textlength(line, font=font) for line in panel_lines)
        panel = (max(4, round(image.width - widest - 18)), 4, image.width - 4, 10 + 23 * len(panel_lines))
    occupied_labels = [panel] if panel else []
    if compact:
        # Labels may use free space around targets, never erase another small
        # target's box with an opaque label background in dense images.
        occupied_labels.extend((round(item.bbox[0] * image.width), round(item.bbox[1] * image.height),
                                round(item.bbox[2] * image.width), round(item.bbox[3] * image.height))
                               for item in object_items if item.frame_index == frame.frame_index)
    if objects is not None:
        label_rows = {}
        for item in object_items:
            if item.frame_index != frame.frame_index:
                continue
            width, height = image.size
            raw_x0, raw_y0, raw_x1, raw_y1 = item.bbox
            x0, x1 = sorted((raw_x0, raw_x1))
            y0, y1 = sorted((raw_y0, raw_y1))
            box = (round(x0 * width), round(y0 * height), round(x1 * width), round(y1 * height))
            event_label = active_by_entity.get(item.track_id or item.id)
            if event_label is None and evidence is not None:
                labels = [active_by_entity[region] for region in sorted(
                    region for region in object_regions.get((item.id, item.frame_index, item.timestamp), set()) if region in active_by_entity
                )]
                event_label = " / ".join(dict.fromkeys(labels)) or None
            color = "orange" if event_label else "red"
            draw.rectangle(box, outline=color, width=4 if event_label else 3)
            show_base_label = params.get("show_labels", True)
            show_event_label = bool(
                event_label and params.get("show_event_labels", True)
            ) and not compact
            if show_base_label or show_event_label:
                suffix = (
                    f" [{item.track_id}]"
                    if show_base_label and params.get("show_track_id") and item.track_id
                    else ""
                )
                event_suffix = f" {event_label}" if show_event_label else ""
                label = item.label if show_base_label else ""
                anchor = (box[0], max(0, box[1] - 22))
                row = label_rows.get(anchor, 0)
                label_rows[anchor] = row + 1
                text = (label + suffix + event_suffix).strip()
                if compact:
                    placed = _compact_label(draw, text, object_font, [(box[0], box[1] - 24), (box[0], box[3] + 2)], image.size, occupied_labels)
                    if placed:
                        text, position, background = placed
                        draw.rectangle(background, fill="black")
                        draw.text(position, text, fill=color, font=object_font)
                else:
                    draw.text(_label_position(anchor, row), text, fill=color, font=font)
        if params.get("show_trajectory"):
            grouped = {}
            for item in object_items:
                if item.track_id and item.frame_index <= frame.frame_index:
                    x0, y0, x1, y1 = item.bbox
                    grouped.setdefault(item.track_id, []).append(
                        (item.frame_index, (round((x0 + x1) * image.width / 2), round((y0 + y1) * image.height / 2)))
                    )
            for history in grouped.values():
                points = [point for _, point in sorted(history)]
                if len(points) > 1:
                    draw.line(points, fill="cyan", width=2)
    if regions is not None and params.get("show_regions", True):
        width, height = image.size
        for region in regions.items:
            polygon = [(round(x * width), round(y * height)) for x, y in region.points]
            if not polygon:
                continue
            label = active_by_entity.get(region.id) if compact else None
            color = "orange" if label else "yellow"
            draw.line(polygon + [polygon[0]], fill=color, width=3)
            if compact:
                placed = _compact_label(draw, region.label, font, [polygon[0], (polygon[0][0], polygon[0][1] - 24)], image.size, occupied_labels)
                if placed:
                    text, position, background = placed
                    draw.rectangle(background, fill="black")
                    draw.text(position, text, fill=color, font=font)
            else:
                draw.text(polygon[0], region.label, fill=color, font=font)
    if directions is not None and params.get("show_directions", True):
        region_centers = _region_centers(regions)
        region_names = {region.id: region.label for region in regions.items} if regions is not None else {}
        for direction in _active_values(directions, frame):
            metadata = direction.metadata or {}
            if metadata.get("start") is not None and metadata.get("end") is not None:
                start_normalized = metadata["start"]
                end_normalized = metadata["end"]
            else:
                cx, cy = region_centers.get(direction.key, (0.5, 0.12))
                dx, dy = direction.value
                norm = math.hypot(dx, dy)
                if norm <= 1e-9:
                    continue
                dx, dy = dx / norm, dy / norm
                half_length = 0.10
                start_normalized = [cx - dx * half_length, cy - dy * half_length]
                end_normalized = [cx + dx * half_length, cy + dy * half_length]
            start = (
                round(min(1.0, max(0.0, start_normalized[0])) * image.width),
                round(min(1.0, max(0.0, start_normalized[1])) * image.height),
            )
            end = (
                round(min(1.0, max(0.0, end_normalized[0])) * image.width),
                round(min(1.0, max(0.0, end_normalized[1])) * image.height),
            )
            _draw_arrow(draw, start, end)
            if params.get("show_labels", True):
                label = f"{region_names[direction.key]} · 参考方向" if direction.key in region_names else "参考方向"
                draw.text((start[0], max(0, start[1] - 22)), label if params.get("use_display_names") else direction.key, fill="cyan", font=font)
    if measurements is not None and params.get("show_measurements", True) and not compact:
        active_measurements = _active_values(measurements, frame)
        if active_measurements:
            lines = [f"{(item.metadata.get('region_name') or ('总数' if item.key == 'global' else item.key)) if evidence is not None else item.key}: {item.value}" for item in active_measurements]
            line_height = 23
            widest = max((draw.textlength(line, font=font) for line in lines), default=0)
            left = max(4, round(image.width - widest - 18))
            top = 4
            bottom = top + line_height * len(lines) + 6
            draw.rectangle((left, top, image.width - 4, bottom), fill=(0, 0, 0))
            for index, line in enumerate(lines):
                draw.text(
                    (left + 7, top + 3 + index * line_height),
                    line,
                    fill="lime",
                    font=font,
                )
    global_labels = [event.label for event in active_events if event.entity_id == "global"]
    if global_labels and not compact:
        draw.text((8, 8), " | ".join(global_labels), fill="orange", font=font)
    if panel:
        draw.rectangle(panel, fill="black")
        for index, line in enumerate(panel_lines):
            draw.text((panel[0] + 7, panel[1] + 3 + index * 23), line, fill="orange" if "已触发" in line else "lime", font=font)
    return image


def _source_backed_frames(frames: FrameSet) -> FrameSet:
    """Rehydrate sampled frames from the uploaded media for source-size output.

    Detection frames may have been resized, padded, tiled, or cropped.  All
    operator results are already mapped back to source-normalized coordinates,
    so drawing on the uploaded pixels is both more faithful and avoids padding
    geometry leaking into the presentation layer.
    """

    if not frames.source_path:
        return frames
    source = Path(frames.source_path)
    if not source.is_file():
        raise ValueError(f"source media no longer exists: {source}")

    # A tiled/cropped FrameSet can contain several derived images for one source
    # frame.  Source presentation must emit that source frame only once.
    unique = []
    seen = set()
    for frame in frames.items:
        if frame.frame_index not in seen:
            unique.append(frame)
            seen.add(frame.frame_index)

    restored: list[Frame] = []
    if frames.source_kind == "image":
        source_image = Image.open(source).convert("RGB")
        for frame in unique:
            restored.append(
                Frame(
                    image=source_image.copy(),
                    original_size=source_image.size,
                    frame_index=frame.frame_index,
                    timestamp=frame.timestamp,
                    source_entity_id=frame.source_entity_id,
                )
            )
    elif frames.source_kind == "video":
        capture = cv2.VideoCapture(str(source))
        if not capture.isOpened():
            raise ValueError(f"cannot reopen source video for drawing: {source}")
        try:
            for frame in unique:
                capture.set(cv2.CAP_PROP_POS_FRAMES, int(frame.frame_index))
                ok, bgr = capture.read()
                if not ok:
                    raise ValueError(
                        f"cannot read source video frame {frame.frame_index}: {source}"
                    )
                image = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
                restored.append(
                    Frame(
                        image=image,
                        original_size=image.size,
                        frame_index=frame.frame_index,
                        timestamp=frame.timestamp,
                        source_entity_id=frame.source_entity_id,
                    )
                )
        finally:
            capture.release()
    else:
        return frames
    return FrameSet(
        restored,
        source_path=frames.source_path,
        source_kind=frames.source_kind,
        source_fps=frames.source_fps,
    )


def _write_browser_playable_video(path, images, fps, output_size):
    """Write annotated video as H.264/yuv420p/faststart so browsers can play it.

    OpenCV's ``mp4v`` (MPEG-4 Part 2) files cannot be decoded by Chrome/Edge,
    which made annotated videos invisible in the Gradio UI. Prefer imageio's
    bundled ffmpeg (libx264); fall back to cv2 mp4v only when unavailable.
    """
    width, height = output_size
    try:
        import imageio.v2 as imageio

        even_size = (width - width % 2, height - height % 2)
        with imageio.get_writer(
            str(path),
            fps=fps,
            codec="libx264",
            quality=7,
            pixelformat="yuv420p",
            macro_block_size=1,
            output_params=["-movflags", "faststart"],
        ) as writer:
            for image in images:
                if image.size != even_size:
                    image = image.resize(even_size)
                writer.append_data(np.asarray(image))
        return
    except Exception:
        # A Python imageio install without a working ffmpeg binary (or a
        # codec unavailable on the host) must not leave a half-written file.
        # The OpenCV fallback still produces a result for non-browser clients.
        path.unlink(missing_ok=True)
    writer = cv2.VideoWriter(
        str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height)
    )
    if not writer.isOpened():
        raise ValueError(f"cannot create annotated video: {path}")
    for image in images:
        if image.size != output_size:
            image = image.resize(output_size)
        writer.write(cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR))
    writer.release()


def output_draw(inputs, params, services, node_id):
    frames = inputs["frames"]
    if not frames.items:
        raise ValueError("cannot draw an empty FrameSet")
    size_mode = params.get("output_size_mode", "source")
    if size_mode == "source":
        frames = _source_backed_frames(frames)
    frame = frames.items[0]
    objects = inputs.get("objects")
    regions = inputs.get("regions")
    directions = inputs.get("directions")
    if isinstance(directions, list):
        directions = VectorSet([value for source in directions for value in source.items])
    measurements = inputs.get("measurements")
    events = inputs.get("events")
    evidence = inputs.get("evidence")
    services.output_dir.mkdir(parents=True, exist_ok=True)
    if size_mode == "source":
        output_size = tuple(frame.original_size)
    elif size_mode == "processed":
        output_size = tuple(frame.image.size)
    else:
        output_size = (
            int(params["output_width"]), int(params["output_height"])
        )
    if frames.source_kind == "video":
        path = services.output_dir / f"{node_id}.mp4"
        width, height = output_size
        fps_mode = params.get("output_fps_mode", "sample_timeline")
        if fps_mode == "fixed":
            fps = float(params["output_fps"])
        elif fps_mode == "source":
            fps = frames.source_fps or 2.0
        elif len(frames.items) > 1:
            intervals = [b.timestamp - a.timestamp for a, b in zip(frames.items, frames.items[1:]) if b.timestamp > a.timestamp]
            fps = 1.0 / (sum(intervals) / len(intervals)) if intervals else (frames.source_fps or 2.0)
        else:
            fps = frames.source_fps or 2.0
        annotated_images = []
        for video_frame in frames.items:
            image = _annotate(
                video_frame,
                objects,
                regions,
                directions,
                measurements,
                events,
                params,
                evidence,
            )
            if image.size != output_size:
                image = image.resize(output_size)
            annotated_images.append(image)
        _write_browser_playable_video(path, annotated_images, fps, output_size)
        return RenderedMedia(str(path), "video")
    image = _annotate(
        frame, objects, regions, directions, measurements, events, params, evidence
    )
    if image.size != output_size:
        image = image.resize(output_size)
    path = services.output_dir / f"{node_id}.png"
    image.save(path)
    return RenderedMedia(str(path), "image")


def output_draw_causal(inputs, params, services, node_id):
    """Version 1.1 gates alarms at qualification, independently of display flags."""
    return output_draw(inputs, {**params, "_causal_events": True}, services, node_id)


def output_alert(inputs, params, services, node_id):
    for event in inputs["events"].items:
        event.label = params["label"]
    return EventSet(list(inputs["events"].items))

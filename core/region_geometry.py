"""Pure normalized polygon geometry shared by compilation and execution."""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import Any

Point = tuple[float, float]
EPS = 1e-10


def cross(a: Point, b: Point, c: Point) -> float:
    """Signed twice-area of the triangle a,b,c."""
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def on_segment(p: Point, a: Point, b: Point) -> bool:
    """Include polygon boundaries deterministically."""
    return (
        abs(cross(a, b, p)) <= EPS
        and min(a[0], b[0]) - EPS <= p[0] <= max(a[0], b[0]) + EPS
        and min(a[1], b[1]) - EPS <= p[1] <= max(a[1], b[1]) + EPS
    )


def area(points: Sequence[Point]) -> float:
    """Unsigned polygon area, including clipped concave polygon paths."""
    return (
        abs(
            sum(
                p[0] * points[(i + 1) % len(points)][1]
                - points[(i + 1) % len(points)][0] * p[1]
                for i, p in enumerate(points)
            )
        )
        / 2
        if points
        else 0.0
    )


def polygon(raw: Any) -> list[Point]:
    """Reject invalid/self-intersecting polygons rather than repairing coordinates."""
    if not isinstance(raw, (list, tuple)) or not 3 <= len(raw) <= 500:
        raise ValueError("区域须为3–500个点的简单多边形。")
    points: list[Point] = []
    for p in raw:
        if (
            not isinstance(p, (list, tuple))
            or len(p) != 2
            or any(
                isinstance(v, bool)
                or not isinstance(v, (int, float))
                or not math.isfinite(v)
                or not 0 <= v <= 1
                for v in p
            )
        ):
            raise ValueError("区域坐标须为原图0–1范围的有限数值。")
        points.append((float(p[0]), float(p[1])))
    if len(set(points)) != len(points) or area(points) <= EPS:
        raise ValueError("区域点重复或面积为零，请重新绘制。")
    for i, a in enumerate(points):
        b = points[(i + 1) % len(points)]
        for j in range(i + 1, len(points)):
            if j == i + 1 or i == 0 and j == len(points) - 1:
                continue
            c, d = points[j], points[(j + 1) % len(points)]
            ab_c, ab_d, cd_a, cd_b = (
                cross(a, b, c),
                cross(a, b, d),
                cross(c, d, a),
                cross(c, d, b),
            )
            crosses = (
                (ab_c > EPS and ab_d < -EPS) or (ab_c < -EPS and ab_d > EPS)
            ) and ((cd_a > EPS and cd_b < -EPS) or (cd_a < -EPS and cd_b > EPS))
            if crosses or any(
                (
                    on_segment(c, a, b),
                    on_segment(d, a, b),
                    on_segment(a, c, d),
                    on_segment(b, c, d),
                )
            ):
                raise ValueError("区域边界自交或自接触，请重新绘制。")
    return points


def contains(point: Point, points: Sequence[Point]) -> bool:
    """Ray casting for simple, including concave, polygons; boundary is inside."""
    inside = False
    previous = points[-1]
    for current in points:
        if on_segment(point, previous, current):
            return True
        if (current[1] > point[1]) != (previous[1] > point[1]) and point[0] < (
            previous[0] - current[0]
        ) * (point[1] - current[1]) / (previous[1] - current[1]) + current[0]:
            inside = not inside
        previous = current
    return inside


def _triangles(points: Sequence[Point]) -> list[list[Point]]:
    """Ear clipping for a validated simple polygon, including concave outlines."""
    remaining = list(points)
    # Collinear intermediate points do not change the covered area and can
    # prevent an otherwise valid ear from being selected.
    changed = True
    while changed and len(remaining) > 3:
        changed = False
        for index, current in enumerate(remaining):
            previous, following = remaining[index - 1], remaining[(index + 1) % len(remaining)]
            if cross(previous, current, following) == 0 and all(
                min(previous[axis], following[axis]) <= current[axis] <= max(previous[axis], following[axis])
                for axis in (0, 1)
            ):
                del remaining[index]
                changed = True
                break
    signed = sum(a[0] * remaining[(i + 1) % len(remaining)][1]
                 - remaining[(i + 1) % len(remaining)][0] * a[1]
                 for i, a in enumerate(remaining))
    if signed < 0:
        remaining.reverse()
    output = []
    while len(remaining) > 3:
        for index, current in enumerate(remaining):
            previous, following = remaining[index - 1], remaining[(index + 1) % len(remaining)]
            turn = cross(previous, current, following)
            if turn <= 0:
                continue
            others = [p for j, p in enumerate(remaining)
                      if j not in {index, (index - 1) % len(remaining), (index + 1) % len(remaining)}]
            tolerance = EPS * turn
            if any(cross(previous, current, p) >= -tolerance
                   and cross(current, following, p) >= -tolerance
                   and cross(following, previous, p) >= -tolerance for p in others):
                continue
            output.append([previous, current, following])
            del remaining[index]
            break
        else:
            raise ValueError("区域边界无法可靠计算重叠，请简化边界后重新标注。")
    output.append(remaining)
    return output


def _convex_intersection(subject: list[Point], clip: list[Point]) -> list[Point]:
    result = subject
    for index, edge_start in enumerate(clip):
        edge_end = clip[(index + 1) % len(clip)]
        old, result = result, []
        if not old:
            break
        previous = old[-1]
        previous_side = cross(edge_start, edge_end, previous)
        for current in old:
            side = cross(edge_start, edge_end, current)
            was_in, is_in = previous_side >= 0, side >= 0
            if was_in != is_in:
                ratio = previous_side / (previous_side - side)
                result.append((previous[0] + ratio * (current[0] - previous[0]),
                               previous[1] + ratio * (current[1] - previous[1])))
            if is_in:
                result.append(current)
            previous, previous_side = current, side
    return result


def positive_area_overlap(first: Any, second: Any) -> bool:
    """Detect area overlap of simple polygons; touching edges/points is allowed.

    Bboxes only reject disjoint pairs. Concave polygons are triangulated and
    convex intersections measured, so their empty notches are never filled.
    Numerical zero uses the same normalized-area EPS as polygon validation.
    """
    left, right = polygon(first), polygon(second)
    if any(min(max(p[axis] for p in left), max(p[axis] for p in right))
           <= max(min(p[axis] for p in left), min(p[axis] for p in right))
           for axis in (0, 1)):
        return False
    total = 0.0
    left_triangles, right_triangles = _triangles(left), _triangles(right)
    for triangle_left in left_triangles:
        for triangle_right in right_triangles:
            total += area(_convex_intersection(triangle_left, triangle_right))
            if total > EPS:
                return True
    return False


def overlap_fraction(box: Sequence[float], points: Sequence[Point]) -> float:
    """Clip the actual polygon against the object rectangle; divide by box area."""
    x0, y0, x1, y1 = box
    size = (x1 - x0) * (y1 - y0)
    if x1 <= x0 or y1 <= y0:
        return 0.0
    clipped = list(points)
    for axis, bound, sign in ((0, x0, 1), (0, x1, -1), (1, y0, 1), (1, y1, -1)):
        old, clipped = clipped, []
        if not old:
            return 0.0
        previous = old[-1]
        for current in old:
            was_in = sign * (previous[axis] - bound) >= 0
            is_in = sign * (current[axis] - bound) >= 0
            if was_in != is_in:
                ratio = (bound - previous[axis]) / (current[axis] - previous[axis])
                clipped.append(
                    (
                        previous[0] + ratio * (current[0] - previous[0]),
                        previous[1] + ratio * (current[1] - previous[1]),
                    )
                )
            if is_in:
                clipped.append(current)
            previous = current
    return min(1.0, max(0.0, area(clipped) / size))


def matches(
    box: Sequence[float], points: Sequence[Point], mode: str, threshold: float
) -> bool:
    """Center, positive-area overlap or object-area overlap ratio, explicitly."""
    if box[2] <= box[0] or box[3] <= box[1]:
        return False
    if mode == "center":
        return contains(((box[0] + box[2]) / 2, (box[1] + box[3]) / 2), points)
    ratio = overlap_fraction(box, points)
    if mode == "overlap":
        return ratio > EPS
    if mode == "overlap_ratio":
        return ratio > EPS and ratio + EPS >= threshold
    raise ValueError("unsupported region membership mode")

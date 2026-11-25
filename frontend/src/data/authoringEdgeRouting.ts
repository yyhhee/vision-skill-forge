export type RoutePoint = { x: number; y: number };

export type WorkbenchLaneInterval = {
  id: string;
  rail: number;
  start: number;
  end: number;
};

/** Reuse lanes only for non-overlapping vertical runs on the same outside rail. */
export function assignWorkbenchWireLanes(intervals: WorkbenchLaneInterval[]) {
  const result: Record<string, { lane: number; lanes: number }> = {};
  const rails = new Map<number, WorkbenchLaneInterval[]>();
  for (const interval of intervals) {
    const entries = rails.get(interval.rail) ?? [];
    entries.push(interval);
    rails.set(interval.rail, entries);
  }
  for (const entries of rails.values()) {
    const ends: number[] = [];
    const assigned = [...entries].sort(
      (a, b) =>
        Math.min(a.start, a.end) - Math.min(b.start, b.end) ||
        a.id.localeCompare(b.id),
    );
    for (const entry of assigned) {
      const start = Math.min(entry.start, entry.end),
        end = Math.max(entry.start, entry.end);
      let lane = ends.findIndex((previous) => previous + 8 < start);
      if (lane < 0) lane = ends.length;
      ends[lane] = end;
      result[entry.id] = { lane, lanes: 0 };
    }
    for (const entry of entries) result[entry.id].lanes = ends.length;
  }
  return result;
}

/** Keep separate rails inside the existing gutter, without growing graph width. */
export function workbenchResultLaneOffset(lane: number, lanes: number) {
  return lanes > 1
    ? Math.max(0, Math.min(lane, lanes - 1)) * Math.min(4, 14 / (lanes - 1))
    : 0;
}

/** Separate picture distribution from result wires, even over several rows. */
export const workbenchRailX = (
  kind: "media" | "result" | "resource",
  sourceLeft: number,
  targetLeft: number,
) =>
  Math.min(sourceLeft, targetLeft) -
  (kind === "media" ? 44 : kind === "resource" ? 32 : 20);

/** A rounded orthogonal path. Coordinates are a view concern, never AST edges. */
export function roundedOrthogonalPath(
  points: RoutePoint[],
  radius = 5,
): string {
  const path = [`M ${points[0].x} ${points[0].y}`];
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const next = points[index + 1];
    const incoming = Math.hypot(current.x - previous.x, current.y - previous.y);
    const outgoing = Math.hypot(next.x - current.x, next.y - current.y);
    const bend = Math.min(radius, incoming / 2, outgoing / 2);
    if (!incoming || !outgoing) continue;
    const before = {
      x: current.x - ((current.x - previous.x) / incoming) * bend,
      y: current.y - ((current.y - previous.y) / incoming) * bend,
    };
    const after = {
      x: current.x + ((next.x - current.x) / outgoing) * bend,
      y: current.y + ((next.y - current.y) / outgoing) * bend,
    };
    path.push(
      `L ${before.x} ${before.y} Q ${current.x} ${current.y} ${after.x} ${after.y}`,
    );
  }
  const end = points[points.length - 1];
  path.push(`L ${end.x} ${end.y}`);
  return path.join(" ");
}

/**
 * A common picture fans out along the cards' outside rail, then enters each
 * branch through its own top gap. A default smoothstep to a later row would
 * pass under an earlier card and look like that branch's output.
 */
export function routeWorkbenchMediaInput({
  source,
  target,
  sourceLeft,
  targetLeft,
}: {
  source: RoutePoint;
  target: RoutePoint;
  sourceLeft: number;
  targetLeft: number;
}) {
  const railX = workbenchRailX("media", sourceLeft, targetLeft);
  const exitY = source.y + 18;
  const entryY = target.y - 22;
  const points = [
    source,
    { x: source.x, y: exitY },
    { x: railX, y: exitY },
    { x: railX, y: entryY },
    { x: target.x, y: entryY },
    target,
  ];
  return {
    points,
    path: roundedOrthogonalPath(points),
    labelX: target.x,
    labelY: entryY,
  };
}

/** Scene inputs travel outside intervening cards; they are not sequential steps. */
export function routeWorkbenchResourceInput({
  source,
  target,
  sourceLeft,
  targetLeft,
  sourceRowBottom,
  leftmost,
}: {
  source: RoutePoint;
  target: RoutePoint;
  sourceLeft: number;
  targetLeft: number;
  sourceRowBottom: number;
  leftmost: number;
}) {
  const railX = workbenchRailX(
    "resource",
    Math.min(sourceLeft, leftmost),
    targetLeft,
  );
  const exitY = Math.max(source.y, sourceRowBottom) + 22;
  const entryY = target.y - 42;
  const points = [
    source,
    { x: source.x, y: exitY },
    { x: railX, y: exitY },
    { x: railX, y: entryY },
    { x: target.x, y: entryY },
    target,
  ];
  return {
    points,
    path: roundedOrthogonalPath(points),
    labelX: target.x,
    labelY: entryY,
  };
}

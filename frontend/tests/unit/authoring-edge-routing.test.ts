import { describe, expect, it } from "vitest";
import {
  roundedOrthogonalPath,
  assignWorkbenchWireLanes,
  workbenchResultLaneOffset,
  routeWorkbenchMediaInput,
  routeWorkbenchResourceInput,
  workbenchRailX,
  type RoutePoint,
} from "../../src/data/authoringEdgeRouting";
import {
  layoutWorkbenchRows,
  projectAuthoringWorkbench,
} from "../../src/data/authoringWorkbenchProjection";
import type { AuthoringDraft } from "../../src/data/authoringApi";

const document = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "多类外观检查",
  description: "",
  source_type: "manual",
  media_requirement: "image",
  branches: Array.from({ length: 5 }, (_, index) => ({
    key: `part_${index}`,
    name: `部件${index + 1}`,
    media_type: "image" as const,
    logic: "AND" as const,
    required_count: null,
    conditions: [
      {
        key: `detect_${index}`,
        name: `外观${index + 1}`,
        operator: "ATOM" as const,
        capability_id: "target.detect",
        parameters: { targets: [`part ${index + 1}`] },
        negated: false,
        children: [],
        required_count: null,
      },
    ],
    time: { mode: "immediate" as const },
  })),
  resources: [],
  scene_profiles: [],
  patterns: [],
  final_decision: null,
  results: [],
  trigger_policy: {},
  pending_decisions: [],
});

describe("traceable result wire channels", () => {
  it("uses distinct lanes for intersecting vertical runs and reuses them across disjoint rows", () => {
    const intervals = [
      { id: "b", rail: 0, start: 20, end: 90 },
      { id: "a", rail: 0, start: 0, end: 100 },
      { id: "c", rail: 0, start: 120, end: 220 },
      { id: "d", rail: 320, start: 0, end: 100 },
    ];
    const result = assignWorkbenchWireLanes(intervals);
    expect(result.a.lane).not.toBe(result.b.lane);
    expect(result.c.lane).toBe(result.a.lane);
    expect(result.d.lane).toBe(0);
    expect(result.a.lanes).toBe(2);
    expect(assignWorkbenchWireLanes([...intervals].reverse())).toEqual(result);
  });
  it("keeps every simultaneously needed lane distinct inside the existing 28px card gutter", () => {
    const intervals = Array.from({ length: 40 }, (_, index) => ({
      id: `edge_${index}`,
      rail: 320,
      start: 200,
      end: 600,
    }));
    const channels = Object.values(assignWorkbenchWireLanes(intervals));
    const xs = channels.map(
      ({ lane, lanes }) =>
        workbenchRailX("result", 320, 320) +
        workbenchResultLaneOffset(lane, lanes),
    );
    expect(new Set(xs).size).toBe(40);
    expect(Math.min(...xs)).toBeGreaterThan(292);
    expect(Math.max(...xs)).toBeLessThan(320);
    expect(channels.every((entry) => entry.lanes === 40)).toBe(true);
  });
  it("retains a gap between touching route intervals instead of assigning the same channel", () => {
    const channels = assignWorkbenchWireLanes([
      { id: "a", rail: 0, start: 0, end: 100 },
      { id: "b", rail: 0, start: 105, end: 130 },
    ]);
    expect(channels.a.lane).not.toBe(channels.b.lane);
  });
});

function crossesInterior(
  start: RoutePoint,
  end: RoutePoint,
  box: { x: number; y: number; width: number; height: number },
) {
  if (start.x === end.x)
    return (
      start.x > box.x &&
      start.x < box.x + box.width &&
      Math.max(start.y, end.y) > box.y &&
      Math.min(start.y, end.y) < box.y + box.height
    );
  if (start.y === end.y)
    return (
      start.y > box.y &&
      start.y < box.y + box.height &&
      Math.max(start.x, end.x) > box.x &&
      Math.min(start.x, end.x) < box.x + box.width
    );
  throw new Error("Expected an orthogonal segment");
}

describe("common picture routing is distinct from branch order", () => {
  it("routes scene references past unused cards and below the tallest source-row card", () => {
    const row = [
      { x: 0, y: 200, width: 292, height: 330 },
      { x: 320, y: 200, width: 292, height: 140 },
      { x: 0, y: 598, width: 292, height: 160 },
      { x: 0, y: 826, width: 292, height: 350 },
    ];
    for (const source of row.slice(0, 2)) {
      const target = row[3];
      const route = routeWorkbenchResourceInput({
        source: { x: source.x + source.width / 2, y: source.y + source.height },
        target: { x: target.x + target.width / 2, y: target.y },
        sourceLeft: source.x,
        targetLeft: target.x,
        sourceRowBottom: 530,
        leftmost: 0,
      });
      for (const other of row.filter(
        (card) => card !== source && card !== target,
      )) {
        expect(
          route.points
            .slice(1)
            .some((point, index) =>
              crossesInterior(route.points[index], point, other),
            ),
        ).toBe(false);
      }
      expect(route.labelY).toBe(target.y - 42);
      expect(route.path).not.toContain("NaN");
      expect(workbenchRailX("media", 0, 0)).toBeLessThan(route.points[2].x);
      expect(route.points[2].x).toBeLessThan(workbenchRailX("result", 0, 0));
    }
  });
  it("separates the common picture rail from long result wires", () => {
    for (const [sourceLeft, targetLeft] of [
      [0, 0],
      [0, 320],
      [320, 0],
      [-100, 320],
    ]) {
      expect(
        workbenchRailX("result", sourceLeft, targetLeft) -
          workbenchRailX("media", sourceLeft, targetLeft),
      ).toBe(24);
    }
  });
  it("fans out five independent detection branches without inventing sequence or mutating their draft", () => {
    const draft = document();
    const original = structuredClone(draft);
    const view = projectAuthoringWorkbench(draft, { includeMediaInput: true });
    expect(view.links).toHaveLength(5);
    expect(view.links.every((link) => link.source === "media:input")).toBe(
      true,
    );
    expect(view.links.some((link) => link.kind === "sequence")).toBe(false);
    expect(new Set(view.links.map((link) => link.target)).size).toBe(5);
    expect(draft).toEqual(original);
  });

  it("keeps input lines outside earlier cards, including measured tall rows", () => {
    const view = projectAuthoringWorkbench(document(), {
      includeMediaInput: true,
    });
    const heights = Object.fromEntries(
      view.cards.map((card, index) => [
        card.id,
        card.kind === "media" ? 190 : index % 2 ? 630 : 360,
      ]),
    );
    const positions = layoutWorkbenchRows(view.cards, heights);
    const media = view.cards.find((card) => card.kind === "media")!;
    const origin = positions[media.id];
    for (const target of view.cards.filter((card) => card.kind === "branch")) {
      const position = positions[target.id];
      const route = routeWorkbenchMediaInput({
        source: {
          x: origin.x + media.width / 2,
          y: origin.y + heights[media.id],
        },
        target: { x: position.x + target.width / 2, y: position.y },
        sourceLeft: origin.x,
        targetLeft: position.x,
      });
      for (const other of view.cards.filter(
        (card) => card.id !== target.id && card.kind !== "media",
      )) {
        const box = {
          ...positions[other.id],
          width: other.width,
          height: heights[other.id],
        };
        expect(
          route.points
            .slice(1)
            .some((point, index) =>
              crossesInterior(route.points[index], point, box),
            ),
        ).toBe(false);
      }
      expect(route.labelY).toBe(position.y - 22);
      expect(route.path).not.toContain("NaN");
    }
  });

  it("retains real sequence edges separately when configured", () => {
    const draft = document();
    draft.patterns = [
      {
        key: "process",
        name: "先检查后处理",
        mode: "sequence",
        branch_keys: ["part_0", "part_1"],
        correlation_scope: "global",
      },
    ];
    const view = projectAuthoringWorkbench(draft, { includeMediaInput: true });
    expect(view.links.filter((link) => link.kind === "sequence")).toEqual([
      expect.objectContaining({
        source: "branch:part_0",
        target: "branch:part_1",
      }),
    ]);
    expect(
      view.links.filter((link) => link.source === "media:input"),
    ).toHaveLength(5);
  });

  it("retains the rounded orthogonal source-wire shape", () => {
    expect(
      roundedOrthogonalPath([
        { x: 10, y: 20 },
        { x: 30, y: 20 },
        { x: 30, y: 40 },
      ]),
    ).toBe("M 10 20 L 25 20 Q 30 20 30 25 L 30 40");
  });
});

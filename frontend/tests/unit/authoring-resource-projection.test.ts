import { expect, it } from "vitest";
import type { AuthoringDraft } from "../../src/data/authoringApi";
import { projectAuthoringWorkbench } from "../../src/data/authoringWorkbenchProjection";

function document(): AuthoringDraft {
  return {
    schema_version: "authoring.1",
    display_name: "逐区域检查",
    description: "",
    source_type: "manual",
    media_requirement: "video",
    patterns: [],
    final_decision: null,
    results: [],
    pending_decisions: [],
    trigger_policy: {},
    resources: [
      {
        key: "areas",
        name: "检查区域",
        resource_type: "region",
        semantic_role: "inspection",
        media_types: ["video"],
        minimum_items: 1,
      },
      {
        key: "moved",
        name: "旧独立区域",
        resource_type: "region",
        semantic_role: "user_defined",
        media_types: ["video"],
        minimum_items: 1,
      },
      {
        key: "unused-arrow",
        name: "备用方向",
        resource_type: "direction",
        semantic_role: "user_defined",
        media_types: ["video"],
        minimum_items: 1,
      },
    ],
    branches: [
      {
        key: "count",
        name: "区域数量判断",
        media_type: "video",
        logic: "AND",
        required_count: null,
        time: { mode: "immediate" },
        conditions: [
          {
            key: "per-area",
            name: "各区分别统计",
            operator: "ATOM",
            capability_id: "measure.count",
            negated: false,
            children: [],
            required_count: null,
            parameters: {
              source: "condition:detector",
              scope: "resource:areas",
              group_by: "region",
            },
          },
        ],
      },
    ],
    scene_profiles: [
      {
        scene_profile_id: "scene",
        display_name: "当前场景",
        collections: [
          {
            requirement_id: "areas",
            completed: true,
            items: [
              {
                resource_id: "one",
                resource_type: "region",
                display_name: "区域一",
                semantic_role: "inspection",
                geometry: {
                  points: [
                    [0, 0],
                    [0.4, 0],
                    [0.4, 0.4],
                  ],
                },
              },
              {
                resource_id: "two",
                resource_type: "region",
                display_name: "区域二",
                semantic_role: "inspection",
                geometry: {
                  points: [
                    [0.5, 0.5],
                    [1, 0.5],
                    [1, 1],
                  ],
                },
              },
            ],
          },
          { requirement_id: "moved", completed: false, items: [] },
          {
            requirement_id: "unused-arrow",
            completed: true,
            items: [
              {
                resource_id: "arrow",
                resource_type: "direction",
                display_name: "未用方向",
                semantic_role: "user_defined",
                geometry: {
                  points: [
                    [0.1, 0.1],
                    [0.2, 0.2],
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

it("shows both shape names under their real shared input and keeps unused arrows disconnected", () => {
  const doc = document(),
    before = structuredClone(doc);
  const view = projectAuthoringWorkbench(doc);
  const group = view.cards.find((card) => card.id === "resource:areas")!;
  expect(group.facts).toContain("包含区域：区域一、区域二");
  expect(group.facts).toContain("用于判断：各区分别统计");
  expect(view.links).toContainEqual(
    expect.objectContaining({
      source: "resource:areas",
      target: "branch:count",
      label: "区域输入（2块）",
    }),
  );
  expect(
    view.cards.find((card) => card.id === "resource:unused-arrow")!.facts,
  ).toContain("未用于判断");
  expect(
    view.links.some((link) => link.source === "resource:unused-arrow"),
  ).toBe(false);
  expect(view.cards.some((card) => card.id === "resource:moved")).toBe(false);
  expect(view.unusedEmptyResourceCount).toBe(1);
  expect(view.sources.some((source) => source.ref === "resource:moved")).toBe(
    true,
  );
  expect(doc).toEqual(before);
});

it("restores hidden empty inventory explicitly without inventing edges or modifying the draft", () => {
  const doc = document(),
    before = structuredClone(doc);
  const shown = projectAuthoringWorkbench(doc, {
    includeUnusedEmptyResources: true,
  });
  expect(
    shown.cards.find((card) => card.id === "resource:moved")!.facts,
  ).toContain("未用于判断");
  expect(shown.unusedEmptyResourceCount).toBe(1);
  expect(shown.links.some((link) => link.source === "resource:moved")).toBe(
    false,
  );
  expect(
    projectAuthoringWorkbench(doc).cards.some(
      (card) => card.id === "resource:moved",
    ),
  ).toBe(false);
  expect(doc).toEqual(before);
});

it("keeps empty referenced and paired groups plus unfinished and other-scene shapes visible", () => {
  const doc = document();
  doc.resources[2].paired_region_key = "moved";
  doc.scene_profiles[0].collections[0].items = [];
  doc.resources.push({
    key: "unfinished",
    name: "正在绘制",
    resource_type: "region",
    semantic_role: "user_defined",
    media_types: ["video"],
    minimum_items: 1,
  });
  doc.scene_profiles[0].collections.push({
    requirement_id: "unfinished",
    completed: false,
    items: [
      {
        resource_id: "draft",
        resource_type: "region",
        display_name: "新区域",
        semantic_role: "user_defined",
        geometry: { points: [] },
      },
    ],
  });
  doc.resources.push({
    key: "elsewhere",
    name: "其它场景区域",
    resource_type: "region",
    semantic_role: "user_defined",
    media_types: ["video"],
    minimum_items: 1,
  });
  doc.scene_profiles.push({
    scene_profile_id: "other",
    display_name: "其它场景",
    collections: [
      {
        requirement_id: "elsewhere",
        completed: false,
        items: [
          {
            resource_id: "saved",
            resource_type: "region",
            display_name: "另一处",
            semantic_role: "user_defined",
            geometry: { points: [] },
          },
        ],
      },
    ],
  });
  doc.active_scene_profile_id = "scene";
  const view = projectAuthoringWorkbench(doc);
  expect(
    view.cards
      .filter((card) => card.kind === "resource")
      .map((card) => card.key),
  ).toEqual(doc.resources.map((resource) => resource.key));
  expect(view.unusedEmptyResourceCount).toBe(0);
  expect(view.links).toContainEqual(
    expect.objectContaining({
      source: "resource:moved",
      target: "resource:unused-arrow",
      label: "配对区域",
    }),
  );
  expect(view.cards.find((card) => card.key === "moved")!.facts).toContain(
    "未用于判断",
  );
});

it("shows only current-scene member names, bounds the summary, and follows used paired directions", () => {
  const doc = document();
  doc.resources[2].paired_region_key = "areas";
  doc.branches[0].conditions[0].parameters.reference = "resource:unused-arrow";
  const group = doc.scene_profiles[0].collections[0];
  for (let i = 3; i <= 5; i++)
    group.items.push({
      ...structuredClone(group.items[0]),
      resource_id: `item-${i}`,
      display_name: `区域${i}`,
    });
  const view = projectAuthoringWorkbench(doc);
  expect(
    view.cards.find((card) => card.id === "resource:areas")!.facts,
  ).toContain("包含区域：区域一、区域二、区域3，等5项");
  expect(view.links).toContainEqual(
    expect.objectContaining({
      source: "resource:unused-arrow",
      target: "branch:count",
      label: "参考方向（1条）",
    }),
  );
  expect(
    view.cards.find((card) => card.id === "resource:unused-arrow")!.facts,
  ).toContain("用于判断：各区分别统计");
});

import { expect, it } from "vitest";
import {
  addDirectionForRegion,
  moveRegionToGroup,
  resourceRuleNames,
  useExistingDirection,
} from "../../src/data/authoringRegionGroups";
import type { AuthoringDraft } from "../../src/data/authoringApi";

const fixture = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "区域任务",
  description: "",
  source_type: "manual",
  media_requirement: "video",
  pending_decisions: [],
  trigger_policy: {},
  patterns: [],
  results: [],
  final_decision: null,
  branches: [
    {
      key: "b",
      name: "按区域判断",
      media_type: "video",
      logic: "AND",
      required_count: null,
      time: { mode: "immediate" },
      conditions: [
        {
          key: "c",
          name: "区域数量",
          operator: "ATOM",
          capability_id: "measure.count",
          parameters: {
            scope: "resource:areas",
            group_by: "region",
            threshold: 4,
          },
          children: [],
          negated: false,
          required_count: null,
        },
      ],
    },
  ],
  resources: [
    {
      key: "areas",
      name: "已有区域",
      resource_type: "region",
      semantic_role: "user_defined",
      media_types: ["video"],
      minimum_items: 1,
    },
    {
      key: "unused",
      name: "新区域",
      resource_type: "region",
      semantic_role: "user_defined",
      media_types: ["video"],
      minimum_items: 1,
    },
    {
      key: "directions",
      name: "通行方向",
      resource_type: "direction",
      paired_region_key: "areas",
      semantic_role: "user_defined",
      media_types: ["video"],
      minimum_items: 1,
    },
    {
      key: "unused_direction",
      name: "单独画的方向",
      resource_type: "direction",
      semantic_role: "user_defined",
      media_types: ["video"],
      minimum_items: 1,
    },
  ],
  scene_profiles: [
    {
      scene_profile_id: "s",
      display_name: "原视频",
      collections: [
        {
          requirement_id: "areas",
          completed: true,
          items: [
            {
              resource_id: "first",
              resource_type: "region",
              display_name: "区域1",
              semantic_role: "user_defined",
              geometry: {
                points: [
                  [0.1, 0.1],
                  [0.4, 0.1],
                  [0.4, 0.8],
                ],
                source_width: 1000,
                source_height: 700,
              },
            },
          ],
        },
        {
          requirement_id: "unused",
          completed: true,
          items: [
            {
              resource_id: "second",
              resource_type: "region",
              display_name: "区域2",
              semantic_role: "user_defined",
              geometry: {
                points: [
                  [0.6, 0.1],
                  [0.9, 0.1],
                  [0.9, 0.8],
                ],
                source_width: 1000,
                source_height: 700,
              },
            },
          ],
        },
        {
          requirement_id: "directions",
          completed: true,
          items: [
            {
              resource_id: "arrow1",
              resource_type: "direction",
              display_name: "方向1",
              semantic_role: "user_defined",
              paired_resource_id: "first",
              geometry: {
                points: [
                  [0.2, 0.2],
                  [0.2, 0.6],
                ],
              },
            },
          ],
        },
        {
          requirement_id: "unused_direction",
          completed: true,
          items: [
            {
              resource_id: "arrow2",
              resource_type: "direction",
              display_name: "方向2",
              semantic_role: "user_defined",
              geometry: {
                points: [
                  [0.7, 0.2],
                  [0.7, 0.6],
                ],
              },
            },
          ],
        },
      ],
    },
  ],
});
const move = {
  sceneId: "s",
  sourceKey: "unused",
  targetKey: "areas",
  itemId: "second",
};

it("explicitly moves only the selected unused region into existing rules with stable geometry, identity and business config", () => {
  const doc = fixture(),
    before = structuredClone(doc);
  expect(resourceRuleNames(doc, "unused")).toEqual([]);
  expect(resourceRuleNames(doc, "areas")).toEqual(["区域数量"]);
  const next = moveRegionToGroup(doc, move);
  expect(doc).toEqual(before);
  expect(next.branches).toEqual(before.branches);
  expect(next.resources).toEqual(before.resources);
  expect(next.scene_profiles[0].collections[0].items).toEqual([
    before.scene_profiles[0].collections[0].items[0],
    before.scene_profiles[0].collections[1].items[0],
  ]);
  expect(next.scene_profiles[0].collections[0].completed).toBe(true);
  expect(next.scene_profiles[0].collections[1]).toEqual({
    requirement_id: "unused",
    completed: false,
    items: [],
  });
  expect(next.scene_profiles[0].collections[2]).toEqual(
    before.scene_profiles[0].collections[2],
  );
});

it("blocks moving a region that is used by a rule or direction group instead of silently breaking dependencies", () => {
  const doc = fixture();
  doc.branches[0].conditions[0].parameters.scope = "resource:unused";
  expect(() => moveRegionToGroup(doc, move)).toThrow("区域数量");
  doc.branches[0].conditions[0].parameters.scope = "resource:areas";
  doc.resources[2].paired_region_key = "unused";
  expect(() => moveRegionToGroup(doc, move)).toThrow("配对方向");
});

it("creates a new arrow for the selected region in the existing paired direction group without borrowing another area's arrow", () => {
  const doc = moveRegionToGroup(fixture(), move),
    before = structuredClone(doc);
  const result = addDirectionForRegion(doc, "s", "areas", "second");
  expect(result.existing).toBe(false);
  expect(result.resourceKey).toBe("directions");
  expect(result.document.resources).toEqual(before.resources);
  const arrows = result.document.scene_profiles[0].collections[2];
  expect(arrows.items[0]).toEqual(
    before.scene_profiles[0].collections[2].items[0],
  );
  expect(arrows.items[1].paired_resource_id).toBe("second");
  expect(arrows.items[1].geometry.points).toEqual([]);
  expect(arrows.completed).toBe(false);
  expect(result.document.branches).toEqual(before.branches);
  expect(doc).toEqual(before);
  const old = addDirectionForRegion(doc, "s", "areas", "first");
  expect(old.existing).toBe(true);
  expect(old.itemId).toBe("arrow1");
  expect(old.document).toEqual(before);
});

it("requires an explicit choice among multiple paired direction groups", () => {
  const doc = fixture();
  doc.resources.push({ ...doc.resources[2], key: "directions2" });
  expect(() => addDirectionForRegion(doc, "s", "areas", "first")).toThrow(
    "明确选择",
  );
  expect(
    addDirectionForRegion(doc, "s", "areas", "first", "directions2")
      .resourceKey,
  ).toBe("directions2");
});

it("adopts a selected unused arrow into the actual referenced direction group with its exact region owner", () => {
  const doc = moveRegionToGroup(fixture(), move),
    before = structuredClone(doc);
  const next = useExistingDirection(doc, {
    sceneId: "s",
    sourceKey: "unused_direction",
    itemId: "arrow2",
    targetKey: "directions",
    regionId: "second",
  });
  expect(next.scene_profiles[0].collections[2].items[1]).toEqual({
    ...before.scene_profiles[0].collections[3].items[0],
    paired_resource_id: "second",
  });
  expect(next.scene_profiles[0].collections[3].items).toEqual([]);
  expect(next.scene_profiles[0].collections[2].completed).toBe(false);
  expect(next.branches).toEqual(before.branches);
  expect(doc).toEqual(before);
  expect(() =>
    useExistingDirection(doc, {
      sceneId: "s",
      sourceKey: "unused_direction",
      itemId: "arrow2",
      targetKey: "directions",
      regionId: "first",
    }),
  ).toThrow("已有对应方向");
});

it("does not allow moving a used arrow or replacing its existing owner", () => {
  const doc = moveRegionToGroup(fixture(), move);
  doc.branches[0].conditions[0].parameters.reference_direction =
    "resource:unused_direction";
  const choice = {
    sceneId: "s",
    sourceKey: "unused_direction",
    itemId: "arrow2",
    targetKey: "directions",
    regionId: "second",
  };
  expect(() => useExistingDirection(doc, choice)).toThrow("仍用于");
  delete doc.branches[0].conditions[0].parameters.reference_direction;
  doc.scene_profiles[0].collections[3].items[0].paired_resource_id = "first";
  expect(() => useExistingDirection(doc, choice)).toThrow("已有对应区域");
});

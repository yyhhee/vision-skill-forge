import { describe, expect, it } from "vitest";
import type {
  AuthoringBranch,
  AuthoringCondition,
  AuthoringDraft,
} from "../../src/data/authoringApi";
import {
  layoutWorkbenchRows,
  projectAuthoringWorkbench,
} from "../../src/data/authoringWorkbenchProjection";

const condition = (
  key: string,
  parameters: Record<string, unknown> = {},
): AuthoringCondition => ({
  key,
  name: `条件${key}`,
  operator: "ATOM",
  capability_id: "target.detect",
  parameters,
  negated: false,
  children: [],
  required_count: null,
});
const branch = (
  key: string,
  conditions: AuthoringCondition[] = [],
): AuthoringBranch => ({
  key,
  name: `分支${key}`,
  media_type: "image",
  logic: "AND",
  required_count: null,
  conditions,
  time: { mode: "immediate" },
});
const empty = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "任意任务",
  description: "",
  source_type: "manual",
  media_requirement: "image",
  branches: [],
  resources: [],
  scene_profiles: [],
  patterns: [],
  final_decision: null,
  results: [],
  trigger_policy: {},
  pending_decisions: [],
});

describe("workbench is a faithful business AST view, never a repaired execution graph", () => {
  it("keeps preparation sources visible without counting them as branch predicates", () => {
    const doc = empty();
    const prepare = {
      ...condition("detect", { targets: ["metal plate"] }),
      role: "support" as const,
    };
    const check = condition("scratch", { source: "condition:detect" });
    check.capability_id = "test.visible_attribute";
    doc.branches = [branch("inspection", [prepare, check, condition("other")])];
    doc.branches[0].logic = "N_OF_M";
    doc.branches[0].required_count = 1;
    const before = structuredClone(doc);
    const view = projectAuthoringWorkbench(doc);
    expect(view.cards[0].subtitle).toBe("图片 · 2个判断条件 · 1个准备步骤");
    expect(view.cards[0].logic).toBe("2项中至少1项满足");
    expect(view.cards[0].conditions[0].role).toBe("support");
    expect(view.cards[0].conditions[1].role).toBe("predicate");
    expect(view.cards[0].conditions[1].references).toContainEqual(
      expect.objectContaining({ ref: "condition:detect", missing: false }),
    );
    expect(view.sources).toContainEqual(
      expect.objectContaining({ ref: "condition:detect" }),
    );
    expect(doc).toEqual(before);
  });
  it("counts nested predicate children only and does not invent a judgment for support-only branches", () => {
    const doc = empty();
    const prepare = { ...condition("prep"), role: "support" as const };
    const group = {
      ...condition("group"),
      operator: "N_OF_M" as const,
      capability_id: null,
      required_count: 1,
      children: [prepare, condition("judgment")],
    };
    doc.branches = [
      branch("grouped", [group]),
      branch("preparation", [{ ...prepare, key: "other-prep" }]),
    ];
    const view = projectAuthoringWorkbench(doc);
    expect(view.cards[0].conditions[0].logic).toBe("1项中至少1项满足");
    expect(view.cards[0].conditions[0].children).toHaveLength(2);
    expect(view.cards[1].logic).toBe("尚无参与判断的条件");
    expect(view.cards[1].operator).toBe("AND");
    expect(doc.branches[1].conditions[0].role).toBe("support");
  });
  it("shows the real media input and only connects it to detection branches without changing the draft", () => {
    const doc = empty();
    const other = condition("count");
    other.capability_id = "count.compare";
    doc.branches = [
      branch("detect", [condition("object")]),
      branch("other", [other]),
    ];
    const before = JSON.stringify(doc);
    const view = projectAuthoringWorkbench(doc, { includeMediaInput: true });
    expect(view.cards.find((card) => card.id === "media:input")?.name).toBe(
      "输入画面",
    );
    expect(
      view.links.filter((link) => link.source === "media:input"),
    ).toHaveLength(1);
    expect(JSON.stringify(doc)).toBe(before);
  });
  it("keeps an empty skill empty without a detector, final decision or result placeholder", () => {
    expect(projectAuthoringWorkbench(empty())).toEqual({
      cards: [],
      links: [],
      sources: [],
      issues: [],
      unusedEmptyResourceCount: 0,
    });
  });
  it("shows the original scene video separately from its annotation first frame", () => {
    const doc = empty();
    doc.media_requirement = "video";
    doc.branches = [
      { ...branch("inspect", [condition("object")]), media_type: "video" },
    ];
    doc.scene_profiles = [
      {
        scene_profile_id: "video_scene",
        display_name: "现场录像.mp4",
        source_image: {
          media_id: "poster",
          sha256: "poster-hash",
          pixel_image_sha256: "pixels",
          width: 1920,
          height: 1080,
          name: "标注首帧.png",
        },
        source_video: {
          video_id: "video",
          sha256: "video-hash",
          width: 1920,
          height: 1080,
          fps: 25,
          frame_count: 252,
          duration: 10.08,
          bytes: 1000,
          preview_frame_index: 0,
        },
        collections: [],
      },
    ];
    const before = structuredClone(doc);
    const input = projectAuthoringWorkbench(doc, {
      includeMediaInput: true,
    }).cards.find((card) => card.kind === "media")!;
    expect(input.subtitle).toBe("视频 · 已关联场景视频");
    expect(input.facts).toEqual([
      "已关联视频场景：现场录像.mp4",
      "1920 × 1080 · 10.08秒 · 25帧/秒",
      "标注首帧：标注首帧.png",
      "可在视频验证中选用此视频",
    ]);
    expect(input.facts.join(" ")).not.toContain("尚未接入");
    expect(input.facts.join(" ")).not.toContain("已关联图片");
    expect(doc).toEqual(before);
  });
  it("describes an unselected video as a runtime file choice instead of unsupported execution", () => {
    const doc = empty();
    doc.media_requirement = "video";
    const input = projectAuthoringWorkbench(doc, { includeMediaInput: true })
      .cards[0];
    expect(input.subtitle).toBe("视频 · 运行时选择");
    expect(input.facts).toEqual(["运行时在视频验证中选择文件"]);
  });
  it("does not choose a video or first frame from ambiguous saved scenes", () => {
    const doc = empty();
    doc.media_requirement = "video";
    doc.scene_profiles = ["first", "second"].map((key) => ({
      scene_profile_id: key,
      display_name: `${key}.mp4`,
      source_video: {
        video_id: key,
        sha256: key,
        width: 640,
        height: 480,
        fps: 20,
        frame_count: 100,
        duration: 5,
        bytes: 500,
        preview_frame_index: 0,
      },
      collections: [],
    }));
    expect(
      projectAuthoringWorkbench(doc, { includeMediaInput: true }).cards[0]
        .subtitle,
    ).toBe("视频 · 运行时选择");
    doc.active_scene_profile_id = "second";
    const selected = projectAuthoringWorkbench(doc, { includeMediaInput: true })
      .cards[0];
    expect(selected.subtitle).toBe("视频 · 已关联场景视频");
    expect(selected.facts).toContain("已关联视频场景：second.mp4");
  });

  it("preserves three arbitrary branches, recursive OR / NOT / N_OF_M and explicit negation", () => {
    const doc = empty();
    const leaf = condition("scratch", { phrases: "scratched metal panel" });
    leaf.negated = true;
    const not: AuthoringCondition = {
      ...condition("not"),
      operator: "NOT",
      capability_id: null,
      children: [leaf],
    };
    const group: AuthoringCondition = {
      ...condition("nested"),
      operator: "OR",
      capability_id: null,
      children: [not, condition("rust")],
    };
    doc.branches = [
      branch("surface", [group]),
      branch("liquid", [condition("spill")]),
      branch("shape", [condition("a"), condition("b"), condition("c")]),
    ];
    doc.branches[2].logic = "N_OF_M";
    doc.branches[2].required_count = 2;
    const before = JSON.stringify(doc);
    const view = projectAuthoringWorkbench(doc);
    const [surface, liquid, shape] = view.cards;
    expect(surface.conditions[0].operator).toBe("OR");
    expect(surface.conditions[0].children[0].operator).toBe("NOT");
    const projectedLeaf = surface.conditions[0].children[0].children[0];
    expect(projectedLeaf.negated).toBe(true);
    expect(projectedLeaf.parameters).toContain(
      "模型短语：scratched metal panel",
    );
    expect(shape.logic).toBe("3项中至少2项满足");
    expect(shape.position.y).toBeGreaterThan(surface.position.y);
    expect(liquid.position.y).toBe(surface.position.y);
    expect(view.cards).toHaveLength(3);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("shows only declared sources and exact cross-branch, resource and timing dependencies", () => {
    const doc = empty();
    doc.resources = [
      {
        key: "inspection",
        name: "检查区域",
        resource_type: "region",
        semantic_role: "inspection",
        media_types: ["image"],
        minimum_items: 1,
      },
    ];
    doc.active_scene_profile_id = "site";
    doc.scene_profiles = [
      {
        scene_profile_id: "site",
        display_name: "现场",
        collections: [
          {
            requirement_id: "inspection",
            completed: true,
            items: [
              {
                resource_id: "poly",
                resource_type: "region",
                display_name: "现场区域",
                semantic_role: "inspection",
                geometry: {
                  points: [
                    [0, 0],
                    [1, 0],
                    [1, 1],
                  ],
                },
              },
            ],
          },
        ],
      },
    ];
    const detector = condition("parts", { targets: ["panel", "tube"] });
    const filter = condition("local", {
      source_ref: "condition:parts",
      region_ref: "resource:inspection",
    });
    const measurement = condition("measure", {
      options: { evidence_source_ref: "condition:local" },
    });
    measurement.time = {
      mode: "continuous",
      duration_seconds: 5,
      identity_scope: "object",
      identity_source_ref: "condition:parts",
    };
    doc.branches = [
      branch("source", [detector]),
      branch("filter", [filter]),
      branch("check", [measurement]),
    ];
    const view = projectAuthoringWorkbench(doc);
    expect(view.sources.map((s) => s.ref)).toEqual([
      "resource:inspection",
      "branch:source",
      "condition:parts",
      "branch:filter",
      "condition:local",
      "branch:check",
      "condition:measure",
    ]);
    expect(view.cards.filter((c) => c.kind === "resource")[0].facts).toContain(
      "标注已保存 · 1项",
    );
    expect(view.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "branch:source",
          target: "branch:filter",
          kind: "source",
        }),
        expect.objectContaining({
          source: "resource:inspection",
          target: "branch:filter",
          kind: "source",
        }),
        expect.objectContaining({
          source: "branch:filter",
          target: "branch:check",
          kind: "source",
        }),
        expect.objectContaining({
          source: "branch:source",
          target: "branch:check",
          kind: "source",
        }),
      ]),
    );
    expect(view.cards.some((c) => c.id === "ROOT" || c.id === "detector")).toBe(
      false,
    );
    expect(view.issues).toEqual([]);
  });

  it("does not infer a shared detector merely because independent phrases match", () => {
    const doc = empty();
    doc.branches = [
      branch("one", [condition("d1", { phrases: "crack" })]),
      branch("two", [condition("d2", { phrases: "crack" })]),
    ];
    const view = projectAuthoringWorkbench(doc);
    expect(view.cards).toHaveLength(2);
    expect(view.links).toHaveLength(0);
    expect(view.sources.filter((s) => s.kind === "condition")).toHaveLength(2);
  });

  it("reflows measured long cards into readable rows without shrinking or rewriting their layout source", () => {
    const doc = empty();
    doc.branches = [branch("a"), branch("b"), branch("c")];
    const cards = projectAuthoringWorkbench(doc).cards;
    const original = structuredClone(cards);
    const layout = layoutWorkbenchRows(cards, {
      "branch:a": 900,
      "branch:b": 220,
      "branch:c": 250,
    });
    expect(layout["branch:c"].y).toBe(968);
    expect(layout["branch:a"].y).toBe(layout["branch:b"].y);
    expect(layout["branch:b"].x).toBe(320);
    expect(cards).toEqual(original);
  });

  it("starts one branch at the native viewport origin even with many later outputs", () => {
    const doc = empty();
    doc.branches = [
      branch("inspection", [
        condition("first"),
        condition("second"),
        condition("third"),
      ]),
    ];
    doc.results = ["first", "second", "third"].map((key) => ({
      key: `output_${key}`,
      name: key,
      source_ref: `condition:${key}`,
      result_kind: "entities",
    }));
    doc.results.push({
      key: "summary",
      name: "判定",
      source_ref: "branch:inspection",
      result_kind: "boolean",
    });
    const before = structuredClone(doc);
    const view = projectAuthoringWorkbench(doc);
    const head = view.cards.find((card) => card.id === "branch:inspection")!;
    expect(head.position).toEqual({ x: 0, y: 0 });
    const positions = layoutWorkbenchRows(view.cards, {
      [head.id]: 540,
      "output:output_first": 230,
      "output:output_second": 180,
      "output:output_third": 350,
      "output:summary": 150,
    });
    expect(positions[head.id]).toEqual({ x: 0, y: 0 });
    const outputs = view.cards.filter((card) => card.kind === "output");
    expect(outputs).toHaveLength(4);
    expect(positions[outputs[0].id].y).toBe(608);
    expect(positions[outputs[1].id]).toEqual({ x: 320, y: 608 });
    expect(positions[outputs[2].id].y).toBeGreaterThanOrEqual(906);
    expect(doc).toEqual(before);
  });

  it("retains missing references in-place without making nodes, fuzzy matches or downstream defaults", () => {
    const doc = empty();
    doc.branches = [
      branch("a", [
        condition("detect", {
          source_ref: "condition:deleted",
          region_ref: "resource:missing",
          frame_ref: "full_frame",
        }),
      ]),
    ];
    doc.final_decision = {
      name: "完整判定",
      combination: "AND",
      source_refs: ["branch:does_not_exist"],
    };
    doc.results = [
      {
        key: "out",
        name: "原结果",
        source_ref: "condition:detec",
        result_kind: "entities",
      },
    ];
    const view = projectAuthoringWorkbench(doc);
    expect(view.cards.map((c) => c.id)).toEqual([
      "branch:a",
      "final:primary",
      "output:out",
    ]);
    expect(view.cards[0].conditions[0].references.map((r) => r.ref)).toEqual([
      "condition:deleted",
      "resource:missing",
    ]);
    expect(view.cards[0].conditions[0].references.every((r) => r.missing)).toBe(
      true,
    );
    expect(view.cards[1].references[0]).toMatchObject({
      ref: "branch:does_not_exist",
      missing: true,
    });
    expect(view.issues.map((i) => i.reference)).toContain("condition:detec");
    expect(view.links).toEqual([]);
    expect(view.issues.some((i) => i.reference === "full_frame")).toBe(false);
  });

  it("keeps sequence order, nested parallel membership and final logic distinct from dependency edges", () => {
    const doc = empty();
    doc.media_requirement = "video";
    doc.branches = [branch("a"), branch("b"), branch("c")];
    doc.patterns = [
      {
        key: "parallel",
        name: "两路组合",
        mode: "all_active",
        branch_keys: ["ordered", "c"],
      },
      {
        key: "ordered",
        name: "先B后A",
        mode: "sequence",
        branch_keys: ["b", "a"],
        transition: {
          from_anchor: "previous.end",
          to_anchor: "next.start",
          minimum_seconds: 2,
          maximum_seconds: 8,
        },
      },
    ];
    doc.final_decision = {
      name: "任选一路",
      combination: "OR",
      source_refs: ["pattern:parallel", "branch:a"],
    };
    const view = projectAuthoringWorkbench(doc);
    const ordered = view.cards.find((c) => c.id === "pattern:ordered")!;
    const parallel = view.cards.find((c) => c.id === "pattern:parallel")!;
    expect(ordered.references.map((r) => r.ref)).toEqual([
      "branch:b",
      "branch:a",
    ]);
    expect(
      ordered.facts.some((f) =>
        f.includes("previous.end → next.start；2秒～8秒"),
      ),
    ).toBe(true);
    expect(view.links).toContainEqual(
      expect.objectContaining({
        source: "branch:b",
        target: "branch:a",
        kind: "sequence",
      }),
    );
    expect(view.links).toContainEqual(
      expect.objectContaining({
        source: "pattern:ordered",
        target: "pattern:parallel",
        kind: "membership",
      }),
    );
    expect(ordered.position.y).toBeLessThan(parallel.position.y);
    expect(view.cards.find((c) => c.kind === "final")).toMatchObject({
      operator: "OR",
      logic: "任一满足",
    });
    expect(view.links.filter((l) => l.kind === "decision")).toHaveLength(2);
  });

  it("does not bridge over a missing sequence step and preserves the original step positions", () => {
    const doc = empty();
    doc.branches = [branch("a"), branch("c")];
    doc.patterns = [
      {
        key: "s",
        name: "原顺序",
        mode: "sequence",
        branch_keys: ["a", "missing", "c"],
      },
    ];
    const view = projectAuthoringWorkbench(doc);
    const group = view.cards.find((c) => c.kind === "pattern")!;
    expect(group.references.map((r) => r.ref)).toEqual([
      "branch:a",
      "missing",
      "branch:c",
    ]);
    expect(group.references[1].missing).toBe(true);
    expect(view.links.filter((l) => l.kind === "sequence")).toEqual([]);
  });

  it("keeps all output sources and kinds, including outputs that bypass final decision", () => {
    const doc = empty();
    doc.branches = [branch("a", [condition("d")])];
    doc.final_decision = {
      name: "最终",
      combination: "N_OF_M",
      required_count: 1,
      source_refs: ["branch:a"],
    };
    doc.results = [
      {
        key: "entities",
        name: "缺陷目标",
        source_ref: "condition:d",
        result_kind: "entities",
        evidence_policy: "boxes",
        save_policy: "all",
      },
      {
        key: "decision",
        name: "判断值",
        source_ref: "final:primary",
        result_kind: "decision",
      },
      {
        key: "custom",
        name: "自定义结果",
        source_ref: "branch:a",
        result_kind: "plugin_custom",
      },
    ];
    const view = projectAuthoringWorkbench(doc);
    expect(
      view.cards
        .filter((c) => c.kind === "output")
        .map((c) => [c.name, c.subtitle]),
    ).toEqual([
      ["缺陷目标", "目标列表"],
      ["判断值", "判断结果"],
      ["自定义结果", "plugin_custom"],
    ]);
    expect(
      view.links.filter((l) => l.kind === "output").map((l) => l.source),
    ).toEqual(["branch:a", "final:primary", "branch:a"]);
    expect(view.cards.find((c) => c.id === "output:entities")!.facts).toEqual([
      "证据：boxes",
      "保存：all",
    ]);
    expect(view.cards.find((c) => c.kind === "final")!.logic).toBe(
      "1项中至少1项满足",
    );
  });

  it("never borrows annotation completion when multiple scenes need an explicit runtime choice", () => {
    const doc = empty();
    doc.resources = [
      {
        key: "zone",
        name: "区域",
        resource_type: "region",
        semantic_role: "inspection",
        media_types: ["image"],
        minimum_items: 1,
      },
    ];
    doc.scene_profiles = [
      {
        scene_profile_id: "other",
        display_name: "其它现场",
        collections: [{ requirement_id: "zone", completed: true, items: [] }],
      },
      { scene_profile_id: "second", display_name: "第二现场", collections: [] },
    ];
    expect(
      projectAuthoringWorkbench(doc, { includeUnusedEmptyResources: true })
        .cards[0].facts,
    ).toContain("当前运行场景未提供标注");
    doc.active_scene_profile_id = "other";
    expect(
      projectAuthoringWorkbench(doc, { includeUnusedEmptyResources: true })
        .cards[0].facts,
    ).toContain("标注已保存 · 0项");
  });

  it("uses the sole unambiguous scene like the compiler, but never repairs an invalid explicit scene ID", () => {
    const doc = empty();
    doc.resources = [
      {
        key: "zone",
        name: "检查区域",
        resource_type: "region",
        semantic_role: "user_defined",
        media_types: ["image"],
        minimum_items: 1,
      },
    ];
    doc.scene_profiles = [
      {
        scene_profile_id: "only",
        display_name: "唯一现场",
        collections: [
          {
            requirement_id: "zone",
            completed: true,
            items: [
              {
                resource_id: "saved",
                resource_type: "region",
                display_name: "已存区域",
                semantic_role: "user_defined",
                geometry: {
                  points: [
                    [0, 0],
                    [1, 0],
                    [1, 1],
                  ],
                },
              },
            ],
          },
        ],
      },
    ];
    const before = JSON.stringify(doc);
    expect(projectAuthoringWorkbench(doc).cards[0].facts).toContain(
      "标注已保存 · 1项",
    );
    expect(JSON.stringify(doc)).toBe(before);
    expect(doc.active_scene_profile_id).toBeUndefined();
    doc.active_scene_profile_id = "deleted";
    expect(projectAuthoringWorkbench(doc).cards[0].facts).toContain(
      "当前运行场景未提供标注",
    );
    expect(doc.active_scene_profile_id).toBe("deleted");
  });

  it("renders cyclic pattern declarations as issues without recursing or repairing them", () => {
    const doc = empty();
    doc.patterns = [
      { key: "a", name: "组合A", mode: "any", branch_keys: ["b"] },
      { key: "b", name: "组合B", mode: "all_active", branch_keys: ["a"] },
    ];
    const view = projectAuthoringWorkbench(doc);
    expect(view.cards).toHaveLength(2);
    expect(
      view.issues.filter((i) => i.message.includes("循环引用")),
    ).toHaveLength(2);
    expect(doc.patterns[0].branch_keys).toEqual(["b"]);
  });

  it("retains unknown plugin parameters and explicit zero values without manufacturing registered capabilities", () => {
    const doc = empty();
    const custom = condition("plugin", {
      custom_threshold: 0,
      enabled: false,
      custom_config: { channel: "thermal" },
    });
    custom.capability_id = "user.custom_inspection";
    custom.time = {
      mode: "ratio",
      observation_window_seconds: 10,
      required_ratio: 0,
      identity_scope: "global",
    };
    doc.branches = [branch("custom", [custom])];
    const rendered = projectAuthoringWorkbench(doc).cards[0].conditions[0];
    expect(rendered.capability).toBe("user.custom_inspection");
    expect(rendered.parameters).toContain("custom_threshold：0");
    expect(rendered.parameters).toContain("enabled：false");
    expect(rendered.parameters).toContain(
      'custom_config：{"channel":"thermal"}',
    );
    expect(rendered.facts[0]).toContain("0%");
  });
});

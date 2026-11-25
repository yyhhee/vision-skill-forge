import { describe, expect, it } from "vitest";
import type {
  AuthoringBranch,
  AuthoringCondition,
  AuthoringDraft,
} from "../../src/data/authoringApi";
import {
  previewAuthoringRemoval,
  removeAuthoringNode,
} from "../../src/data/authoringRemoval";

const condition = (
  key: string,
  parameters: Record<string, unknown> = {},
): AuthoringCondition => ({
  key,
  name: key,
  operator: "ATOM",
  capability_id: "target.detect",
  parameters,
  negated: false,
  children: [],
  required_count: null,
});
const branch = (
  key: string,
  conditions: AuthoringCondition[],
): AuthoringBranch => ({
  key,
  name: key,
  media_type: "image",
  logic: "AND",
  conditions,
  required_count: null,
  time: { mode: "immediate" },
});
const draft = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "检查",
  description: "保留说明",
  source_type: "manual",
  media_requirement: "image",
  branches: [
    branch("主体", [
      condition("检测"),
      condition("属性", { source: "condition:检测" }),
    ]),
  ],
  patterns: [],
  results: [],
  final_decision: null,
  resources: [],
  scene_profiles: [],
  trigger_policy: {},
  pending_decisions: [],
});

describe("canvas removal preserves unrelated draft data and never cascades silently", () => {
  it("deletes an entire branch containing internal source references, leaving the source draft unchanged", () => {
    const doc = draft();
    const before = structuredClone(doc);
    const target = { kind: "branch", key: "主体" } as const;
    expect(previewAuthoringRemoval(doc, target).blockers).toEqual([]);
    const next = removeAuthoringNode(doc, target);
    expect(next.branches).toEqual([]);
    expect(next.description).toBe(doc.description);
    expect(doc).toEqual(before);
  });

  it("previews named external references to descendants and refuses deletion atomically", () => {
    const doc = draft();
    doc.branches.push(
      branch("下游", [condition("复核", { source: "condition:属性" })]),
    );
    doc.branches[1].time.identity_source_ref = "condition:检测";
    doc.results.push({
      key: "out",
      name: "检测输出",
      source_ref: "condition:检测",
      result_kind: "entities",
    });
    const before = structuredClone(doc);
    const target = { kind: "branch", key: "主体" } as const;
    const preview = previewAuthoringRemoval(doc, target);
    expect(preview.blockers.join(" ")).toContain("复核");
    expect(preview.blockers.join(" ")).toContain("下游");
    expect(preview.blockers.join(" ")).toContain("检测输出");
    expect(() => removeAuthoringNode(doc, target)).toThrow("仍在使用");
    expect(doc).toEqual(before);
  });

  it("guards branch membership in a pattern and a final decision", () => {
    const doc = draft();
    doc.patterns.push({
      key: "p",
      name: "流程",
      mode: "any",
      branch_keys: ["主体"],
    });
    doc.final_decision = {
      name: "最终",
      combination: "AND",
      source_refs: ["branch:主体"],
    };
    const blockers = previewAuthoringRemoval(doc, {
      kind: "branch",
      key: "主体",
    }).blockers.join(" ");
    expect(blockers).toContain("流程");
    expect(blockers).toContain("最终");
  });

  it("removes a group with internal references but blocks references to any child from outside it", () => {
    const doc = draft();
    const group: AuthoringCondition = {
      ...condition("组"),
      operator: "AND",
      capability_id: null,
      children: doc.branches[0].conditions,
    };
    doc.branches[0].conditions = [group, condition("保留")];
    expect(
      removeAuthoringNode(doc, {
        kind: "condition",
        key: "组",
      }).branches[0].conditions.map((c) => c.key),
    ).toEqual(["保留"]);
    doc.results.push({
      key: "out",
      name: "子项输出",
      source_ref: "condition:属性",
      result_kind: "entities",
    });
    expect(() =>
      removeAuthoringNode(doc, { kind: "condition", key: "组" }),
    ).toThrow("子项输出");
  });

  it("keeps minimum group cardinality and N_OF_M requirements explicit", () => {
    const doc = draft();
    const group: AuthoringCondition = {
      ...condition("组"),
      operator: "NOT",
      capability_id: null,
      children: [condition("唯一子项")],
    };
    doc.branches[0].conditions = [group];
    expect(() =>
      removeAuthoringNode(doc, { kind: "condition", key: "唯一子项" }),
    ).toThrow("组内条件不足");
    expect(() =>
      removeAuthoringNode(doc, { kind: "condition", key: "组" }),
    ).toThrow("分支至少需要一个条件");
    doc.branches[0].conditions = [
      condition("甲"),
      condition("乙"),
      condition("丙"),
    ];
    doc.branches[0].logic = "N_OF_M";
    doc.branches[0].required_count = 3;
    expect(() =>
      removeAuthoringNode(doc, { kind: "condition", key: "丙" }),
    ).toThrow("至少满足项数");
  });

  it("deletes one exact output without deleting a sibling source or changing policies", () => {
    const doc = draft();
    doc.results = [
      {
        key: "one",
        name: "结果一",
        source_ref: "condition:检测",
        result_kind: "entities",
        save_policy: "on_change",
        evidence_policy: "required",
      },
      {
        key: "two",
        name: "结果二",
        source_ref: "condition:检测",
        result_kind: "count",
        save_policy: "never",
        evidence_policy: "none",
      },
    ];
    const before = structuredClone(doc);
    const next = removeAuthoringNode(doc, { kind: "output", key: "one" });
    expect(next.results).toEqual([before.results[1]]);
    expect(next.branches).toEqual(before.branches);
    expect(doc).toEqual(before);
  });

  it("checks all remaining references before removing the final decision", () => {
    const doc = draft();
    doc.final_decision = {
      name: "最终",
      source_refs: ["branch:主体"],
      combination: "AND",
    };
    doc.branches.push(
      branch("后续", [condition("使用判定", { source: "final:primary" })]),
    );
    expect(() =>
      removeAuthoringNode(doc, { kind: "final", key: "primary" }),
    ).toThrow("使用判定");
    doc.branches.pop();
    expect(
      removeAuthoringNode(doc, { kind: "final", key: "primary" })
        .final_decision,
    ).toBeNull();
  });

  it("does not delete members with their pattern and blocks indirect pattern users", () => {
    const doc = draft();
    doc.patterns = [
      { key: "p", name: "组一", mode: "any", branch_keys: ["主体"] },
      { key: "next", name: "组二", mode: "any", branch_keys: ["p"] },
    ];
    expect(() =>
      removeAuthoringNode(doc, { kind: "pattern", key: "p" }),
    ).toThrow("组二");
    doc.patterns.pop();
    const next = removeAuthoringNode(doc, { kind: "pattern", key: "p" });
    expect(next.patterns).toEqual([]);
    expect(next.branches).toEqual(doc.branches);
  });

  it("reports missing targets without replacing or modifying the draft", () => {
    const doc = draft();
    const before = structuredClone(doc);
    expect(() =>
      removeAuthoringNode(doc, { kind: "output", key: "missing" }),
    ).toThrow("已不存在");
    expect(doc).toEqual(before);
  });
});

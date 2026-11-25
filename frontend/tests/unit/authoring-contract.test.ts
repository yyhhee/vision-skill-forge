import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyDraft,
  clone,
  conditionLabel,
  seedWorkspace,
} from "../../src/data/document";
import { validateIssues } from "../../src/data/validation";
import { parseVersionFile } from "../../src/data/versions";
import {
  authoringApi,
  authoringDependents,
  type AuthoringDraft,
  type SavedAuthoring,
} from "../../src/data/authoringApi";

afterEach(() => vi.unstubAllGlobals());

describe("checkpoint audit fixes", () => {
  it("blocks unsupported final logic without treating NOT as OR", () => {
    const data = seedWorkspace();
    data.draft.final.operator = "NOT";
    expect(validateIssues(data.draft).some((i) => i.kind === "final")).toBe(
      true,
    );
    expect(() => applyDraft(data)).toThrow();
    expect(() =>
      parseVersionFile(
        JSON.stringify({
          format: "vsf-skill-document",
          schemaVersion: 1,
          document: data.draft,
        }),
      ),
    ).toThrow();
    expect(data.applied.final.operator).toBe("AND");
  });
  it.each(["condition", "branch", "group"])(
    "rejects image cross-time validity on %s without dropping the value",
    (kind) => {
      const data = seedWorkspace();
      data.draft.mediaMode = "image";
      if (kind === "condition")
        data.draft.conditions[0].validity = { mode: "hold", seconds: 5 };
      if (kind === "branch")
        data.draft.branches[0].validity = { mode: "until_end" };
      if (kind === "group")
        data.draft.groups = [
          {
            id: "g",
            name: "组",
            operator: "AND",
            members: data.draft.branches.map((b) => b.id),
            validity: { mode: "hold", seconds: 5 },
          },
        ];
      const before = clone(data.draft);
      expect(validateIssues(data.draft).length).toBeGreaterThan(0);
      expect(() => applyDraft(data)).toThrow();
      expect(data.draft).toEqual(before);
    },
  );
  it("rejects condition cycles and non-finite time values", () => {
    const doc = seedWorkspace().draft;
    doc.conditions[0].source = doc.conditions[1].id;
    doc.conditions[1].source = doc.conditions[0].id;
    doc.branches[0].time = { mode: "continuous", durationSeconds: Infinity };
    expect(
      validateIssues(doc)
        .map((i) => i.message)
        .join(),
    ).toContain("循环");
    expect(validateIssues(doc).some((i) => i.kind === "time")).toBe(true);
  });
  it("quantity summary reflects actual comparator and value, preserving a custom name", () => {
    const condition = seedWorkspace().draft.conditions.find(
      (c) => c.kind === "count",
    )!;
    expect(conditionLabel({ ...condition, value: 3 })).toContain("≥ 3");
    expect(
      conditionLabel({
        ...condition,
        label: "车辆数量",
        comparison: "gt",
        value: 5,
      }),
    ).toBe("车辆数量 > 5");
  });
});

describe("real authoring transport boundary", () => {
  it("does not acknowledge a failed or conflicting save or mutate local input", async () => {
    const saved = { skill_id: "test", revision: 2 } as SavedAuthoring;
    const doc = { display_name: "当前输入" } as AuthoringDraft;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "服务器已有新版本" }), {
          status: 409,
        }),
      ),
    );
    await expect(authoringApi.save(saved, doc)).rejects.toThrow(
      "服务器已有新版本",
    );
    expect(doc.display_name).toBe("当前输入");
    expect(saved.revision).toBe(2);
  });
  it("does not replace an unreadable server response with a template", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not json")));
    await expect(authoringApi.list()).rejects.toThrow("未确认保存成功");
  });
  it("finds nested dependencies rather than silently deleting downstream data", () => {
    const doc = {
      branches: [
        {
          conditions: [
            {
              key: "c",
              name: "嵌套条件",
              children: [],
              parameters: { inputs: { source: "condition:base" } },
            },
          ],
        },
      ],
      results: [{ name: "输出", source_ref: "condition:base" }],
      final_decision: null,
      patterns: [],
      resources: [],
      scene_profiles: [],
    } as unknown as AuthoringDraft;
    expect(authoringDependents(doc, "condition:base")).toEqual([
      "嵌套条件",
      "输出",
    ]);
    doc.patterns = [{ branch_keys: ["branch1"] }];
    expect(authoringDependents(doc, "branch:branch1")).toEqual(["编排组"]);
  });
});

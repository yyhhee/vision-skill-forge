import { describe, expect, it } from "vitest";
import type { AuthoringCapability, AuthoringCondition, AuthoringDraft } from "../../src/data/authoringApi";
import { connectionCandidates, connectionSources, connectionTargets, connectAuthoring, disconnectAuthoring, validateConnection } from "../../src/data/authoringConnections";

const parameter = (id: string, editor = "source_select", defaultValue: unknown = null) => ({ parameter_id: id, label: id, editor, help: "", default: defaultValue, choices: [], minimum: null, maximum: null, required: true });
const capability = (id: string, valueType: string, accepted: string[] = [], parameters: AuthoringCapability["parameters"] = []): AuthoringCapability => ({ capability_id: id, version: "1", display_name: id, category: "测试", description: "", parameters, media_requirements: ["image", "video"], accepted_source_types: accepted, output_value_type: valueType, authoring_result_kinds: valueType === "entity_set" ? ["entities", "boolean", "decision"] : valueType === "scalar_set" ? ["count", "value", "boolean", "decision"] : ["boolean", "decision"] });
const catalog = [
  capability("target.detect", "entity_set"),
  capability("filter", "entity_set", ["entity_set"], [parameter("source"), parameter("scope", "scene_resource_select", "full_frame")]),
  capability("count", "scalar_set", ["entity_set"], [parameter("source")]),
  capability("multi", "condition_set", ["entity_set"], [parameter("sources", "source_select", [])]),
];
const node = (key: string, capability_id = "target.detect", parameters: Record<string, unknown> = {}): AuthoringCondition => ({ key, name: key, operator: "ATOM", capability_id, parameters, negated: false, children: [], required_count: null });
function draft(): AuthoringDraft {
  return { schema_version: "authoring.1", display_name: "人工草稿", description: "保留说明", source_type: "manual", media_requirement: "image", branches: [
    { key: "a", name: "检测", media_type: "image", logic: "AND", required_count: null, conditions: [node("detect")], time: { mode: "immediate" } },
    { key: "b", name: "筛选", media_type: "image", logic: "AND", required_count: null, conditions: [node("filtered", "filter", { source: "condition:detect", scope: "full_frame", threshold: 0.4 })], time: { mode: "immediate" } },
  ], resources: [], scene_profiles: [], patterns: [], final_decision: { name: "判定", combination: "AND", source_refs: ["branch:a"], required_count: null }, results: [{ key: "result", name: "目标", source_ref: "condition:filtered", result_kind: "entities", evidence_policy: "required", save_policy: "on_change" }], trigger_policy: {}, pending_decisions: [] };
}

describe("typed business canvas connection edits", () => {
  it("declares only registered source ports and never offers media or scene resources as source nodes", () => {
    const document = draft();
    expect(connectionTargets(document, catalog).map((port) => port.id)).toEqual(["condition:filtered:source", "final:primary:source_refs", "output:result:source_ref"]);
    expect(connectionSources(document, catalog).some((source) => source.ref.startsWith("resource:") || source.ref.startsWith("media:"))).toBe(false);
  });

  it("atomically replaces scalar source and preserves policies, thresholds and original draft", () => {
    const document = draft();
    const before = JSON.stringify(document);
    const next = connectAuthoring(document, catalog, "condition:filtered:source", "branch:a");
    expect(next.branches[1].conditions[0].parameters).toEqual({ source: "branch:a", scope: "full_frame", threshold: 0.4 });
    expect(next.results).toEqual(document.results);
    expect(JSON.stringify(document)).toBe(before);
    expect(next).not.toBe(document);
  });

  it("rejects own branch alias cycles and filters those candidates", () => {
    const document = draft();
    expect(validateConnection(document, catalog, "condition:filtered:source", "branch:b")).toContain("循环");
    expect(connectionCandidates(document, catalog, "condition:filtered:source").map((source) => source.ref)).toEqual(["branch:a", "condition:detect"]);
  });

  it("rejects an indirect cycle across different branches without mutating either input", () => {
    const document = draft();
    document.branches[0].conditions[0] = node("detect", "filter", { source: "condition:filtered" });
    const before = JSON.stringify(document);
    expect(() => connectAuthoring(document, catalog, "condition:filtered:source", "condition:detect")).toThrow("循环");
    expect(JSON.stringify(document)).toBe(before);
  });

  it("rejects nested parent group dependencies, even where input contract accepts any type", () => {
    const document = draft();
    document.branches[1].conditions = [{ ...node("group"), operator: "AND", capability_id: null, children: [node("filtered", "filter"), node("second")] }];
    const acceptsAny = catalog.map((entry) => entry.capability_id === "filter" ? { ...entry, accepted_source_types: ["any"] } : entry);
    expect(validateConnection(document, acceptsAny, "condition:filtered:source", "condition:group")).toContain("循环");
  });

  it("rejects cross-media, negated-entity and scalar inputs where entities are needed", () => {
    const document = draft();
    document.branches.push({ ...structuredClone(document.branches[0]), key: "video", media_type: "video", conditions: [node("video_detect")] });
    expect(validateConnection(document, catalog, "condition:filtered:source", "condition:video_detect")).toContain("媒体");
    document.branches[0].conditions[0].negated = true;
    expect(validateConnection(document, catalog, "condition:filtered:source", "condition:detect")).toContain("类型");
    document.branches[0].conditions[0] = node("counted", "count", { source: "condition:detect" });
    expect(validateConnection(document, catalog, "condition:filtered:source", "condition:counted")).toContain("类型");
  });

  it("does not silently change output kind to fit an incompatible replacement", () => {
    const document = draft();
    const before = JSON.stringify(document);
    expect(() => connectAuthoring(document, catalog, "output:result:source_ref", "final:primary")).toThrow("输出类型");
    expect(JSON.stringify(document)).toBe(before);
    expect(connectAuthoring(document, catalog, "output:result:source_ref", "branch:a").results[0].result_kind).toBe("entities");
  });

  it("makes final combination refer only to real branches or groups and preserves N_OF_M choices", () => {
    const document = draft();
    document.final_decision!.combination = "N_OF_M";
    document.final_decision!.required_count = 1;
    expect(validateConnection(document, catalog, "final:primary:source_refs", "condition:detect")).toContain("分支");
    const next = connectAuthoring(document, catalog, "final:primary:source_refs", "branch:b");
    expect(next.final_decision).toEqual({ ...document.final_decision, source_refs: ["branch:a", "branch:b"] });
    expect(connectAuthoring(next, catalog, "final:primary:source_refs", "branch:b").final_decision!.source_refs).toHaveLength(2);
  });

  it("preserves multi-source arrays, ordered replacement and duplicate rejection", () => {
    const document = draft();
    document.branches.push({ ...structuredClone(document.branches[0]), key: "c", conditions: [node("multi", "multi", { sources: ["condition:detect", "condition:filtered"] })] });
    const next = connectAuthoring(document, catalog, "condition:multi:sources", "branch:a", { replaceSource: "condition:detect" });
    expect(next.branches[2].conditions[0].parameters.sources).toEqual(["branch:a", "condition:filtered"]);
    expect(() => connectAuthoring(document, catalog, "condition:multi:sources", "condition:filtered", { replaceSource: "condition:detect" })).toThrow("重复");
  });

  it("disconnects required edges without deleting owners or changing cardinality, ready for normal validation", () => {
    const document = draft();
    const next = disconnectAuthoring(document, catalog, "output:result:source_ref", "condition:filtered");
    expect(next.results[0]).toEqual({ ...document.results[0], source_ref: "" });
    const final = disconnectAuthoring(document, catalog, "final:primary:source_refs", "branch:a");
    expect(final.final_decision).toEqual({ ...document.final_decision, source_refs: [] });
    const conditional = disconnectAuthoring(document, catalog, "condition:filtered:source", "condition:detect");
    expect(conditional.branches[1].conditions[0].parameters.source).toBe("");
    expect(document.results[0].source_ref).toBe("condition:filtered");
  });

  it("fails stale/missing ports and stale rewires with readable errors, without inventing graph nodes", () => {
    const document = draft();
    expect(() => connectAuthoring(document, catalog, "media:input", "condition:detect")).toThrow("端口");
    expect(() => connectAuthoring(document, catalog, "condition:filtered:source", "condition:missing")).toThrow("不存在");
    expect(() => connectAuthoring(document, catalog, "condition:filtered:source", "branch:a", { replaceSource: "condition:old" })).toThrow("原连接");
    expect(() => disconnectAuthoring(document, catalog, "condition:filtered:source", "condition:old")).toThrow("原连接");
  });

  it("keeps condition sources from final/pattern aliases unsupported rather than inventing execution semantics", () => {
    const document = draft();
    document.patterns = [{ key: "video_group", name: "视频组", mode: "sequence", branch_keys: ["a", "b"] }];
    const any = catalog.map((entry) => ({ ...entry, accepted_source_types: ["any"] }));
    expect(validateConnection(document, any, "condition:filtered:source", "final:primary")).toContain("最终判定");
    expect(validateConnection(document, any, "condition:filtered:source", "pattern:video_group")).toContain("编排组");
  });
});

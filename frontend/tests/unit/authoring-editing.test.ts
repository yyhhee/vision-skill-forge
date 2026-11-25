import { describe, it, expect } from "vitest";
import {
  conditionLocation,
  dissolveCondition,
  moveCondition,
  newAuthoringCondition,
  removeCondition,
  wrapCondition,
} from "../../src/data/authoringEditing";
import {
  authoringDependents,
  type AuthoringDraft,
} from "../../src/data/authoringApi";
const draft = () =>
  ({
    branches: [
      {
        key: "b",
        logic: "AND",
        conditions: [newAuthoringCondition(), newAuthoringCondition()],
      },
    ],
    patterns: [],
    resources: [],
    results: [],
    scene_profiles: [],
    final_decision: null,
  }) as unknown as AuthoringDraft;
describe("business AST editing is explicit and lossless", () => {
  it("keeps source identity when wrapping and moves only within the parent list", () => {
    const doc = draft();
    const key = doc.branches[0].conditions[0].key;
    wrapCondition(doc, key, "OR");
    expect(conditionLocation(doc, key)!.nodes[0].key).toBe(key);
    const group = doc.branches[0].conditions[0];
    moveCondition(doc, key, 1);
    expect(group.children[1].key).toBe(key);
    expect(doc.branches[0].conditions[0]).toBe(group);
  });
  it("refuses to dissolve OR under AND and preserves the whole original tree", () => {
    const doc = draft();
    wrapCondition(doc, doc.branches[0].conditions[0].key, "OR");
    const before = structuredClone(doc);
    expect(() =>
      dissolveCondition(doc, doc.branches[0].conditions[0].key),
    ).toThrow("改变逻辑");
    expect(doc).toEqual(before);
  });
  it("can unwrap matching AND without changing child identities", () => {
    const doc = draft();
    const key = doc.branches[0].conditions[0].key;
    wrapCondition(doc, key, "AND");
    dissolveCondition(doc, doc.branches[0].conditions[0].key);
    expect(doc.branches[0].conditions[0].key).toBe(key);
    expect(doc.branches[0].conditions).toHaveLength(3);
  });
  it("does not delete children still referenced from outside the removed group", () => {
    const doc = draft();
    const key = doc.branches[0].conditions[0].key;
    wrapCondition(doc, key, "OR");
    doc.results.push({
      key: "out",
      name: "输出",
      source_ref: `condition:${key}`,
      result_kind: "entities",
    });
    expect(() =>
      removeCondition(doc, doc.branches[0].conditions[0].key),
    ).toThrow("仍被引用");
  });
  it("tracks temporal references in dependency previews", () => {
    const doc = draft();
    const key = doc.branches[0].conditions[0].key;
    doc.branches[0].time = {
      mode: "continuous",
      identity_source_ref: `condition:${key}`,
    };
    expect(authoringDependents(doc, `condition:${key}`)).toContain(
      doc.branches[0].name,
    );
    expect(() => removeCondition(doc, key)).toThrow();
  });
  it("blocks invalid group cardinality rather than silently deleting the group", () => {
    const doc = draft();
    const key = doc.branches[0].conditions[0].key;
    wrapCondition(doc, key, "NOT");
    expect(() => removeCondition(doc, key)).toThrow("条件不足");
  });
});

import { describe, expect, it } from "vitest";
import {
  authoringResultKinds,
  type AuthoringCapability,
  type AuthoringDraft,
} from "../../src/data/authoringApi";

describe("authoring output type agrees with logical graph", () => {
  it("does not expose the last detector as the whole group result", () => {
    const node = {
      key: "d",
      name: "detect",
      operator: "ATOM",
      capability_id: "target.detect",
      negated: false,
      required_count: null,
      parameters: {},
      children: [],
    };
    const document = {
      branches: [{ key: "b", conditions: [node], logic: "AND" }],
    } as unknown as AuthoringDraft;
    const catalog = [
      {
        capability_id: "target.detect",
        authoring_result_kinds: ["entities", "boolean", "decision"],
      },
    ] as AuthoringCapability[];
    expect(authoringResultKinds(document, "branch:b", catalog)).toContain(
      "entities",
    );
    document.branches[0].conditions.push({
      ...document.branches[0].conditions[0],
      key: "d2",
    });
    expect(authoringResultKinds(document, "branch:b", catalog)).toEqual([
      "boolean",
      "decision",
    ]);
    document.branches[0].conditions.pop();
    document.branches[0].conditions[0].negated = true;
    expect(authoringResultKinds(document, "condition:d", catalog)).toEqual([
      "boolean",
      "decision",
    ]);
    document.branches[0].conditions[0].negated = false;
    document.branches[0].logic = "N_OF_M";
    expect(authoringResultKinds(document, "branch:b", catalog)).toEqual([
      "boolean",
      "decision",
    ]);
    expect(
      authoringResultKinds(document, "condition:missing", catalog),
    ).toEqual([]);
  });
});

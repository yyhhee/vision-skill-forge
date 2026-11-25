import { describe, expect, it } from "vitest";
import type { AuthoringDraft } from "../../src/data/authoringApi";
import { authoringInputKey } from "../../src/data/authoringInputKey";

// Partial documents deliberately isolate JSON comparison; API/schema tests
// validate complete documents. No business content is normalized here.
const key = (value: unknown) => authoringInputKey(value as AuthoringDraft);
describe("authoring comparison for saved and checked input", () => {
  it("keeps a checked draft current when the API changes nested field order", () => {
    expect(
      key({
        scene_profiles: [
          { source_image: { width: 20, sha256: "abc" }, collections: [] },
        ],
      }),
    ).toBe(
      key({
        scene_profiles: [
          { collections: [], source_image: { sha256: "abc", width: 20 } },
        ],
      }),
    );
  });
  it("invalidates comparison after array or sequence order changes", () => {
    expect(key({ steps: ["A", "B"] })).not.toBe(key({ steps: ["B", "A"] }));
    expect(key({ steps: ["A", "B"] })).not.toBe(key({ steps: ["A"] }));
  });
  it("preserves changed values, explicit null and business logic", () => {
    const before = { operator: "AND", threshold: 3, source: null };
    expect(key(before)).not.toBe(key({ ...before, operator: "OR" }));
    expect(key(before)).not.toBe(key({ ...before, threshold: 4 }));
    expect(key(before)).not.toBe(key({ ...before, source: "condition:A" }));
    expect(key(before)).not.toBe(key({ operator: "AND", threshold: 3 }));
  });
});

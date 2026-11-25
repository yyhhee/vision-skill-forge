import { afterEach, expect, it, vi } from "vitest";
import { authoringApi, type SavedAuthoring } from "../../src/data/authoringApi";

afterEach(() => vi.unstubAllGlobals());
it("example loading is an explicit bounded reuse request rather than another planning call", async () => {
  const row = { skill_id: `skill_${"a".repeat(32)}` } as SavedAuthoring;
  const fetcher = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => row });
  vi.stubGlobal("fetch", fetcher);
  expect(
    await authoringApi.loadExample("P08_road_debris", "a".repeat(32)),
  ).toEqual(row);
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, options] = fetcher.mock.calls[0];
  expect(url).toBe("/api/authoring/examples/P08_road_debris/load");
  expect(options.method).toBe("POST");
  expect(JSON.parse(options.body)).toEqual({
    request_id: "a".repeat(32),
    mode: "reuse",
  });
  expect(options.signal).toBeInstanceOf(AbortSignal);
});
it("copy sends the exact saved revision and explicit name without letting the client substitute a draft body", async () => {
  const row = {
    skill_id: `skill_${"b".repeat(32)}`,
    revision: 9,
    document: { display_name: "原技能" },
  } as SavedAuthoring;
  const fetcher = vi
    .fn()
    .mockResolvedValue({
      ok: true,
      json: async () => ({ ...row, revision: 1 }),
    });
  vi.stubGlobal("fetch", fetcher);
  await authoringApi.copy(row, "c".repeat(32), "新机位技能");
  const [url, options] = fetcher.mock.calls[0];
  expect(url).toBe(`/api/authoring/skills/${row.skill_id}/copy`);
  expect(options.method).toBe("POST");
  expect(JSON.parse(options.body)).toEqual({
    expected_revision: 9,
    request_id: "c".repeat(32),
    display_name: "新机位技能",
  });
  expect(row.revision).toBe(9);
  expect(row.document.display_name).toBe("原技能");
});

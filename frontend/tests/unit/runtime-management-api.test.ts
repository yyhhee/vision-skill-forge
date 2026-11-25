import { afterEach, expect, it, vi } from "vitest";
import { runtimeManagement } from "../../src/data/runtimeManagement";

afterEach(() => vi.unstubAllGlobals());
it("global history reads only real journal endpoint and never starts a task", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("[]", { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  expect(await runtimeManagement.runs()).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe("/api/authoring/image-runs");
  expect(fetch.mock.calls[0][1]).toMatchObject({
    method: "GET",
    cache: "no-store",
  });
});

it("video selection reads only the global video journal and explicit video detail", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("[]", { status: 200 }))
    .mockResolvedValueOnce(
      new Response('{"media_kind":"video"}', { status: 200 }),
    );
  vi.stubGlobal("fetch", fetch);
  expect(await runtimeManagement.runs(undefined, "video")).toEqual([]);
  expect(await runtimeManagement.videoRun("run_a")).toEqual({
    media_kind: "video",
  });
  expect(fetch.mock.calls.map((call) => call[0])).toEqual([
    "/api/authoring/video-runs",
    "/api/authoring/video-runs/run_a",
  ]);
  expect(fetch.mock.calls.every((call) => call[1].method === "GET")).toBe(true);
});

it("only an explicit missing skill response is treated as missing", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 404 }))
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  expect(await runtimeManagement.savedSkillExists("skill_a")).toBe(false);
  await expect(runtimeManagement.savedSkillExists("skill_a")).rejects.toThrow(
    "暂时无法确认",
  );
  expect(await runtimeManagement.savedSkillExists("skill_a")).toBe(true);
});

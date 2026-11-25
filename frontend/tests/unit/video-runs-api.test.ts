import { afterEach, expect, it, vi } from "vitest";
import { videoArtifactUrl, videoRuns } from "../../src/data/videoRuns";
afterEach(() => vi.unstubAllGlobals());

it("rejects unsupported/empty/oversized uploads without requesting the server", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(
    videoRuns.upload(new File(["x"], "a.png", { type: "image/png" })),
  ).rejects.toThrow("100MB");
  await expect(
    videoRuns.upload(new File([], "empty.mp4", { type: "video/mp4" })),
  ).rejects.toThrow("100MB");
  const huge = new File(["x"], "big.mp4", { type: "video/mp4" });
  Object.defineProperty(huge, "size", { value: 101 * 1024 * 1024 });
  await expect(videoRuns.upload(huge)).rejects.toThrow("100MB");
  expect(fetch).not.toHaveBeenCalled();
});

it("uploads actual bytes with the expected media type and uses saved metadata by GET", async () => {
  const video = { video_id: "video_1" },
    fetch = vi.fn(async () => ({ ok: true, json: async () => video }));
  vi.stubGlobal("fetch", fetch);
  const file = new File(["video bytes"], "a.mov", { type: "" });
  expect(await videoRuns.upload(file)).toEqual(video);
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    "/api/authoring/video-media",
    expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "video/quicktime" },
      body: file,
    }),
  );
  await videoRuns.media("video_1");
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    "/api/authoring/video-media/video_1",
    expect.objectContaining({ method: "GET" }),
  );
});

it("starts only the requested saved video revision and escapes artifact identity segments", async () => {
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ status: "queued" }),
  }));
  vi.stubGlobal("fetch", fetch);
  const payload = {
    skill_id: "skill_1",
    expected_revision: 2,
    document_hash: "a".repeat(64),
    video_id: "video_1",
    request_id: "b".repeat(32),
  };
  await videoRuns.start(payload);
  expect(fetch).toHaveBeenCalledWith(
    "/api/authoring/video-runs",
    expect.objectContaining({ method: "POST", body: JSON.stringify(payload) }),
  );
  expect(videoArtifactUrl("run a", "step/1")).toBe(
    "/api/authoring/video-runs/run%20a/artifacts/step%2F1",
  );
});

import { afterEach, expect, it, vi } from "vitest";
import { request } from "../../src/data/authoringApi";
import {
  processEvidence,
  recordedProcessMedia,
  type ProcessRender,
} from "../../src/data/processEvidence";
vi.mock("../../src/data/authoringApi", () => ({ request: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const cached = (): ProcessRender => ({
  status: "ready",
  stage_id: "stage_0",
  artifact_kind: "video",
  artifact_url:
    "/api/authoring/video-runs/run-a/process-evidence/stage_0/media",
  poster_url: "/api/authoring/video-runs/run-a/process-evidence/stage_0/poster",
  artifact_sha256: "a".repeat(64),
  artifact_bytes: 123,
  process_only: true,
  models_called: false,
  message: "过程证据",
});

it("reads only the saved manifest and makes an explicit isolated POST only for requested rendering", async () => {
  const signal = new AbortController().signal;
  vi.mocked(request)
    .mockResolvedValueOnce({
      schema_version: "process-evidence.1",
      status: "unavailable",
      message: "历史未保存",
      stages: [],
    })
    .mockResolvedValueOnce(cached());
  expect((await processEvidence.get("video", "run-a", signal)).status).toBe(
    "unavailable",
  );
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenNthCalledWith(
    1,
    "/video-runs/run-a/process-evidence",
    undefined,
    "GET",
    signal,
  );
  await processEvidence.render("video", "run-a", "stage_0", signal);
  expect(request).toHaveBeenNthCalledWith(
    2,
    "/video-runs/run-a/process-evidence/stage_0/render",
    undefined,
    "POST",
    signal,
    120000,
  );
});

it.each([
  null,
  { stages: [] },
  {
    schema_version: "process-evidence.1",
    status: "available",
    message: "x",
    stages: [null],
  },
])(
  "rejects unreadable process records without treating them as an empty detection (%s)",
  async (value) => {
    vi.mocked(request).mockResolvedValue(value);
    await expect(processEvidence.get("image", "run-a")).rejects.toThrow(
      "记录格式无法确认",
    );
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it("loads only integrity-described media for this exact local run and stage", () => {
  const original = cached();
  expect(recordedProcessMedia("video", "run-a", "stage_0", original)).toBe(
    original,
  );
  for (const changed of [
    { ...original, artifact_url: "https://other.example/video.mp4" },
    {
      ...original,
      poster_url:
        "/api/authoring/video-runs/run-b/process-evidence/stage_0/poster",
    },
    { ...original, stage_id: "stage_1" },
    { ...original, models_called: true },
    { ...original, process_only: false },
    { ...original, artifact_sha256: "not-a-digest" },
    { ...original, artifact_bytes: 0 },
  ])
    expect(
      recordedProcessMedia(
        "video",
        "run-a",
        "stage_0",
        changed as ProcessRender,
      ),
    ).toBeNull();
  expect(
    recordedProcessMedia("image", "run-a", "stage_0", original),
  ).toBeNull();
  expect(
    recordedProcessMedia("video", "run-b", "stage_0", original),
  ).toBeNull();
  expect(original).toEqual(cached());
});

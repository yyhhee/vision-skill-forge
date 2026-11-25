import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RuntimeVideoRunDetail } from "../../src/components/authoring/RuntimeVideoRunDetail";
import { runtimeManagement } from "../../src/data/runtimeManagement";
import type { VideoRun } from "../../src/data/videoRuns";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("reads event times and original JSON alongside the saved video without recreating a missing skill or rerunning", async () => {
  const row: VideoRun = {
    run_id: "run-saved",
    skill_id: "skill-missing",
    display_name: "现场检查",
    revision: 2,
    created_at: "2026-10-27T01:00:00Z",
    status: "succeeded",
    media_kind: "video",
    media: {
      video_id: "video-saved",
      sha256: "a".repeat(64),
      width: 640,
      height: 480,
      fps: 25,
      frame_count: 50,
      duration: 2,
      bytes: 2000,
      preview_frame_index: 0,
      preview_image: {
        media_id: "first-frame",
        sha256: "b".repeat(64),
        pixel_image_sha256: "c".repeat(64),
        width: 640,
        height: 480,
        name: "首帧.png",
      },
    },
    model: {
      configured: true,
      adapter: "rex",
      model: "recorded-model",
      endpoint: null,
      connection_checked: false,
      message: "",
    },
    model_calls: 2,
    elapsed_ms: 1000,
    artifact: { document_hash: "d", plan_hash: "p" },
    results: [
      {
        key: "targets",
        name: "保存的车辆",
        result_kind: "entities",
        show_in_overview: true,
        render_node_id: "render-1",
        artifact_kind: "video",
        items: [{ label: "车辆", timestamp: 0 }],
      },
      {
        key: "event",
        name: "停留告警",
        annotation_note: "该组合结果无法确定逐目标告警归属，因此仅显示已确认的结果区域。",
        result_kind: "events",
        show_in_overview: true,
        render_node_id: null,
        items: [
          {
            start_time: 1,
            end_time: 1.8,
            metadata: { qualification_start_time: 0, trigger_time: 1.2 },
          },
        ],
      },
    ],
    sampling: {
      source_fps: 25,
      source_duration: 2,
      requested_fps: 1,
      effective_sample_fps: 1,
      requested_end_seconds: 30,
      maximum_frames: 60,
      expected_frames: 2,
      estimated_max_model_calls: 2,
      limited_by_max_frames: false,
      limited_by_duration: false,
      expected_frame_indices: [0, 25],
    },
    sampled_timeline: [
      { frame_index: 0, timestamp: 0 },
      { frame_index: 25, timestamp: 1 },
    ],
    trace: [],
    model_responses: [],
    error: null,
  };
  const original = structuredClone(row);
  vi.spyOn(runtimeManagement, "videoRun").mockResolvedValue(row);
  vi.spyOn(runtimeManagement, "savedSkillExists").mockResolvedValue(false);
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  render(<RuntimeVideoRunDetail runId={row.run_id} navigate={vi.fn()} />);
  await screen.findByRole("table", { name: "停留告警 · 事件记录" });
  expect(screen.getByText("该组合结果无法确定逐目标告警归属，因此仅显示已确认的结果区域。")).toBeVisible();
  expect(screen.getByRole("heading", { name: "停留告警", exact: true }).nextElementSibling).toHaveTextContent("该组合结果无法确定逐目标告警归属");
  expect(screen.getByRole("heading", { name: "保存的车辆", exact: true }).nextElementSibling).toHaveTextContent("各采样帧共有1条目标记录");
  expect(
    within(screen.getByRole("table", { name: "停留告警 · 事件记录" })).getByRole("cell", { name: "0.000", exact: true }),
  ).toBeVisible();
  expect(
    screen.getByRole("cell", { name: "1.200", exact: true }),
  ).toBeVisible();
  expect(
    screen.getByRole("cell", { name: "1.800", exact: true }),
  ).toBeVisible();
  expect(
    screen
      .getByLabelText("保存的车辆的真实采样标注视频")
      .querySelector("source"),
  ).toHaveAttribute(
    "src",
    "/api/authoring/video-runs/run-saved/artifacts/render-1",
  );
  expect(screen.getByText(/对应技能当前不存在/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "打开当前技能" })).toBeNull();
  expect(
    screen.getAllByText("高级证据（原始结果JSON）", { exact: true }),
  ).toHaveLength(2);
  expect(screen.getByText(/"trigger_time": 1.2/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "刷新运行详情" }));
  await waitFor(() =>
    expect(runtimeManagement.videoRun).toHaveBeenCalledTimes(2),
  );
  expect(row).toEqual(original);
  expect(fetchSpy).not.toHaveBeenCalled();
});

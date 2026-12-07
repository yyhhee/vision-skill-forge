import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthoringVideoRun } from "../../src/components/authoring/AuthoringVideoRun";
import {
  videoRuns,
  type UploadedVideo,
  type VideoRun,
} from "../../src/data/videoRuns";
import type {
  AuthoringCompilation,
  SavedAuthoring,
} from "../../src/data/authoringApi";

const media: UploadedVideo = {
  video_id: `video_${"1".repeat(32)}`,
  sha256: "a".repeat(64),
  width: 640,
  height: 480,
  fps: 25,
  frame_count: 50,
  duration: 2,
  bytes: 2000,
  preview_frame_index: 0,
  preview_image: {
    media_id: `media_${"2".repeat(32)}`,
    sha256: "b".repeat(64),
    pixel_image_sha256: "c".repeat(64),
    width: 640,
    height: 480,
    name: "首帧.png",
  },
};
const saved = (): SavedAuthoring => ({
  skill_id: `skill_${"3".repeat(32)}`,
  revision: 2,
  updated_at: "2026-10-27T00:00:00Z",
  document: {
    schema_version: "authoring.1",
    display_name: "区域检查",
    description: "",
    source_type: "manual",
    media_requirement: "video",
    branches: [],
    resources: [
      {
        key: "area",
        name: "检测区域",
        resource_type: "region",
        semantic_role: "user_defined",
        media_types: ["video"],
        minimum_items: 1,
      },
    ],
    scene_profiles: [],
    patterns: [],
    final_decision: null,
    results: [],
    pending_decisions: [],
    trigger_policy: {},
  },
  validation: {
    draft_valid: true,
    can_compile: false,
    can_run: false,
    issues: [],
    boundary: "",
  },
});
const compiled = (binding = false): AuthoringCompilation => ({
  status: "compiled",
  document_hash: "d".repeat(64),
  compiler_version: "test",
  models_called: false,
  can_run: false,
  issues: [],
  boundary: "",
  artifact: {
    plan_hash: "e".repeat(64),
    registry_hash: "f".repeat(64),
    source_nodes: {},
    node_sources: {},
    output_bindings: [],
    spec: {
      nodes: binding
        ? [
            {
              id: "step_1",
              op: "media.video_bound@1.0",
              inputs: {},
              params: { sha256: "9".repeat(64), width: 640, height: 480 },
            },
          ]
        : [],
    },
  },
});
const run = (status: VideoRun["status"] = "queued"): VideoRun => ({
  run_id: `run_${"4".repeat(32)}`,
  skill_id: saved().skill_id,
  revision: 2,
  display_name: "区域检查",
  created_at: "2026-10-27T01:00:00Z",
  status,
  media_kind: "video",
  media,
  model: {
    configured: true,
    adapter: "rex",
    model: "rex-omni",
    endpoint: "http://127.0.0.1:8000/v1",
    connection_checked: false,
    message: "已配置",
  },
  model_calls: status === "succeeded" ? 2 : 0,
  elapsed_ms: 200,
  artifact: { document_hash: "d".repeat(64), plan_hash: "e".repeat(64) },
  results:
    status === "succeeded"
      ? [
          {
            key: "out",
            name: "区域目标",
            result_kind: "entities",
            show_in_overview: true,
            render_node_id: "step_4",
            artifact_kind: "video",
            items: [{ id: "object", label: "目标" }],
          },
        ]
      : [],
  sampling: {
    source_fps: 25,
    source_duration: 2,
    requested_fps: 1,
    requested_end_seconds: 30,
    maximum_frames: 60,
    expected_frames: 2,
    estimated_max_model_calls: 2,
    limited_by_duration: false,
    limited_by_max_frames: false,
    expected_frame_indices: [0, 25],
  },
  sampled_timeline:
    status === "succeeded"
      ? [
          { frame_index: 0, timestamp: 0 },
          { frame_index: 25, timestamp: 1 },
        ]
      : [],
  trace: [],
  model_responses: [],
  error: null,
});
beforeEach(() => {
  vi.spyOn(videoRuns, "connection").mockResolvedValue(run().model);
  vi.spyOn(videoRuns, "list").mockResolvedValue([]);
  vi.spyOn(videoRuns, "upload").mockResolvedValue(media);
  vi.spyOn(videoRuns, "media").mockResolvedValue(media);
  vi.spyOn(videoRuns, "start").mockResolvedValue(run());
  vi.spyOn(videoRuns, "get").mockResolvedValue(run("succeeded"));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const upload = () =>
  fireEvent.change(screen.getByLabelText(/上传验证视频/), {
    target: {
      files: [
        new File(["controlled video bytes"], "test.mp4", { type: "video/mp4" }),
      ],
    },
  });

it("allows upload and annotation before compilation but never starts on mount or upload", async () => {
  const annotate = vi.fn(),
    prepare = vi.fn();
  render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={vi.fn()}
      onPrepare={prepare}
      onAnnotate={annotate}
    />,
  );
  await screen.findByText("rex-omni", { exact: true });
  expect(
    screen.getByRole("button", { name: "开始真实视频分析" }),
  ).toBeDisabled();
  upload();
  await screen.findByAltText("本次上传视频的真实首帧预览（尚未检测）");
  fireEvent.click(screen.getByRole("button", { name: "为此视频标注场景" }));
  expect(annotate).toHaveBeenCalledWith(media, "test.mp4");
  expect(videoRuns.start).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});

it("retains the selected video after leaving for annotation and returning", async () => {
  function Harness() {
    const [visible, setVisible] = useState(true);
    const [selection, setSelection] = useState<{ video: UploadedVideo; name: string } | null>(null);
    return visible ? (
      <AuthoringVideoRun
        saved={saved()}
        dirty={false}
        compilation={null}
        busy={false}
        onBusy={vi.fn()}
        initialSelection={selection}
        onSelectionChange={setSelection}
        onAnnotate={() => setVisible(false)}
      />
    ) : <button onClick={() => setVisible(true)}>返回视频验证</button>;
  }
  render(<Harness />);
  upload();
  await screen.findByText("test.mp4");
  fireEvent.click(screen.getByRole("button", { name: "为此视频标注场景" }));
  fireEvent.click(screen.getByRole("button", { name: "返回视频验证" }));
  expect(await screen.findByText("test.mp4")).toBeInTheDocument();
  expect(videoRuns.upload).toHaveBeenCalledTimes(1);
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("requires explicit confirmation and starts exactly the chosen saved video revision", async () => {
  function Harness() {
    const [busy, setBusy] = useState(false);
    return (
      <AuthoringVideoRun
        saved={saved()}
        dirty={false}
        compilation={compiled()}
        busy={busy}
        onBusy={setBusy}
      />
    );
  }
  render(<Harness />);
  await screen.findByText("rex-omni", { exact: true });
  upload();
  await screen.findByAltText(/本次上传视频/);
  const button = screen.getByRole("button", { name: "开始真实视频分析" });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /确认将所选视频/ }));
  fireEvent.click(button);
  await screen.findByRole("heading", { name: "已接受，等待执行" });
  expect(videoRuns.start).toHaveBeenCalledTimes(1);
  expect(videoRuns.start).toHaveBeenCalledWith(
    expect.objectContaining({
      skill_id: saved().skill_id,
      expected_revision: 2,
      document_hash: "d".repeat(64),
      video_id: media.video_id,
      request_id: expect.stringMatching(/^[a-f0-9]{32}$/),
    }),
  );
  expect(button).toBeDisabled();
});

it("blocks mismatched video binding even after confirmation", async () => {
  render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={compiled(true)}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  await screen.findByText("rex-omni", { exact: true });
  upload();
  await screen.findByAltText(/本次上传视频/);
  fireEvent.click(screen.getByRole("checkbox", { name: /确认将所选视频/ }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "测试视频与标注原视频不一致",
  );
  expect(
    screen.getByRole("button", { name: "开始真实视频分析" }),
  ).toBeDisabled();
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("does not bind an unrelated test video to unused scene drawings when the compiled plan has no media binding", async () => {
  const row = saved();
  row.document.scene_profiles = [
    {
      scene_profile_id: "unused_scene",
      display_name: "未被规则使用的标注",
      source_video: { ...media, sha256: "9".repeat(64) },
      source_image: media.preview_image,
      collections: [
        {
          requirement_id: "area",
          completed: false,
          items: [
            {
              resource_id: "unused_shape",
              resource_type: "region",
              display_name: "闲置区域",
              semantic_role: "user_defined",
              geometry: {
                coordinate_space: "normalized",
                points: [
                  [0, 0],
                  [1, 0],
                  [1, 1],
                ],
                source_width: 640,
                source_height: 480,
              },
            },
          ],
        },
      ],
    },
  ];
  render(
    <AuthoringVideoRun
      saved={row}
      dirty={false}
      compilation={compiled()}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  await screen.findByText("rex-omni", { exact: true });
  upload();
  await screen.findByAltText(/本次上传视频/);
  fireEvent.click(screen.getByRole("checkbox", { name: /确认将所选视频/ }));
  expect(
    screen.getByRole("button", { name: "开始真实视频分析" }),
  ).toBeEnabled();
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("reuses only verified saved video metadata without upload or inference", async () => {
  const row = saved();
  row.document.scene_profiles = [
    {
      scene_profile_id: "s",
      display_name: "现场视频",
      collections: [],
      source_video: { ...media },
      source_image: media.preview_image,
    },
  ];
  render(
    <AuthoringVideoRun
      saved={row}
      dirty={false}
      compilation={compiled()}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  await screen.findByText("rex-omni", { exact: true });
  fireEvent.click(screen.getByRole("button", { name: "使用已保存场景视频" }));
  await screen.findByText("沿用已保存原视频，未重复上传");
  expect(videoRuns.media).toHaveBeenCalledWith(
    media.video_id,
    expect.any(AbortSignal),
  );
  expect(videoRuns.upload).not.toHaveBeenCalled();
  expect(videoRuns.start).not.toHaveBeenCalled();
  expect(
    screen.getByRole("checkbox", { name: /确认将所选视频/ }),
  ).not.toBeChecked();
});

it("reads an existing video result using a real video artifact element without rerunning", async () => {
  const recorded = run("succeeded");
  recorded.results.push({
    key: "event",
    name: "区域停留",
    result_kind: "events",
    show_in_overview: true,
    render_node_id: null,
    items: [
      {
        start_time: 1,
        end_time: 1.5,
        metadata: { qualification_start_time: 0, trigger_time: 1 },
      },
    ],
  });
  recorded.sampling.requested_fps = 2;
  recorded.sampling.effective_sample_fps = 25 / 12;
  vi.mocked(videoRuns.list).mockResolvedValue([recorded]);
  vi.mocked(videoRuns.get).mockResolvedValue(recorded);
  render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  await screen.findByRole("heading", {
    name: "视频分析完成（效果仍需人工确认）",
  });
  expect(
    screen.getByLabelText("区域目标的真实采样标注视频").querySelector("source"),
  ).toHaveAttribute(
    "src",
    `/api/authoring/video-runs/${run().run_id}/artifacts/step_4`,
  );
  expect(videoRuns.get).toHaveBeenCalledWith(
    run().run_id,
    expect.any(AbortSignal),
  );
  expect(
    screen.getByRole("combobox", { name: "选择视频运行记录" }),
  ).toHaveValue(run().run_id);
  expect(screen.getByRole("button", { name: "查看结果（1）" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(videoRuns.start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("采样设置", { exact: true }));
  expect(
    screen.getByRole("table", { name: "区域停留 · 事件记录" }),
  ).toBeVisible();
  expect(
    screen.getByRole("cell", { name: "0.000", exact: true }),
  ).toBeVisible();
  expect(
    screen.getAllByText("高级证据（原始结果JSON）", { exact: true }),
  ).toHaveLength(2);
  expect(
    within(screen.getByLabelText("本次实际采样设置")).getByText("2.083帧/秒", {
      exact: true,
    }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "新验证", exact: true }));
  expect(screen.getByLabelText(/上传验证视频/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "查看结果（1）" }));
  expect(screen.getByLabelText("区域目标的真实采样标注视频")).toBeVisible();
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("shows non-overview saved outputs instead of a blank result and reports playback errors without rerunning", async () => {
  const recorded = run("succeeded");
  recorded.results[0].show_in_overview = false;
  vi.mocked(videoRuns.list).mockResolvedValue([recorded]);
  vi.mocked(videoRuns.get).mockResolvedValue(recorded);
  render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  const player = await screen.findByLabelText("区域目标的真实采样标注视频");
  expect(player).toBeVisible();
  expect(screen.getByText("其他已保存输出（1）")).toBeVisible();
  fireEvent.error(player);
  expect(screen.getByRole("alert")).toHaveTextContent("标注视频暂时无法播放");
  expect(screen.getByRole("link", { name: "下载标注视频" })).toHaveAttribute(
    "href",
    `/api/authoring/video-runs/${recorded.run_id}/artifacts/step_4`,
  );
  expect(videoRuns.start).not.toHaveBeenCalled();
});

async function showRecordedSampling(recorded: VideoRun) {
  vi.mocked(videoRuns.list).mockResolvedValue([recorded]);
  vi.mocked(videoRuns.get).mockResolvedValue(recorded);
  render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  await screen.findByRole("heading", {
    name: "视频分析完成（效果仍需人工确认）",
  });
  const summary = screen.getByText("采样设置", { exact: true });
  expect(summary.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(summary);
  return screen.getByLabelText("本次实际采样设置");
}

it("explains four planned samples using the saved video duration and source-frame timestamps", async () => {
  const recorded = run("succeeded");
  recorded.media = { ...media, fps: 2, duration: 3.5, frame_count: 7 };
  recorded.model_calls = 4;
  Object.assign(recorded.sampling, {
    source_fps: 2,
    source_duration: 3.5,
    effective_sample_fps: 1,
    maximum_frames: 10,
    expected_frames: 4,
    expected_frame_indices: [0, 2, 4, 6],
  });
  recorded.sampled_timeline = [0, 2, 4, 6].map((frame_index) => ({
    frame_index,
    timestamp: frame_index / 2,
  }));
  const original = structuredClone(recorded);
  const settings = await showRecordedSampling(recorded);
  expect(within(settings).getByText("3.5秒", { exact: true })).toBeVisible();
  expect(within(settings).getByText("4帧", { exact: true })).toBeVisible();
  expect(
    within(settings).getByText("0、1、2、3秒", { exact: true }),
  ).toBeVisible();
  expect(screen.getByText(/时长和帧数限制都是上限，不会补帧/)).toHaveTextContent(
    "区域数量不影响采样帧数",
  );
  expect(recorded).toEqual(original);
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("keeps old saved results usable when planned source-frame indices were not recorded", async () => {
  const recorded = run("succeeded");
  delete (recorded.sampling as Partial<VideoRun["sampling"]>)
    .expected_frame_indices;
  const original = structuredClone(recorded);
  const settings = await showRecordedSampling(recorded);
  const plannedRow = within(settings)
    .getByText("计划采样时刻", { exact: true })
    .closest("div")!;
  expect(plannedRow).toHaveTextContent("历史记录未提供");
  expect(
    screen.getByLabelText("区域目标的真实采样标注视频"),
  ).toBeVisible();
  expect(recorded).toEqual(original);
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("bounds long planned timestamp lists without changing recorded sampling", async () => {
  const recorded = run("succeeded");
  recorded.sampling.source_fps = 2;
  recorded.sampling.source_duration = 12;
  recorded.sampling.expected_frames = 12;
  recorded.sampling.expected_frame_indices = Array.from(
    { length: 12 },
    (_, i) => i * 2,
  );
  const original = structuredClone(recorded);
  const settings = await showRecordedSampling(recorded);
  expect(
    within(settings).getByText(
      "0、1、2、3、4、5、6、7秒（另4帧，详见执行证据）",
      { exact: true },
    ),
  ).toBeVisible();
  expect(recorded).toEqual(original);
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("reads saved video results even when the current model connection cannot be read", async () => {
  const recorded = run("succeeded");
  vi.mocked(videoRuns.connection).mockRejectedValue(Error("offline"));
  vi.mocked(videoRuns.list).mockResolvedValue([recorded]);
  vi.mocked(videoRuns.get).mockResolvedValue(recorded);
  render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  expect(
    await screen.findByLabelText("区域目标的真实采样标注视频"),
  ).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "已保存的运行结果仍可查看",
  );
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("restores failed runs as failures without substituting a previous successful video", async () => {
  const failed = run("failed");
  failed.error = { code: "model_protocol", message: "模型响应不完整" };
  vi.mocked(videoRuns.list).mockResolvedValue([failed]);
  vi.mocked(videoRuns.get).mockResolvedValue(failed);
  render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={vi.fn()}
    />,
  );
  expect(
    await screen.findByRole("heading", { name: "执行失败" }),
  ).toBeVisible();
  expect(screen.getByText("模型响应不完整", { exact: true })).toBeVisible();
  expect(
    screen.getByText(/本次分析未完成，没有生成可播放的标注视频/),
  ).toBeVisible();
  expect(screen.queryByLabelText("区域目标的真实采样标注视频")).toBeNull();
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("offers first-frame annotation for a video skill that has no existing regions", async () => {
  const row = saved();
  row.document.resources = [];
  const annotate = vi.fn();
  render(
    <AuthoringVideoRun
      saved={row}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={vi.fn()}
      onAnnotate={annotate}
    />,
  );
  await screen.findByText("rex-omni", { exact: true });
  upload();
  await screen.findByAltText(/本次上传视频/);
  fireEvent.click(screen.getByRole("button", { name: "为此视频标注场景" }));
  expect(annotate).toHaveBeenCalledWith(media, "test.mp4");
  expect(videoRuns.start).not.toHaveBeenCalled();
});

it("cancels a pending upload and releases only its own busy state on unmount", async () => {
  let resolve: ((value: UploadedVideo) => void) | undefined;
  vi.mocked(videoRuns.upload).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const busy = vi.fn();
  const ui = render(
    <AuthoringVideoRun
      saved={saved()}
      dirty={false}
      compilation={null}
      busy={false}
      onBusy={busy}
    />,
  );
  await screen.findByText("rex-omni", { exact: true });
  upload();
  expect(busy).toHaveBeenLastCalledWith(true);
  ui.unmount();
  expect(busy).toHaveBeenLastCalledWith(false);
  resolve?.(media);
  await waitFor(() => expect(videoRuns.start).not.toHaveBeenCalled());
});

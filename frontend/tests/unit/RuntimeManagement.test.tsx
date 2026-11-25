import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RuntimeManagement } from "../../src/components/authoring/RuntimeManagement";
import {
  runtimeManagement,
  type RuntimeCatalog,
} from "../../src/data/runtimeManagement";
import type { ImageRun } from "../../src/data/imageRuns";
import type { VideoRun } from "../../src/data/videoRuns";

vi.mock("../../src/data/runtimeManagement", async () => {
  const actual = await vi.importActual<
    typeof import("../../src/data/runtimeManagement")
  >("../../src/data/runtimeManagement");
  return {
    ...actual,
    runtimeManagement: {
      models: vi.fn(),
      catalog: vi.fn(),
      runs: vi.fn(),
      run: vi.fn(),
      videoRun: vi.fn(),
      savedSkillExists: vi.fn(),
    },
  };
});
afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/runs");
});
const models = {
  planner: {
    configured: true,
    model: "actual-planner",
    connection_checked: false as const,
    prompt_version: "prompt.6",
    message: "configured",
  },
  vision: {
    configured: true,
    model: "actual-vision",
    adapter: "rex_openai",
    endpoint: "http://localhost/v1",
    connection_checked: false,
    message: "configured",
  },
};
const catalog: RuntimeCatalog = {
  schema_version: "runtime-catalog.1",
  compiler_version: "image.5",
  read_only: true,
  models_called: false,
  boundary: "actual registry",
  business: [
    {
      capability_id: "target.detect",
      display_name: "目标检测",
      version: "1",
      category: "目标",
      description: "识别目标",
      orchestration_slot: "condition",
      media_requirements: ["image"],
      accepted_source_types: [],
      output_value_type: "entity_set",
      supported_image: true,
      supported_video: false,
      atoms: ["rex.ground@1.1"],
    },
    {
      capability_id: "attribute.color",
      display_name: "颜色复核",
      version: "1",
      category: "属性",
      description: "颜色",
      orchestration_slot: "condition",
      media_requirements: ["image"],
      accepted_source_types: ["entity_set"],
      output_value_type: "entity_set",
      supported_image: false,
      supported_video: false,
      atoms: [],
    },
  ],
  atoms: [
    {
      op_id: "rex.ground@1.1",
      display_name: "实际检测原子",
      description: "注册实现",
      execution_scope: "frame",
      input_types: {},
      output_type: "ObjectSet",
      implemented: true,
    },
  ],
};
const record: ImageRun = {
  run_id: "run_" + "1".repeat(32),
  skill_id: "skill_" + "2".repeat(32),
  display_name: "历史名称不可替换",
  revision: 2,
  created_at: "2026-10-26T03:00:00Z",
  status: "succeeded",
  model: models.vision,
  model_calls: 1,
  elapsed_ms: 1234,
  artifact: { document_hash: "a".repeat(64), plan_hash: "b".repeat(64) },
  media: {
    media_id: "media_" + "3".repeat(32),
    sha256: "c".repeat(64),
    pixel_image_sha256: "d".repeat(64),
    width: 10,
    height: 10,
    bytes: 10,
  },
  results: [
    {
      key: "o",
      name: "已保存的目标",
      result_kind: "entities",
      show_in_overview: true,
      render_node_id: "step_4",
      items: [{ label: "目标", bbox: [0, 0, 1, 1] }],
    },
  ],
  trace: [
    {
      node_id: "step_4",
      operator: "output.draw@1.0",
      status: "succeeded",
      elapsed_ms: 1,
      error: null,
    },
  ],
  model_responses: [],
  error: null,
};

it("describes dedicated logic, time, pattern and output editors without calling them unsupported atomic conditions", async () => {
  const entries = [
    {
      capability_id: "logic.group",
      display_name: "逻辑组合",
      orchestration_slot: "condition_operator",
      editor_entry: "条件与画布 · 逻辑组合",
    },
    {
      capability_id: "temporal.continuous",
      display_name: "持续满足",
      orchestration_slot: "time",
      editor_entry: "条件或分支 · 时间约束",
    },
    {
      capability_id: "temporal.sequence",
      display_name: "先后顺序",
      orchestration_slot: "pattern",
      editor_entry: "分支编排",
    },
    {
      capability_id: "output.business",
      display_name: "业务结果",
      orchestration_slot: "output",
      editor_entry: "判定与输出",
    },
  ];
  vi.mocked(runtimeManagement.catalog).mockResolvedValue({
    ...catalog,
    business: entries.map((entry) => ({
      ...catalog.business[0],
      ...entry,
      supported_image: false,
      supported_video: false,
      editor_note:
        "通过专用编辑区设置，不需要重复添加业务条件。具体组合以配置检查为准。",
    })),
  });
  render(<RuntimeManagement kind="capabilities" navigate={vi.fn()} />);
  for (const entry of entries) {
    const card = await screen.findByRole("article", {
      name: `能力：${entry.display_name}`,
      exact: true,
    });
    expect(
      within(card).getByText(entry.editor_entry, { exact: true }),
    ).toBeVisible();
    expect(within(card).queryByText(/尚未接入编译/)).toBeNull();
    expect(
      within(card).getByText("查看能力契约").closest("details"),
    ).not.toHaveAttribute("open");
    expect(within(card).queryByText(/具体组合以配置检查为准/)).toBeNull();
  }
  expect(
    screen.queryByRole("button", { name: /安装|启用|停用|删除能力/ }),
  ).toBeNull();
});

it("retains a dedicated editor's explicit unsupported-mode warning and gives search empty feedback", async () => {
  vi.mocked(runtimeManagement.catalog).mockResolvedValue({
    ...catalog,
    business: [
      {
        ...catalog.business[0],
        capability_id: "temporal.absence",
        display_name: "未发生观察",
        orchestration_slot: "pattern",
        editor_entry: "分支编排",
        editor_note: "尚不可新建此模式；原有配置可保留。",
        supported_image: false,
        supported_video: false,
      },
    ],
  });
  render(<RuntimeManagement kind="capabilities" navigate={vi.fn()} />);
  expect(
    await screen.findByText("尚不可新建此模式；原有配置可保留。"),
  ).toBeVisible();
  await userEvent.type(screen.getByLabelText("搜索能力"), "完全不存在的能力");
  expect(screen.getByRole("status")).toHaveTextContent("没有匹配的业务能力");
  await userEvent.click(
    screen.getByRole("button", { name: "执行能力", exact: true }),
  );
  expect(screen.getByRole("status")).toHaveTextContent("没有匹配的执行能力");
  await userEvent.clear(screen.getByLabelText("搜索能力"));
  expect(screen.getByRole("heading", { name: "实际检测原子" })).toBeVisible();
});

it("keeps model service configuration details folded and never turns configured into connected", async () => {
  vi.mocked(runtimeManagement.models).mockResolvedValue(models);
  render(<RuntimeManagement kind="models" navigate={vi.fn()} />);
  expect(
    await screen.findByRole("heading", {
      name: "模型服务",
      exact: true,
      level: 1,
    }),
  ).toBeVisible();
  expect(screen.getAllByText("已配置 · 连接未检查")).toHaveLength(2);
  for (const summary of screen.getAllByText("服务配置详情"))
    expect(summary.closest("details")).not.toHaveAttribute("open");
  expect(
    screen
      .getByRole("button", { name: "重新读取", exact: true })
      .closest("header"),
  ).toHaveClass("runtime-management-header");
  expect(
    screen.getByRole("button", { name: "模型接入", exact: true }),
  ).toHaveClass("active");
});

it("shows actual configured models without fake editing, connectivity or credential inputs", async () => {
  vi.mocked(runtimeManagement.models).mockResolvedValue(models);
  render(<RuntimeManagement kind="models" navigate={vi.fn()} />);
  expect(await screen.findByText(/actual-planner/)).toBeVisible();
  expect(screen.getByText(/actual-vision/)).toBeVisible();
  expect(screen.getByText(/已配置不代表连接成功/)).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /连接测试|保存模型/ }),
  ).not.toBeInTheDocument();
  expect(runtimeManagement.models).toHaveBeenCalledTimes(1);
});

it("reports server errors without populated substitute models and can explicitly reread", async () => {
  vi.mocked(runtimeManagement.models)
    .mockRejectedValueOnce(Error("无法读取当前配置"))
    .mockResolvedValueOnce(models);
  render(<RuntimeManagement kind="models" navigate={vi.fn()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "无法读取当前配置",
  );
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole("button", { name: "重新读取", exact: true }),
  );
  expect(await screen.findByText(/actual-planner/)).toBeVisible();
});

it("distinguishes registered capability from image support and searches actual atom contracts", async () => {
  vi.mocked(runtimeManagement.catalog).mockResolvedValue(catalog);
  render(<RuntimeManagement kind="capabilities" navigate={vi.fn()} />);
  expect(
    await screen.findByRole("heading", { name: "目标检测" }),
  ).toBeVisible();
  expect(screen.getByText(/图片：已注册，尚未接入编译/)).toBeVisible();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  await userEvent.type(screen.getByLabelText("搜索能力"), "颜色");
  expect(
    screen.queryByRole("heading", { name: "目标检测" }),
  ).not.toBeInTheDocument();
  await userEvent.clear(screen.getByLabelText("搜索能力"));
  await userEvent.click(
    screen.getByRole("button", { name: "执行能力", exact: true }),
  );
  expect(screen.getByRole("heading", { name: "实际检测原子" })).toBeVisible();
});

it("never advertises video-only capabilities as image support", async () => {
  vi.mocked(runtimeManagement.catalog).mockResolvedValue({
    ...catalog,
    business: [
      {
        ...catalog.business[0],
        display_name: "视频时序",
        media_requirements: ["video"],
        supported_image: false,
        supported_video: true,
      },
    ],
  });
  render(<RuntimeManagement kind="capabilities" navigate={vi.fn()} />);
  expect(
    await screen.findByText(/图片：不适用；视频：已接入编译/),
  ).toBeVisible();
  expect(screen.getByText(/已接入不代表所有参数和组合都支持/)).toBeVisible();
});

it("switches to real video history explicitly and links to its video detail", async () => {
  vi.mocked(runtimeManagement.runs).mockImplementation(
    async (_signal, media) =>
      media === "video"
        ? [{ ...record, media_kind: "video", display_name: "真实视频历史" }]
        : [],
  );
  const navigate = vi.fn();
  render(<RuntimeManagement kind="runs" navigate={navigate} />);
  await screen.findByRole("heading", { name: "尚无真实运行记录" });
  await userEvent.selectOptions(screen.getByLabelText("运行媒体"), "video");
  expect(
    await screen.findByRole("heading", { name: "真实视频历史" }),
  ).toBeVisible();
  expect(runtimeManagement.runs).toHaveBeenLastCalledWith(
    expect.any(AbortSignal),
    "video",
  );
  expect(screen.getByText(/最近100条视频运行/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "查看结果与证据" }));
  expect(navigate).toHaveBeenLastCalledWith(
    `/runs/${record.run_id}?media=video`,
  );
  expect(runtimeManagement.run).not.toHaveBeenCalled();
  expect(runtimeManagement.videoRun).not.toHaveBeenCalled();
});

it("reads video snapshots, original timestamps and rendered video without image lookup or inference", async () => {
  const video: VideoRun = {
    ...record,
    media_kind: "video",
    media: {
      video_id: "video_" + "5".repeat(32),
      sha256: "c".repeat(64),
      width: 100,
      height: 80,
      fps: 25,
      frame_count: 50,
      duration: 2,
      bytes: 100,
      preview_frame_index: 0,
      preview_image: {
        media_id: "media_" + "6".repeat(32),
        sha256: "d".repeat(64),
        pixel_image_sha256: "e".repeat(64),
        width: 100,
        height: 80,
      },
    },
    sampling: {
      source_fps: 25,
      source_duration: 2,
      requested_fps: 1,
      effective_sample_fps: 1,
      requested_end_seconds: 2,
      maximum_frames: 2,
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
    results: [{ ...record.results[0], artifact_kind: "video" }],
  };
  vi.mocked(runtimeManagement.videoRun).mockResolvedValue(video);
  vi.mocked(runtimeManagement.savedSkillExists).mockResolvedValue(false);
  window.history.replaceState(null, "", `/runs/${record.run_id}?media=video`);
  const navigate = vi.fn();
  render(
    <RuntimeManagement kind="runs" runId={record.run_id} navigate={navigate} />,
  );
  expect(
    await screen.findByRole("heading", { name: record.display_name }),
  ).toBeVisible();
  const player = screen.getByLabelText("已保存的目标的真实采样标注视频");
  expect(player).toHaveAttribute(
    "poster",
    `/api/authoring/video-runs/${record.run_id}/posters/step_4`,
  );
  expect(player.querySelector("source")).toHaveAttribute(
    "src",
    `/api/authoring/video-runs/${record.run_id}/artifacts/step_4`,
  );
  expect(await screen.findByText(/对应技能当前不存在/)).toBeVisible();
  await userEvent.click(screen.getByText("查看视频输入、采样时间与原始响应"));
  expect(screen.getByText("第25帧 · 1.000秒")).toBeVisible();
  expect(screen.getByAltText("历史运行保存的实际视频首帧")).toHaveAttribute(
    "src",
    `/api/authoring/video-media/${video.media.video_id}/preview`,
  );
  expect(runtimeManagement.run).not.toHaveBeenCalled();
  expect(runtimeManagement.runs).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "返回运行记录" }));
  expect(navigate).toHaveBeenLastCalledWith("/runs?media=video");
});

it("does not replace a failed video detail read with image data", async () => {
  vi.mocked(runtimeManagement.videoRun).mockRejectedValue(
    Error("视频记录无法读取"),
  );
  window.history.replaceState(null, "", `/runs/${record.run_id}?media=video`);
  render(
    <RuntimeManagement kind="runs" runId={record.run_id} navigate={vi.fn()} />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "视频记录无法读取",
  );
  expect(runtimeManagement.run).not.toHaveBeenCalled();
  expect(screen.queryByRole("video")).not.toBeInTheDocument();
});

it("intersects history name and status without replacing snapshot metadata", async () => {
  vi.mocked(runtimeManagement.runs).mockResolvedValue([
    record,
    {
      ...record,
      run_id: "run_" + "4".repeat(32),
      display_name: "失败任务",
      revision: 9,
      status: "failed",
    },
  ]);
  const navigate = vi.fn();
  render(<RuntimeManagement kind="runs" navigate={navigate} />);
  expect(
    await screen.findByRole("heading", { name: "历史名称不可替换" }),
  ).toBeVisible();
  await userEvent.type(screen.getByLabelText("搜索运行"), "历史");
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "运行状态" }),
    "failed",
  );
  expect(screen.getByText("没有匹配的运行记录。")).toBeVisible();
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "运行状态" }),
    "succeeded",
  );
  await userEvent.click(screen.getByRole("button", { name: "查看结果与证据" }));
  expect(navigate).toHaveBeenCalledWith(`/runs/${record.run_id}`);
});

it("empty history remains empty and never seeds examples", async () => {
  vi.mocked(runtimeManagement.runs).mockResolvedValue([]);
  render(<RuntimeManagement kind="runs" navigate={vi.fn()} />);
  expect(
    await screen.findByRole("heading", { name: "尚无真实运行记录" }),
  ).toBeVisible();
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
});

it("keeps immutable run and annotation visible when source skill is missing", async () => {
  vi.mocked(runtimeManagement.run).mockResolvedValue(record);
  vi.mocked(runtimeManagement.savedSkillExists).mockResolvedValue(false);
  render(
    <RuntimeManagement kind="runs" runId={record.run_id} navigate={vi.fn()} />,
  );
  expect(
    await screen.findByRole("heading", { name: "历史名称不可替换" }),
  ).toBeVisible();
  expect(await screen.findByText(/对应技能当前不存在/)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "打开当前技能" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("img", { name: "已保存的目标的真实业务输出标注" }),
  ).toHaveAttribute(
    "src",
    `/api/authoring/image-runs/${record.run_id}/annotations/step_4`,
  );
  expect(runtimeManagement.runs).not.toHaveBeenCalled();
});

it("skill lookup outage does not erase historical outputs or claim deletion", async () => {
  vi.mocked(runtimeManagement.run).mockResolvedValue(record);
  vi.mocked(runtimeManagement.savedSkillExists).mockRejectedValue(
    Error("server unavailable"),
  );
  render(
    <RuntimeManagement kind="runs" runId={record.run_id} navigate={vi.fn()} />,
  );
  expect(await screen.findByText(/当前技能状态暂时无法确认/)).toBeVisible();
  expect(screen.queryByText(/对应技能当前不存在/)).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "已保存的目标" })).toBeVisible();
});

it.each([undefined, "该组合结果无法确定逐目标告警归属，仅显示已确认的结果区域。"])("shows a recorded image annotation explanation only when provided (%s)", async (note) => {
  const row = structuredClone(record);
  if (note !== undefined) row.results[0].annotation_note = note;
  const before = structuredClone(row);
  vi.mocked(runtimeManagement.run).mockResolvedValue(row);
  vi.mocked(runtimeManagement.savedSkillExists).mockResolvedValue(true);
  render(<RuntimeManagement kind="runs" runId={row.run_id} navigate={vi.fn()} />);
  const title = await screen.findByRole("heading", { name: "已保存的目标", exact: true });
  if (note) {
    expect(screen.getByText(note)).toBeVisible();
    expect(title.nextElementSibling).toHaveTextContent(note);
  } else {
    expect(screen.queryByText("该组合结果无法确定逐目标告警归属，仅显示已确认的结果区域。")).toBeNull();
    expect(title.nextElementSibling).toHaveTextContent("本次输出1条目标记录");
  }
  expect(row).toEqual(before);
});

it("does not show a previous page's failed or late response after a new selection", async () => {
  let resolve: (value: typeof models) => void = () => {};
  vi.mocked(runtimeManagement.models)
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValueOnce({
      ...models,
      planner: { ...models.planner, model: "latest-planner" },
    });
  vi.mocked(runtimeManagement.runs).mockResolvedValue([]);
  const { rerender } = render(
    <RuntimeManagement kind="models" navigate={vi.fn()} />,
  );
  rerender(<RuntimeManagement kind="runs" navigate={vi.fn()} />);
  await screen.findByRole("heading", { name: "尚无真实运行记录" });
  rerender(<RuntimeManagement kind="models" navigate={vi.fn()} />);
  expect(await screen.findByText(/latest-planner/)).toBeVisible();
  resolve(models);
  await waitFor(() =>
    expect(screen.queryByText(/actual-planner/)).not.toBeInTheDocument(),
  );
});

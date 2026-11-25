import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecordedRunResults } from "../../src/components/authoring/RecordedRunResults";
import {
  processEvidence,
  type ProcessEvidence,
  type ProcessRender,
  type ProcessStage,
} from "../../src/data/processEvidence";

vi.mock("../../src/data/processEvidence", async (original) => ({
  ...(await original<typeof import("../../src/data/processEvidence")>()),
  processEvidence: { get: vi.fn(), render: vi.fn() },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const media = (runId = "run-a", stageId = "stage_0"): ProcessRender => ({
  status: "ready",
  stage_id: stageId,
  artifact_kind: "video",
  artifact_url: `/api/authoring/video-runs/${runId}/process-evidence/${stageId}/media`,
  poster_url: `/api/authoring/video-runs/${runId}/process-evidence/${stageId}/poster`,
  artifact_sha256: "a".repeat(64),
  artifact_bytes: 1000,
  process_only: true,
  models_called: false,
  message: "已保存的过程标注。",
});
const stage = (extra: Partial<ProcessStage> = {}): ProcessStage => ({
  stage_id: "stage_0",
  source_ref: "condition:detect",
  name: "检测车辆",
  stage_type: "condition",
  role: "support",
  value_type: "ObjectSet",
  result_kind: "entities",
  status: "recorded",
  record_count: 221,
  summary: "目标观察记录221条，不代表跨帧去重后的目标数量。",
  items: [
    {
      id: "observed",
      label: "车辆",
      frame_index: 0,
      timestamp: 0,
      bbox: [0.1, 0.2, 0.4, 0.7],
    },
  ],
  items_complete: false,
  renderable: true,
  message: null,
  render: null,
  ...extra,
});
const manifest = (stages = [stage()]): ProcessEvidence => ({
  schema_version: "process-evidence.1",
  status: "available",
  message: "过程证据用于核对。",
  stages,
});
const show = (runId = "run-a") => (
  <RecordedRunResults runId={runId} mediaKind="video">
    <p>最终保存结果：0事件</p>
  </RecordedRunResults>
);

it("keeps final results as default, generates only by explicit click, and displays one chosen recorded stage", async () => {
  const data = manifest([
    stage(),
    stage({
      stage_id: "stage_1",
      name: "建立车辆轨迹",
      source_ref: "condition:track",
      value_type: "TrackSet",
      result_kind: "tracks",
      summary: "轨迹52条。",
      record_count: 52,
      render: media("run-a", "stage_1"),
    }),
    stage({
      stage_id: "stage_2",
      name: "方向判断",
      value_type: "ConditionSet",
      result_kind: "decision",
      role: "predicate",
      renderable: false,
      record_count: 2,
      items_complete: true,
      items: [
        { key: "track1", timestamp: 1, value: true },
        { key: "track2", timestamp: 1, value: false },
      ],
      summary: "判断记录2条：满足1条，未满足1条。",
      branch_time: {
        mode: "continuous",
        identity_scope: "track",
        duration_seconds: 1,
      },
    }),
  ]);
  vi.mocked(processEvidence.get).mockImplementation(async () =>
    structuredClone(data),
  );
  vi.mocked(processEvidence.render).mockImplementation(async () => {
    data.stages[0].render = media();
    return media();
  });
  const before = structuredClone(data);
  render(show());
  expect(screen.getByText("最终保存结果：0事件")).toBeVisible();
  expect(processEvidence.get).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "识别过程", exact: true }),
  );
  await screen.findByRole("combobox", { name: "选择识别步骤" });
  expect(screen.queryByText("最终保存结果：0事件")).toBeNull();
  expect(screen.getByText(/目标观察记录221条/)).toBeVisible();
  expect(screen.getByText(/当前展示1条预览记录，本步骤共221条/)).toBeVisible();
  expect(processEvidence.render).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", {
      name: "生成本步骤标注（不重新检测）",
      exact: true,
    }),
  );
  await screen.findByLabelText("检测车辆的过程标注视频");
  expect(processEvidence.render).toHaveBeenCalledTimes(1);
  expect(processEvidence.render).toHaveBeenCalledWith(
    "video",
    "run-a",
    "stage_0",
    expect.any(AbortSignal),
  );
  fireEvent.change(screen.getByLabelText("选择识别步骤"), {
    target: { value: "stage_1" },
  });
  expect(screen.queryByLabelText("检测车辆的过程标注视频")).toBeNull();
  expect(screen.getByLabelText("建立车辆轨迹的过程标注视频")).toBeVisible();
  expect(document.querySelectorAll("video")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("选择识别步骤"), {
    target: { value: "stage_2" },
  });
  expect(document.querySelectorAll("video")).toHaveLength(0);
  expect(screen.getByText(/所在分支要求：同一条轨迹连续满足1秒/)).toBeVisible();
  const table = screen.getByRole("table", { name: "方向判断 · 判断记录" });
  expect(
    within(table).getByRole("cell", { name: "满足", exact: true }),
  ).toBeVisible();
  expect(
    within(table).getByRole("cell", { name: "不满足", exact: true }),
  ).toBeVisible();
  expect(processEvidence.render).toHaveBeenCalledTimes(1);
  expect(data.stages.slice(1)).toEqual(before.stages.slice(1));
  fireEvent.click(
    screen.getByRole("button", { name: "最终判断", exact: true }),
  );
  expect(screen.getByText("最终保存结果：0事件")).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
});

it("explains legacy missing snapshots without inference and preserves the final view", async () => {
  vi.mocked(processEvidence.get).mockResolvedValue({
    schema_version: "process-evidence.1",
    status: "unavailable",
    message: "此历史记录未保存过程证据。",
    stages: [],
  });
  render(show());
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  expect(
    await screen.findByText(/此记录未保存识别过程；可查看最终判断/),
  ).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button", { name: /生成本步骤/ })).toBeNull();
  expect(processEvidence.render).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("最终判断", { exact: true }));
  expect(screen.getByText("最终保存结果：0事件")).toBeVisible();
});

it("isolates process read and render errors and requires explicit retries", async () => {
  vi.mocked(processEvidence.get)
    .mockRejectedValueOnce(Error("读取中断"))
    .mockResolvedValue(manifest());
  vi.mocked(processEvidence.render).mockRejectedValue(
    Error("标注缓存暂时不可用"),
  );
  render(show());
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  await screen.findByRole("alert");
  expect(processEvidence.get).toHaveBeenCalledTimes(1);
  fireEvent.click(
    screen.getByRole("button", { name: "重新读取识别过程", exact: true }),
  );
  await screen.findByLabelText("选择识别步骤");
  fireEvent.click(
    screen.getByRole("button", {
      name: "生成本步骤标注（不重新检测）",
      exact: true,
    }),
  );
  expect(await screen.findByText(/标注缓存暂时不可用/)).toBeVisible();
  expect(processEvidence.render).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("table")).toBeVisible();
  fireEvent.click(screen.getByText("最终判断", { exact: true }));
  expect(screen.getByText("最终保存结果：0事件")).toBeVisible();
});

it("discards late reads and render completions after changing run identity", async () => {
  let resolveRead!: (value: ProcessEvidence) => void;
  let resolveRender!: (value: ProcessRender) => void;
  vi.mocked(processEvidence.get)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    )
    .mockResolvedValue(manifest([stage({ name: "新运行检测" })]));
  const view = render(show());
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  view.rerender(show("run-b"));
  expect(screen.getByText("最终保存结果：0事件")).toBeVisible();
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  await screen.findByRole("heading", { name: "新运行检测" });
  await act(async () => {
    resolveRead(manifest([stage({ name: "过期运行检测" })]));
  });
  expect(screen.queryByText("过期运行检测")).toBeNull();
  vi.mocked(processEvidence.render).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveRender = resolve;
      }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "生成本步骤标注（不重新检测）",
      exact: true,
    }),
  );
  const signal = vi.mocked(processEvidence.render).mock.calls[0][3]!;
  view.rerender(show("run-c"));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    resolveRender(media("run-b"));
  });
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  await screen.findByLabelText("选择识别步骤");
  expect(screen.queryByRole("video")).toBeNull();
  expect(document.querySelectorAll("video")).toHaveLength(0);
  expect(
    screen.getByRole("button", {
      name: "生成本步骤标注（不重新检测）",
      exact: true,
    }),
  ).toBeEnabled();
});

it("never claims a partial summary preview is a final event", async () => {
  vi.mocked(processEvidence.get).mockResolvedValue(
    manifest([
      stage({
        name: "窗口观察",
        status: "summary_only",
        renderable: false,
        record_count: 6000,
        result_kind: "decision",
        items: [{ value: true, timestamp: 1 }],
        branch_time: {
          mode: "ratio",
          identity_scope: "region",
          observation_window_seconds: 10,
          required_ratio: 0.5,
        },
      }),
    ]),
  );
  render(show());
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  await screen.findByRole("heading", { name: "窗口观察" });
  expect(screen.getByText(/同一块区域在10秒内至少50%的时间满足/)).toBeVisible();
  expect(screen.getByText(/当前展示1条预览记录，本步骤共6000条/)).toBeVisible();
  expect(
    screen.getByRole("table", { name: "窗口观察（预览） · 判断记录" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: /生成本步骤/ })).toBeNull();
  expect(processEvidence.render).not.toHaveBeenCalled();
});

it("shows a complete empty event stage as this step's zero rather than a whole-pipeline detection failure", async () => {
  vi.mocked(processEvidence.get).mockResolvedValue(
    manifest([
      stage({
        name: "区域事件",
        value_type: "EventSet",
        result_kind: "events",
        items_complete: true,
        record_count: 0,
        items: [],
        renderable: false,
        summary: "事件0条。",
      }),
    ]),
  );
  render(show());
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  expect(await screen.findByText(/本步骤没有事件记录（0条）/)).toBeVisible();
  expect(screen.queryByText(/未检出/)).toBeNull();
  expect(processEvidence.render).not.toHaveBeenCalled();
});

it("does not use a render response bound to another stage or run", async () => {
  vi.mocked(processEvidence.get).mockResolvedValue(manifest());
  vi.mocked(processEvidence.render).mockResolvedValue(media("different-run"));
  render(show());
  fireEvent.click(screen.getByText("识别过程", { exact: true }));
  await screen.findByLabelText("选择识别步骤");
  fireEvent.click(
    screen.getByRole("button", {
      name: "生成本步骤标注（不重新检测）",
      exact: true,
    }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "步骤标注响应无法确认，未采用",
  );
  expect(document.querySelectorAll("video")).toHaveLength(0);
  expect(processEvidence.render).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("最终判断", { exact: true }));
  expect(screen.getByText("最终保存结果：0事件")).toBeVisible();
});

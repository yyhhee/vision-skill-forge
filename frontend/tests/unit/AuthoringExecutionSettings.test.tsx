import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  AuthoringExecutionSettings,
  defaultExecutionSettings,
} from "../../src/components/authoring/AuthoringExecutionSettings";
import type { AuthoringDraft } from "../../src/data/authoringApi";

afterEach(cleanup);
const draft = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "零件检查",
  description: "",
  media_requirement: "image",
  source_type: "manual",
  resources: [],
  scene_profiles: [],
  patterns: [],
  final_decision: null,
  results: [],
  pending_decisions: [],
  trigger_policy: {},
  branches: [
    {
      key: "b",
      name: "外观",
      media_type: "image",
      logic: "OR",
      required_count: null,
      time: { mode: "immediate" },
      conditions: [
        {
          key: "a",
          name: "螺栓",
          operator: "ATOM",
          capability_id: "target.detect",
          parameters: { targets: ["bolt"] },
          negated: false,
          children: [],
          required_count: null,
        },
        {
          key: "c",
          name: "锈蚀",
          operator: "ATOM",
          capability_id: "target.detect",
          parameters: { targets: ["rusted bolt"], phrases: "rusted bolt" },
          negated: false,
          children: [],
          required_count: null,
        },
      ],
    },
  ],
});

it("reads defaults without changing a loaded skill and saves only explicit settings edits", () => {
  const doc = draft(),
    before = structuredClone(doc),
    edit = vi.fn((change: (d: AuthoringDraft) => void) => change(doc));
  render(<AuthoringExecutionSettings document={doc} edit={edit} />);
  expect(
    screen.getByRole("spinbutton", { name: "图像清晰度（像素）" }),
  ).toHaveValue(1280);
  expect(screen.queryByText("视频检测上限", { exact: true })).toBeNull();
  expect(edit).not.toHaveBeenCalled();
  fireEvent.change(
    screen.getByRole("spinbutton", { name: "图像清晰度（像素）" }),
    { target: { value: "1920" } },
  );
  expect(doc.execution_settings).toEqual({
    ...defaultExecutionSettings,
    max_side: 1920,
  });
  expect(doc.branches).toEqual(before.branches);
});

it("changes the shared prompt without rewriting targets and can explicitly restore default", () => {
  const doc = draft(),
    branches = structuredClone(doc.branches),
    edit = (change: (d: AuthoringDraft) => void) => change(doc);
  const ui = render(<AuthoringExecutionSettings document={doc} edit={edit} />);
  fireEvent.click(screen.getByText("高级设置", { exact: true }));
  fireEvent.click(screen.getByText("检测提示词", { exact: true }));
  expect(screen.getByLabelText("当前检测目标短语")).toHaveValue(
    "Detect bolt, rusted bolt",
  );
  fireEvent.change(screen.getByLabelText("自定义检测提示词（留空使用默认）"), {
    target: { value: "Detect rusted bolt, bolt" },
  });
  expect(doc.execution_settings?.prompt_override).toBe(
    "Detect rusted bolt, bolt",
  );
  expect(doc.branches).toEqual(branches);
  ui.rerender(<AuthoringExecutionSettings document={doc} edit={edit} />);
  fireEvent.click(screen.getByRole("button", { name: "恢复默认检测提示词" }));
  expect(doc.execution_settings?.prompt_override).toBeNull();
  expect(doc.branches).toEqual(branches);
});

it("uses percent UI for tile coverage and keeps dedup settings separate when slicing is disabled", () => {
  const doc = draft(),
    edit = (change: (d: AuthoringDraft) => void) => change(doc);
  const ui = render(<AuthoringExecutionSettings document={doc} edit={edit} />);
  fireEvent.click(screen.getByText("高级设置", { exact: true }));
  fireEvent.click(screen.getByText("查看小目标（切片）", { exact: true }));
  expect(screen.getByLabelText("切片宽度（像素）")).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "启用切片增强" }));
  ui.rerender(<AuthoringExecutionSettings document={doc} edit={edit} />);
  expect(screen.getByLabelText("切片宽度（像素）")).toBeEnabled();
  fireEvent.change(screen.getByLabelText("横向覆盖（%）"), {
    target: { value: "30" },
  });
  fireEvent.change(screen.getByLabelText("框去重方式"), {
    target: { value: "ios" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "启用切片增强" }));
  expect(doc.execution_settings?.tile_enabled).toBe(false);
  expect(doc.execution_settings?.overlap_x).toBe(0.3);
  expect(doc.execution_settings?.dedup_metric).toBe("ios");
});

it("exposes bounded sampling for video and preserves every other setting", () => {
  const doc = draft();
  doc.media_requirement = "video";
  doc.execution_settings = {
    ...defaultExecutionSettings,
    prompt_override: "Detect bolt",
    tile_enabled: true,
  };
  const before = structuredClone(doc.execution_settings),
    edit = (change: (d: AuthoringDraft) => void) => change(doc);
  render(<AuthoringExecutionSettings document={doc} edit={edit} />);
  fireEvent.change(screen.getByLabelText("每秒检测几帧"), {
    target: { value: "2" },
  });
  expect(doc.execution_settings).toEqual({ ...before, sample_fps: 2 });
  expect(screen.getByLabelText("本次最多检测多久（秒）")).toHaveAttribute(
    "max",
    "120",
  );
  expect(screen.getByLabelText("最多检测帧数")).toHaveAttribute("max", "300");
});

it("keeps the first screen focused on common controls and opens advanced controls without editing the draft", () => {
  const doc = draft(),
    before = structuredClone(doc),
    edit = vi.fn();
  render(<AuthoringExecutionSettings document={doc} edit={edit} />);
  expect(
    screen.getByRole("heading", { name: "检测设置", exact: true }),
  ).toBeVisible();
  const advancedSummary = screen.getByText("高级设置", { exact: true });
  const advanced = advancedSummary.closest("details")!;
  expect(advanced).not.toHaveAttribute("open");
  expect(
    screen.getByRole("spinbutton", { name: "图像清晰度（像素）" }),
  ).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "启用切片增强" })).not.toBeVisible();
  fireEvent.click(advancedSummary);
  expect(advanced).toHaveAttribute("open");
  fireEvent.click(screen.getByText("查看小目标（切片）", { exact: true }));
  expect(screen.getByRole("checkbox", { name: "启用切片增强" })).toBeVisible();
  expect(edit).not.toHaveBeenCalled();
  expect(doc).toEqual(before);
});

it("shows loaded custom settings in the summary even while advanced settings are closed", () => {
  const doc = draft();
  doc.media_requirement = "video";
  doc.execution_settings = {
    ...defaultExecutionSettings,
    max_side: 1536,
    sample_fps: 2.5,
    max_video_seconds: 12,
    max_frames: 25,
    tile_enabled: true,
    tile_width: 512,
    tile_height: 384,
    overlap_x: 0.3,
    overlap_y: 0.4,
    include_full_frame: false,
    dedup_metric: "ios",
    dedup_threshold: 0.6,
    dedup_keep: "first",
    prompt_override: "Detect rusted bolt, bolt",
  };
  const before = structuredClone(doc),
    edit = vi.fn();
  const ui = render(<AuthoringExecutionSettings document={doc} edit={edit} />);
  expect(screen.getByLabelText("当前检测设置")).toHaveTextContent(
    "清晰度 1536 像素",
  );
  expect(screen.getByLabelText("当前检测设置")).toHaveTextContent(
    "每秒 2.5 帧，最多 12 秒",
  );
  expect(screen.getByLabelText("当前检测设置")).toHaveTextContent(
    "已开启小目标增强，已自定义检测词",
  );
  expect(
    screen.getByText("高级设置", { exact: true }).closest("details"),
  ).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText("高级设置", { exact: true }));
  expect(screen.getByLabelText("切片宽度（像素）")).toHaveValue(512);
  expect(screen.getByLabelText("切片高度（像素）")).toHaveValue(384);
  expect(screen.getByLabelText("横向覆盖（%）")).toHaveValue(30);
  expect(screen.getByLabelText("纵向覆盖（%）")).toHaveValue(40);
  expect(screen.getByLabelText("同时保留整图检测")).not.toBeChecked();
  fireEvent.click(screen.getByText("重复框处理", { exact: true }));
  expect(screen.getByLabelText("框去重方式")).toHaveValue("ios");
  expect(screen.getByLabelText("去重阈值（0–1）")).toHaveValue(0.6);
  expect(screen.getByLabelText("重复框保留方式")).toHaveValue("first");
  fireEvent.click(screen.getByText("检测提示词", { exact: true }));
  expect(screen.getByLabelText("自定义检测提示词（留空使用默认）")).toHaveValue(
    "Detect rusted bolt, bolt",
  );
  fireEvent.click(screen.getByText("视频检测上限", { exact: true }));
  expect(screen.getByLabelText("最多检测帧数")).toHaveValue(25);
  fireEvent.click(screen.getByText("高级设置", { exact: true }));
  ui.rerender(
    <AuthoringExecutionSettings
      document={JSON.parse(JSON.stringify(doc))}
      edit={edit}
    />,
  );
  expect(edit).not.toHaveBeenCalled();
  expect(doc).toEqual(before);
});

it("checks the actual compiled prompt explicitly and removes its preview when the parent invalidates compilation", () => {
  const doc = draft(),
    edit = vi.fn(),
    check = vi.fn();
  const compilation = {
    status: "compiled",
    artifact: {
      spec: {
        nodes: [
          {
            op: "rex.ground@1.0",
            params: { targets: [{ phrases: ["bolt", "rusted bolt"] }] },
          },
        ],
      },
    },
  } as unknown as import("../../src/data/authoringApi").AuthoringCompilation;
  const ui = render(
    <AuthoringExecutionSettings
      document={doc}
      edit={edit}
      onCheck={check}
      compilation={compilation}
    />,
  );
  fireEvent.click(screen.getByText("高级设置", { exact: true }));
  fireEvent.click(screen.getByText("检测提示词", { exact: true }));
  expect(screen.getByLabelText("实际模型完整输入（已检查）")).toHaveValue(
    "Detect bolt, rusted bolt. Output the bounding box coordinates in [x0, y0, x1, y1] format.",
  );
  fireEvent.click(screen.getByRole("button", { name: "检查并查看实际提示词" }));
  expect(check).toHaveBeenCalledOnce();
  expect(edit).not.toHaveBeenCalled();
  ui.rerender(
    <AuthoringExecutionSettings
      document={doc}
      edit={edit}
      onCheck={check}
      compilation={null}
    />,
  );
  expect(screen.queryByLabelText("实际模型完整输入（已检查）")).toBeNull();
});

it("keeps repetition control optional and preserves an explicit value through JSON save and reload", () => {
  const doc = draft(),
    before = structuredClone(doc),
    edit = vi.fn((change: (d: AuthoringDraft) => void) => change(doc));
  const ui = render(<AuthoringExecutionSettings document={doc} edit={edit} />);
  const control = screen.getByLabelText("防重复强度（1–2）");
  expect(control).toHaveValue(1.05);
  expect(control).not.toBeVisible();
  expect(edit).not.toHaveBeenCalled();
  expect(doc).toEqual(before);

  fireEvent.click(screen.getByText("高级设置", { exact: true }));
  fireEvent.click(screen.getByText("防止重复输出", { exact: true }));
  expect(control).toBeVisible();
  expect(control).toHaveAttribute("min", "1");
  expect(control).toHaveAttribute("max", "2");
  expect(control).toHaveAttribute("step", "0.05");
  expect(control).toHaveAccessibleDescription(/可能影响检出，需要重新验证/);
  expect(edit).not.toHaveBeenCalled();
  fireEvent.change(control, { target: { value: "1.15" } });
  expect(edit).toHaveBeenCalledOnce();
  expect(doc.execution_settings).toEqual({
    ...defaultExecutionSettings,
    repetition_penalty: 1.15,
  });
  expect(doc.branches).toEqual(before.branches);
  const reloaded: AuthoringDraft = JSON.parse(JSON.stringify(doc));
  ui.unmount();

  const reloadEdit = vi.fn();
  render(<AuthoringExecutionSettings document={reloaded} edit={reloadEdit} />);
  expect(screen.getByLabelText("当前检测设置")).toHaveTextContent(
    "防重复强度 1.15",
  );
  expect(screen.getByLabelText("防重复强度（1–2）")).toHaveValue(1.15);
  expect(screen.getByLabelText("防重复强度（1–2）")).not.toBeVisible();
  expect(reloadEdit).not.toHaveBeenCalled();
  expect(reloaded).toEqual(doc);
});

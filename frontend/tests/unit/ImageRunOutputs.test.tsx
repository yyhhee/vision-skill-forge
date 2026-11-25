import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImageRunOutputs } from "../../src/components/authoring/ImageRunOutputs";
import { processEvidence } from "../../src/data/processEvidence";
import type { ImageRun } from "../../src/data/imageRuns";
vi.mock("../../src/data/processEvidence", async (original) => ({
  ...(await original<typeof import("../../src/data/processEvidence")>()),
  processEvidence: { get: vi.fn(), render: vi.fn() },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const record = (): ImageRun => ({
  run_id: "run-image",
  skill_id: "skill",
  display_name: "图像检查",
  revision: 1,
  created_at: "2026-11-05T00:00:00Z",
  status: "succeeded",
  media: {
    media_id: "image",
    sha256: "sha",
    pixel_image_sha256: "pixel",
    width: 100,
    height: 80,
    bytes: 100,
  },
  model: {
    configured: true,
    adapter: "rex",
    model: "rex",
    endpoint: "http://127.0.0.1:8000/v1",
    connection_checked: false,
    message: "",
  },
  model_calls: 1,
  elapsed_ms: 10,
  artifact: { document_hash: "d", plan_hash: "p" },
  trace: [],
  model_responses: [],
  error: null,
  results: [
    {
      key: "filtered",
      name: "筛选后的目标",
      result_kind: "entities",
      show_in_overview: true,
      render_node_id: null,
      items: [],
    },
    {
      key: "event",
      name: "详细事件",
      result_kind: "events",
      show_in_overview: false,
      render_node_id: null,
      items: [
        {
          label: "异常",
          start_time: 0,
          end_time: 1,
          metadata: { trigger_time: 0.5 },
        },
      ],
    },
  ],
});

it("shows filtered zero as output records, exposes hidden saved image outputs and keeps event fields typed", () => {
  const input = record(),
    before = structuredClone(input);
  render(<ImageRunOutputs record={input} />);
  expect(screen.getByText(/本次输出0条目标记录/)).toBeVisible();
  expect(screen.queryByText(/未检出所选目标/)).toBeNull();
  expect(processEvidence.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("其他已保存输出（1）", { exact: true }));
  const table = screen.getByRole("table", { name: "详细事件 · 事件记录" });
  expect(
    within(table).getByRole("cell", { name: "0.500", exact: true }),
  ).toBeVisible();
  expect(screen.queryByText(/undefined/)).toBeNull();
  expect(input).toEqual(before);
});

it("keeps target rows inspectable when the saved annotation image cannot load", () => {
  const input = record();
  input.results = [
    {
      ...input.results[0],
      render_node_id: "draw",
      items: [
        {
          id: "object",
          label: "车辆",
          bbox: [0.1, 0.2, 0.3, 0.6],
          frame_index: 0,
          timestamp: 0,
        },
      ],
    },
  ];
  render(<ImageRunOutputs record={input} />);
  fireEvent.error(
    screen.getByRole("img", { name: "筛选后的目标的真实业务输出标注" }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("结果记录仍可查看");
  expect(
    screen.getByRole("table", { name: "筛选后的目标 · 目标记录" }),
  ).toBeVisible();
  expect(
    screen.getByRole("cell", { name: "[0.1, 0.2, 0.3, 0.6]", exact: true }),
  ).toBeVisible();
  expect(processEvidence.get).not.toHaveBeenCalled();
});

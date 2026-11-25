import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { RuntimeResultTable } from "../../src/components/authoring/RuntimeResultTable";

afterEach(cleanup);

it("shows image counts without video-only time columns", () => {
  render(
    <RuntimeResultTable
      mediaKind="image"
      result={{
        name: "区域计数",
        result_kind: "scalar",
        items: [{ timestamp: 0, region_name: "区域一", value: 2 }],
      }}
    />,
  );
  expect(
    screen.queryByRole("columnheader", { name: "视频时间（秒）" }),
  ).toBeNull();
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "区域一",
    "2",
  ]);
  expect(screen.queryByText(/时间来自原视频/)).toBeNull();
});

it("distinguishes recorded qualification, trigger and end times, with legacy start time only as trigger fallback", () => {
  render(
    <RuntimeResultTable
      result={{
        name: "区域告警",
        result_kind: "events",
        items: [
          {
            label: "车辆停留",
            start_time: 1,
            end_time: 3.2,
            metadata: { qualification_start_time: 0, trigger_time: 1.7 },
          },
          { start_time: 4, end_time: 6 },
          {
            start_time: 2,
            end_time: Infinity,
            metadata: { qualification_start_time: NaN, trigger_time: "9" },
          },
        ],
      }}
    />,
  );
  const table = screen.getByRole("table", { name: "区域告警 · 事件记录" });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["事件名称", "开始观察（秒）", "条件成立（秒）", "结束（秒）"]);
  const rows = within(table).getAllByRole("row").slice(1);
  expect(
    within(rows[0])
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["车辆停留", "0.000", "1.700", "3.200"]);
  expect(
    within(rows[1])
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["区域告警", "—", "4.000", "6.000"]);
  expect(
    within(rows[2])
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["区域告警", "—", "2.000", "—"]);
});

it("renders numeric zero, count, booleans and explicit grouping without inventing unknown values or timestamps", () => {
  render(
    <RuntimeResultTable
      result={{
        name: "区域计数",
        result_kind: "scalar",
        unit: "个",
        items: [
          { timestamp: 0, region_name: "区域一", value: 0 },
          { timestamp: 1.25, metadata: { region_name: "区域二" }, count: 3 },
          { timestamp: 2, label: "状态甲", value: false },
          { timestamp: 3, label: "状态乙", value: true },
          { timestamp: "4", value: "false" },
        ],
      }}
    />,
  );
  const rows = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
  expect(rows).toEqual([
    ["0.000", "区域一", "0"],
    ["1.250", "区域二", "3"],
    ["2.000", "状态甲", "不满足"],
    ["3.000", "状态乙", "满足"],
    ["—", "—", "—"],
  ]);
  expect(
    screen.getByRole("columnheader", { name: "数值 / 判断（个）" }),
  ).toBeVisible();
});

it("pages all 45 records in their recorded order, 20 per page, without aggregating or modifying evidence", () => {
  const items = Array.from({ length: 45 }, (_, i) => ({
    timestamp: i / 2,
    label: `分组${i}`,
    value: i,
  }));
  const before = structuredClone(items);
  const { rerender } = render(
    <RuntimeResultTable
      result={{ name: "计数", result_kind: "scalar", items }}
    />,
  );
  expect(screen.getAllByRole("row")).toHaveLength(21);
  expect(screen.getByText("分组0", { exact: true })).toBeVisible();
  expect(screen.queryByText("分组20", { exact: true })).toBeNull();
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.getAllByRole("row")).toHaveLength(21);
  expect(screen.getByText("分组20", { exact: true })).toBeVisible();
  expect(screen.queryByText("分组0", { exact: true })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.getAllByRole("row")).toHaveLength(6);
  expect(screen.getByText("分组44", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  expect(screen.getByText("分组20", { exact: true })).toBeVisible();
  expect(items).toEqual(before);
  rerender(
    <RuntimeResultTable
      result={{
        name: "计数",
        result_kind: "scalar",
        items: [{ value: 9, label: "另一次结果" }],
      }}
    />,
  );
  expect(screen.getByText("另一次结果", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
});

it("does not turn a missing boolean record into false", () => {
  render(
    <RuntimeResultTable
      result={{ name: "是否满足", result_kind: "boolean", items: [] }}
    />,
  );
  expect(screen.getByRole("heading", { name: "判断记录" })).toBeVisible();
  expect(
    screen.getByText("暂无记录。没有记录不等于条件不满足。"),
  ).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText("不满足", { exact: true })).toBeNull();
});

it("labels track records as tracks, preserves their identifiers and does not claim unique target counts", () => {
  render(
    <RuntimeResultTable
      result={{
        name: "移动轨迹",
        result_kind: "tracks",
        items: [
          {
            id: "track-A",
            timestamp: 2,
            label: "车辆",
            start_time: 0,
            end_time: 2,
          },
        ],
      }}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "轨迹", exact: true }),
  ).toBeVisible();
  expect(
    screen.getByRole("cell", { name: "track-A", exact: true }),
  ).toBeVisible();
  expect(screen.queryByText(/个目标|唯一目标/)).toBeNull();
});

it("keeps target name, source frame, time and exact saved box inspectable without a media artifact", () => {
  const items = [
    { timestamp: 0, frame_index: 0, label: "人员", bbox: [0.1, 0.2, 0.4, 0.8] },
    { timestamp: 1.5, frame_index: 45, phrase: "person", bbox: [0, 0, 1, 1] },
    { timestamp: "2", frame_index: -1, bbox: [0, "0", 1, 1] },
  ];
  const before = structuredClone(items);
  render(
    <RuntimeResultTable
      result={{
        name: "人员",
        result_kind: "entities",
        items,
      }}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "目标记录", exact: true }),
  ).toBeVisible();
  const rows = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
  expect(rows).toEqual([
    ["0.000", "0", "人员", "[0.1, 0.2, 0.4, 0.8]"],
    ["1.500", "45", "person", "[0, 0, 1, 1]"],
    ["—", "—", "—", "—"],
  ]);
  expect(screen.getByText(/目标记录数不是跨帧去重后的实物数/)).toBeVisible();
  expect(items).toEqual(before);
});

it("shows image target boxes without suggesting video frames or time", () => {
  render(
    <RuntimeResultTable
      mediaKind="image"
      result={{
        name: "零件",
        result_kind: "entities",
        items: [
          {
            label: "螺栓",
            bbox: [0, 0.25, 0.5, 1],
            timestamp: 0,
            frame_index: 0,
          },
        ],
      }}
    />,
  );
  expect(
    screen.getAllByRole("columnheader").map((cell) => cell.textContent),
  ).toEqual(["目标名称", "目标框（左、上、右、下）"]);
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "螺栓",
    "[0, 0.25, 0.5, 1]",
  ]);
});

it("reads real backend Track.history observations and finite time bounds without changing recorded order", () => {
  const items = [
    {
      id: "track-actual",
      label: "车辆",
      history: [
        { id: "a", timestamp: 4.125, frame_index: 99, bbox: [0, 0, 0.1, 0.1] },
        { id: "b", timestamp: 2, frame_index: 48, bbox: [0.1, 0.1, 0.2, 0.2] },
        {
          id: "c",
          timestamp: 3.25,
          frame_index: 78,
          bbox: [0.2, 0.2, 0.3, 0.3],
        },
      ],
    },
  ];
  const before = structuredClone(items);
  render(
    <RuntimeResultTable
      result={{ name: "车辆轨迹", result_kind: "tracks", items }}
    />,
  );
  expect(
    screen.getAllByRole("columnheader").map((cell) => cell.textContent),
  ).toEqual([
    "轨迹标识",
    "分组 / 目标",
    "开始观察（秒）",
    "末次观察（秒）",
    "观察记录（条）",
  ]);
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "track-actual",
    "车辆",
    "2.000",
    "4.125",
    "3",
  ]);
  expect(screen.queryByText(/唯一目标|个人|辆车/)).toBeNull();
  expect(items).toEqual(before);
});

it("retains historical track bounds and refuses to infer missing or malformed history times", () => {
  render(
    <RuntimeResultTable
      result={{
        name: "历史轨迹",
        result_kind: "tracks",
        items: [
          { id: "legacy", label: "人员", start_time: 0, end_time: 2 },
          {
            id: "missing-time",
            history: [{ timestamp: 1 }, { timestamp: "2" }],
          },
          { id: "bad-history", history: [null] },
          { id: "empty-history", history: [] },
        ],
      }}
    />,
  );
  const rows = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
  expect(rows).toEqual([
    ["legacy", "人员", "0.000", "2.000", "—"],
    ["missing-time", "—", "—", "—", "2"],
    ["bad-history", "—", "—", "—", "—"],
    ["empty-history", "—", "—", "—", "0"],
  ]);
});

it("shows the recorded full observation count without treating a partial process preview as a complete track", () => {
  const items = [
    {
      id: "partial",
      history_record_count: 12,
      history: [{ timestamp: 2 }, { timestamp: 3 }],
    },
    {
      id: "complete",
      history_record_count: 2,
      history: [{ timestamp: 2 }, { timestamp: 3 }],
    },
    {
      id: "contradictory",
      history_record_count: 1,
      history: [{ timestamp: 2 }, { timestamp: 3 }],
    },
    {
      id: "partial-with-bounds",
      history_record_count: 12,
      start_time: 0,
      end_time: 9,
      history: [{ timestamp: 2 }],
    },
  ];
  const before = structuredClone(items);
  render(
    <RuntimeResultTable
      result={{ name: "过程轨迹", result_kind: "tracks", items }}
    />,
  );
  const rows = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
  expect(rows).toEqual([
    ["partial", "—", "—", "—", "12"],
    ["complete", "—", "2.000", "3.000", "2"],
    ["contradictory", "—", "—", "—", "—"],
    ["partial-with-bounds", "—", "0.000", "9.000", "12"],
  ]);
  expect(
    screen.getByText(/轨迹预览不完整时，不推定首末观察时间/),
  ).toBeVisible();
  expect(items).toEqual(before);
});

it("uses actual count and value result types and explains global grouping without coercing zero or false", () => {
  const { rerender } = render(
    <RuntimeResultTable
      result={{
        name: "数量",
        result_kind: "count",
        unit: null,
        items: [
          { timestamp: 0, key: "global", value: 0 },
          { timestamp: 1, key: "chair", value: 2 },
          {
            timestamp: 2,
            key: "region-id",
            metadata: { region_name: "区域二" },
            value: 3,
          },
        ],
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "数量记录" })).toBeVisible();
  const rows = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
  expect(rows).toEqual([
    ["0.000", "当前画面", "0"],
    ["1.000", "chair", "2"],
    ["2.000", "区域二", "3"],
  ]);
  rerender(
    <RuntimeResultTable
      result={{
        name: "数值",
        result_kind: "value",
        items: [{ key: "global", value: false }],
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "数值记录" })).toBeVisible();
  expect(
    screen.getByRole("cell", { name: "不满足", exact: true }),
  ).toBeVisible();
  expect(screen.queryByText(/undefined|null/)).toBeNull();
});

it("distinguishes completed zero-event output from an incomplete or unknown empty record", () => {
  const { rerender } = render(
    <RuntimeResultTable
      completed
      result={{ name: "逆行事件", result_kind: "events", items: [] }}
    />,
  );
  expect(screen.getByText(/本次分析已完成，未产生事件（0条）/)).toBeVisible();
  expect(screen.queryByText("不满足", { exact: true })).toBeNull();
  rerender(
    <RuntimeResultTable
      result={{ name: "逆行事件", result_kind: "events", items: [] }}
    />,
  );
  expect(
    screen.getByText("暂无记录。没有记录不等于条件不满足。"),
  ).toBeVisible();
  rerender(
    <RuntimeResultTable
      completed
      result={{ name: "未知判断", result_kind: "boolean", items: [] }}
    />,
  );
  expect(
    screen.getByText("暂无记录。没有记录不等于条件不满足。"),
  ).toBeVisible();
  expect(screen.queryByText("不满足", { exact: true })).toBeNull();
});

it("keeps recorded vector, structured and text values inspectable without inventing numeric values", () => {
  const items = [
    { key: "heading", value: [0.2, -0.3] },
    { key: "details", value: { speed: 2.5, unit: "pixels/s" } },
    { key: "text", value: "检测描述" },
    { key: "long", value: { text: "长".repeat(200) } },
    { key: "invalid", value: [NaN, 0.2] },
    { key: "unknown", value: null },
  ];
  const before = structuredClone(items);
  render(
    <RuntimeResultTable
      result={{ name: "结构化观察", result_kind: "value", items }}
    />,
  );
  const rows = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
  expect(rows[0]).toEqual(["—", "heading", "[0.2,-0.3]"]);
  expect(rows[1]).toEqual(["—", "details", '{"speed":2.5,"unit":"pixels/s"}']);
  expect(rows[2]).toEqual(["—", "text", "检测描述"]);
  expect(rows[3][2]).toContain("…（查看高级证据）");
  expect(rows[3][2]!.length).toBeLessThan(180);
  expect(rows[4]).toEqual(["—", "invalid", "—"]);
  expect(rows[5]).toEqual(["—", "unknown", "—"]);
  expect(items).toEqual(before);
});

it("keeps unreadable historical fields as unknown rather than rendering undefined or inventing values", () => {
  const items = JSON.parse('[null,{"key":"unknown","value":{"unexpected":1}}]');
  render(
    <RuntimeResultTable
      result={{ name: "旧输出", result_kind: "custom", items }}
    />,
  );
  expect(screen.getByRole("heading", { name: "结果记录" })).toBeVisible();
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "—",
    "—",
    "—",
    "—",
    "unknown",
    "—",
  ]);
  expect(screen.queryByText(/undefined|\[object Object\]/)).toBeNull();
});

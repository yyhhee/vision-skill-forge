import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthoringParameters } from "../../src/components/authoring/AuthoringParameters";
import type {
  AuthoringCapability,
  AuthoringCondition,
  AuthoringDraft,
} from "../../src/data/authoringApi";

afterEach(cleanup);
it("uses Manifest mode rules without silently resetting an incompatible saved option or inactive threshold", () => {
  const condition = {
    ...selected,
    parameters: { mode: "size", feature: "left", threshold: 5 },
  };
  const capability = {
    ...catalog[0],
    parameters: [
      {
        parameter_id: "mode",
        label: "模式",
        editor: "select",
        default: "size",
        choices: ["size", "shape"],
        help: "",
        required: true,
      },
      {
        parameter_id: "feature",
        label: "特征",
        editor: "select",
        default: null,
        choices: ["small", "large", "left"],
        choices_by_parameter: {
          mode: { size: ["small", "large"], shape: ["left"] },
        },
        help: "",
        required: true,
      },
      {
        parameter_id: "threshold",
        label: "有效阈值",
        editor: "number",
        default: 1,
        choices: [],
        active_when: { mode: ["shape"] },
        help: "",
        required: false,
      },
    ],
  } as AuthoringCapability;
  const before = structuredClone(condition);
  const change = vi.fn((update: (value: AuthoringCondition) => void) =>
    update(condition),
  );
  const view = render(
    <AuthoringParameters
      capability={capability}
      catalog={catalog}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  expect(
    screen.getByRole("option", { name: "原选项在此模式不可用（保留待修正）" }),
  ).toHaveValue("left");
  const advanced = screen
    .getByText("有效阈值：当前模式不使用")
    .closest("details");
  expect(advanced).not.toHaveAttribute("open");
  expect(condition).toEqual(before);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("有效阈值：当前模式不使用"));
  fireEvent.click(screen.getByRole("button", { name: "恢复此项默认值" }));
  view.rerender(
    <AuthoringParameters
      capability={capability}
      catalog={catalog}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  expect(condition.parameters.threshold).toBe(1);
  expect(screen.queryByText("有效阈值：当前模式不使用")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "模式（必填）" }), {
    target: { value: "shape" },
  });
  view.rerender(
    <AuthoringParameters
      capability={capability}
      catalog={catalog}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  expect(screen.getByRole("spinbutton", { name: "有效阈值" })).toHaveValue(1);
  expect(screen.getByRole("combobox", { name: "特征（必填）" })).toHaveValue(
    "left",
  );
});
it("keeps manifest choice types and displays business labels instead of technical values", () => {
  const condition = { ...selected, parameters: { inside: true } };
  const capability = {
    ...catalog[0],
    parameters: [
      {
        parameter_id: "inside",
        label: "判断区域内外",
        editor: "select",
        default: true,
        choices: [true, false],
        choice_labels: { true: "区域内", false: "区域外" },
        help: "",
        required: true,
      },
    ],
  } as AuthoringCapability;
  const change = vi.fn();
  render(
    <AuthoringParameters
      capability={capability}
      catalog={catalog}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  expect(screen.getByRole("option", { name: "区域外" })).toHaveValue("false");
  fireEvent.change(
    screen.getByRole("combobox", { name: "判断区域内外（必填）" }),
    { target: { value: "false" } },
  );
  change.mock.calls[0][0](condition);
  expect(condition.parameters.inside).toBe(false);
});
const base = (key: string, capability_id: string): AuthoringCondition => ({
  key,
  capability_id,
  name: "基础目标",
  operator: "ATOM",
  parameters: {},
  children: [],
  negated: false,
  required_count: null,
});
const selected = {
  ...base("filter", "test.filter"),
  parameters: { source: "condition:base" },
};
const catalog = [
  {
    capability_id: "test.filter",
    accepted_source_types: ["entity_set"],
    parameters: [
      {
        parameter_id: "source",
        label: "来源",
        editor: "source_select",
        default: null,
        help: "",
        required: true,
        choices: [],
      },
    ],
    output_value_type: "entity_set",
  },
  {
    capability_id: "test.detect",
    parameters: [],
    output_value_type: "entity_set",
  },
  {
    capability_id: "test.count",
    parameters: [],
    output_value_type: "scalar_set",
  },
] as unknown as AuthoringCapability[];
const draft = {
  patterns: [],
  results: [],
  final_decision: null,
  branches: [
    {
      key: "a",
      name: "分支甲",
      media_type: "image",
      time: { mode: "immediate" },
      conditions: [
        base("base", "test.detect"),
        selected,
        base("count", "test.count"),
      ],
    },
    {
      key: "b",
      name: "分支乙",
      media_type: "video",
      time: { mode: "immediate" },
      conditions: [base("video", "test.detect")],
    },
  ],
} as AuthoringDraft;

it("offers readable branch-qualified source names and only compatible media/types", () => {
  render(
    <AuthoringParameters
      capability={catalog[0]}
      catalog={catalog}
      selectedCondition={selected}
      draft={draft}
      changeCondition={vi.fn()}
    />,
  );
  expect(screen.getByRole("option", { name: "分支甲 / 基础目标" })).toHaveValue(
    "condition:base",
  );
  expect(
    screen.queryByRole("option", { name: "分支乙 / 基础目标" }),
  ).toBeNull();
  expect(
    within(screen.getByRole("combobox", { name: "来源（必填）" })).getAllByRole(
      "option",
    ),
  ).toHaveLength(2);
});

it("preserves an unavailable prior source explicitly instead of silently choosing another", () => {
  render(
    <AuthoringParameters
      capability={catalog[0]}
      catalog={catalog}
      selectedCondition={{
        ...selected,
        parameters: { source: "condition:missing" },
      }}
      draft={draft}
      changeCondition={vi.fn()}
    />,
  );
  expect(screen.getByRole("combobox", { name: "来源（必填）" })).toHaveValue(
    "condition:missing",
  );
  expect(
    screen.getByRole("option", { name: "原来源不兼容或不可用（保留待修正）" }),
  ).toHaveValue("condition:missing");
});

it("selects multiple compatible results by human names and preserves missing references until explicitly removed", () => {
  const condition = {
    ...selected,
    parameters: { attributes: ["condition:missing"] },
  };
  const capability = {
    ...catalog[0],
    parameters: [
      {
        ...catalog[0].parameters[0],
        parameter_id: "attributes",
        label: "属性证据",
        default: [],
      },
    ],
  };
  const choices = [capability, ...catalog.slice(1)];
  const change = vi.fn((update: (value: AuthoringCondition) => void) =>
    update(condition),
  );
  const view = render(
    <AuthoringParameters
      capability={capability}
      catalog={choices}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  const group = within(screen.getByRole("group", { name: "属性证据（必填）" }));
  expect(
    group.getByRole("checkbox", { name: "分支甲 / 基础目标" }),
  ).not.toBeChecked();
  expect(group.queryByText("分支乙 / 基础目标")).toBeNull();
  expect(group.queryByRole("textbox")).toBeNull();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(group.getByRole("checkbox", { name: "分支甲 / 基础目标" }));
  expect(condition.parameters.attributes).toEqual([
    "condition:missing",
    "condition:base",
  ]);
  view.rerender(
    <AuthoringParameters
      capability={capability}
      catalog={choices}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  fireEvent.click(
    group.getByRole("checkbox", {
      name: "原来源 1 已不可用（取消勾选可移除）",
    }),
  );
  expect(condition.parameters.attributes).toEqual(["condition:base"]);
});

it("defaults missing role to participation and changes only role after explicit user selection", () => {
  const condition = structuredClone(selected),
    before = structuredClone(condition);
  const change = vi.fn((update: (value: AuthoringCondition) => void) =>
    update(condition),
  );
  const ui = render(
    <AuthoringParameters
      capability={catalog[0]}
      catalog={catalog}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  expect(screen.getByRole("combobox", { name: "这一步的作用" })).toHaveValue(
    "predicate",
  );
  expect(change).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("combobox", { name: "这一步的作用" }), {
    target: { value: "support" },
  });
  expect(condition).toEqual({ ...before, role: "support" });
  ui.rerender(
    <AuthoringParameters
      capability={catalog[0]}
      catalog={catalog}
      selectedCondition={condition}
      draft={draft}
      changeCondition={change}
    />,
  );
  expect(screen.getByRole("combobox", { name: "这一步的作用" })).toHaveValue(
    "support",
  );
  fireEvent.change(screen.getByRole("combobox", { name: "这一步的作用" }), {
    target: { value: "predicate" },
  });
  expect(condition).toEqual({ ...before, role: "predicate" });
});

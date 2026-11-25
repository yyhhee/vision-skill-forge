import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthoringOutputs } from "../../src/components/authoring/AuthoringOutputs";
import type { AuthoringDraft } from "../../src/data/authoringApi";

afterEach(cleanup);
it("focuses the selected output without changing the shared document or choosing the first output", () => {
  const document = {
    branches: [],
    patterns: [],
    resources: [],
    final_decision: { name: "最终检查", source_refs: [], combination: "AND" },
    trigger_policy: {},
    results: [
      {
        key: "first",
        name: "第一个结果",
        source_ref: "missing",
        result_kind: "entities",
      },
      {
        key: "second",
        name: "第二个结果",
        source_ref: "missing",
        result_kind: "entities",
      },
    ],
  } as unknown as AuthoringDraft;
  const before = structuredClone(document),
    edit = vi.fn();
  const ui = render(
    <AuthoringOutputs
      document={document}
      catalog={[]}
      edit={edit}
      focus="second"
    />,
  );
  expect(screen.getByDisplayValue("第二个结果")).toHaveFocus();
  expect(screen.getByDisplayValue("第一个结果")).not.toHaveFocus();
  ui.rerender(
    <AuthoringOutputs
      document={document}
      catalog={[]}
      edit={edit}
      focus="final"
    />,
  );
  expect(screen.getByDisplayValue("最终检查")).toHaveFocus();
  expect(edit).not.toHaveBeenCalled();
  expect(document).toEqual(before);
});
it("preserves unsupported output policy until the human explicitly edits that field", () => {
  const doc = {
    branches: [],
    patterns: [],
    resources: [],
    final_decision: null,
    trigger_policy: {},
    results: [
      {
        key: "o",
        name: "检查结果",
        source_ref: "missing",
        result_kind: "entities",
        save_policy: "on_match",
        evidence_policy: "none",
      },
    ],
  } as unknown as AuthoringDraft;
  const before = structuredClone(doc);
  const edit = vi.fn((f: (d: AuthoringDraft) => void) => f(doc));
  render(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  expect(screen.getByRole("combobox", { name: "结果保存方式" })).toHaveValue(
    "on_match",
  );
  expect(screen.getByRole("combobox", { name: "验证证据留存" })).toHaveValue(
    "none",
  );
  expect(edit).not.toHaveBeenCalled();
  expect(
    screen.getByRole("option", { name: "仅命中时保存（尚未接入）" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("option", { name: "不留存（当前验证不可用）" }),
  ).toBeDisabled();
  fireEvent.change(screen.getByRole("combobox", { name: "结果保存方式" }), {
    target: { value: "always" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "验证证据留存" }), {
    target: { value: "required" },
  });
  expect(doc).toEqual({
    ...before,
    results: [
      {
        ...before.results[0],
        save_policy: "always",
        evidence_policy: "required",
      },
    ],
  });
});

it("offers known output sources without hiding them behind a previous result type; requires an explicit compatible type", () => {
  const doc = {
    branches: [
      {
        key: "b",
        name: "检查",
        media_type: "image",
        logic: "AND",
        time: { mode: "immediate" },
        conditions: [
          {
            key: "detect",
            name: "目标",
            operator: "ATOM",
            capability_id: "target.detect",
            parameters: {},
            children: [],
            negated: false,
          },
          {
            key: "count",
            name: "数量",
            operator: "ATOM",
            capability_id: "measure.count",
            parameters: { source: "condition:detect" },
            children: [],
            negated: false,
          },
        ],
      },
    ],
    patterns: [],
    resources: [],
    final_decision: null,
    trigger_policy: {},
    results: [
      { key: "out", name: "业务结果", source_ref: "", result_kind: "entities" },
    ],
  } as unknown as AuthoringDraft;
  const catalog = [
    {
      capability_id: "target.detect",
      parameters: [],
      output_value_type: "entity_set",
      authoring_result_kinds: ["entities"],
    },
    {
      capability_id: "measure.count",
      parameters: [],
      output_value_type: "scalar_set",
      authoring_result_kinds: ["count", "value"],
    },
  ] as unknown as import("../../src/data/authoringApi").AuthoringCapability[];
  const edit = vi.fn((f: (d: AuthoringDraft) => void) => f(doc));
  const ui = render(
    <AuthoringOutputs document={doc} catalog={catalog} edit={edit} />,
  );
  expect(
    screen
      .getByRole("combobox", { name: "输出来源" })
      .querySelector('option[value="condition:count"]'),
  ).not.toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "输出来源" }), {
    target: { value: "condition:count" },
  });
  ui.rerender(
    <AuthoringOutputs document={doc} catalog={catalog} edit={edit} />,
  );
  expect(doc.results[0].source_ref).toBe("condition:count");
  expect(doc.results[0].result_kind).toBe("entities");
  expect(screen.getByRole("status")).toHaveTextContent("已保留原结果类型");
  expect(
    screen.getByRole("option", {
      name: "目标列表（与当前来源不兼容，待修改）",
    }),
  ).toBeDisabled();
  expect(
    screen.queryByRole("option", { name: "事件列表", exact: true }),
  ).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "业务结果类型" }), {
    target: { value: "count" },
  });
  ui.rerender(
    <AuthoringOutputs document={doc} catalog={catalog} edit={edit} />,
  );
  expect(screen.queryByRole("status")).toBeNull();
  expect(doc.results[0].source_ref).toBe("condition:count");
  expect(doc.results[0].result_kind).toBe("count");
});

const unitDocument = (kind: string, unit?: string | null) => ({
  branches: [], patterns: [], resources: [], final_decision: null, trigger_policy: {},
  results: [{ key: "out", name: "数量结果", source_ref: "", result_kind: kind, ...(unit === undefined ? {} : { unit }) }],
}) as unknown as AuthoringDraft;

it("preserves a saved unsupported cooldown until the user explicitly cancels it", () => {
  const doc = unitDocument("events");
  doc.trigger_policy = { cooldown_seconds: 5, mode: "repeat" };
  const original = structuredClone(doc);
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) => change(doc));
  const ui = render(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  expect(screen.getByText(/事件冷却为 5 秒/)).toBeVisible();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(doc).toEqual(original);
  fireEvent.click(screen.getByRole("button", { name: "取消事件冷却" }));
  expect(doc).toEqual({ ...original, trigger_policy: { ...original.trigger_policy, cooldown_seconds: 0 } });
  ui.rerender(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  expect(screen.queryByRole("button", { name: "取消事件冷却" })).toBeNull();
});

it.each(["count", "value"])("lets a human set and clear an optional display unit for %s without changing computation", (kind) => {
  const doc = unitDocument(kind);
  const original = structuredClone(doc);
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) => change(doc));
  const ui = render(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  const field = screen.getByRole("textbox", { name: "显示单位（可选）" });
  expect(field).toHaveValue("");
  expect(edit).not.toHaveBeenCalled();
  expect(screen.getByText("仅用于结果显示，不会换算数值或改变判断条件。")).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "辆" } });
  expect(doc).toEqual({ ...original, results: [{ ...original.results[0], unit: "辆" }] });
  ui.rerender(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  expect(field).toHaveValue("辆");
  fireEvent.change(field, { target: { value: "" } });
  expect(doc).toEqual({ ...original, results: [{ ...original.results[0], unit: null }] });
});

it("retains an old unit on other result types and lets the human explicitly edit it in a disclosure", () => {
  const doc = unitDocument("events", "辆");
  const original = structuredClone(doc);
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) => change(doc));
  render(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  expect(edit).not.toHaveBeenCalled();
  expect(doc).toEqual(original);
  const summary = screen.getByText("原有显示单位", { exact: true });
  const disclosure = summary.closest("details")!;
  expect(disclosure).not.toHaveAttribute("open");
  fireEvent.click(summary);
  expect(disclosure).toHaveAttribute("open");
  fireEvent.change(within(disclosure).getByRole("textbox", { name: "显示单位（可选）" }), { target: { value: "次" } });
  expect(doc).toEqual({ ...original, results: [{ ...original.results[0], unit: "次" }] });
});

it("does not discard the saved unit when a human changes the result type", () => {
  const doc = unitDocument("count", "辆");
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) => change(doc));
  const ui = render(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  fireEvent.change(screen.getByRole("combobox", { name: "业务结果类型" }), { target: { value: "events" } });
  ui.rerender(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  expect(doc.results[0].unit).toBe("辆");
  expect(screen.getByText("原有显示单位", { exact: true })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "业务结果类型" }), { target: { value: "value" } });
  ui.rerender(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  expect(screen.getByRole("textbox", { name: "显示单位（可选）" })).toHaveValue("辆");
});

it("changes the selected output unit without overwriting another output", () => {
  const doc = unitDocument("count", "辆");
  doc.results.push({ key: "other", name: "另一个输出", source_ref: "", result_kind: "value", unit: "米" });
  const original = structuredClone(doc);
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) => change(doc));
  render(<AuthoringOutputs document={doc} catalog={[]} edit={edit} />);
  fireEvent.change(within(screen.getByRole("group", { name: "数量结果", exact: true })).getByRole("textbox", { name: "显示单位（可选）" }), { target: { value: "台" } });
  expect(doc).toEqual({ ...original, results: [{ ...original.results[0], unit: "台" }, original.results[1]] });
});

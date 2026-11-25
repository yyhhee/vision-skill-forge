import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthoringComposition } from "../../src/components/authoring/AuthoringComposition";
import type { AuthoringDraft, AuthoringPattern } from "../../src/data/authoringApi";

afterEach(cleanup);

function document(pattern: Partial<AuthoringPattern> = {}): AuthoringDraft {
  return {
    schema_version: "authoring.1", display_name: "手工编排", description: "",
    media_requirement: "video", source_type: "manual", resources: [],
    scene_profiles: [], pending_decisions: [], trigger_policy: {}, results: [],
    branches: ["first", "second"].map((key) => ({
      key, name: key === "first" ? "进入区域" : "停留满足", media_type: "video",
      logic: "AND", required_count: null, time: { mode: "immediate" },
      conditions: [{
        key: `detect_${key}`, name: "检测目标", operator: "ATOM",
        capability_id: "target.detect", parameters: { targets: ["vehicle"] },
        negated: false, children: [], required_count: null,
      }],
    })),
    patterns: [{
      key: "group", name: "先进入再停留", mode: "sequence",
      branch_keys: ["first", "second"], correlation_scope: "global",
      transition: { from_anchor: "previous.qualified", minimum_seconds: 1, maximum_seconds: 6 },
      ...pattern,
    }],
  };
}

function Harness({ initial, changed }: { initial: AuthoringDraft; changed: (value: AuthoringDraft) => void }) {
  const [value, setValue] = useState(initial);
  const [selected, setSelected] = useState("group");
  return <>
    <AuthoringComposition document={value} selected={selected} setSelected={setSelected}
      edit={(change) => setValue((previous) => {
        const next = structuredClone(previous);
        change(next); changed(next); return next;
      })} />
    <output aria-label="测试草稿">{JSON.stringify(value)}</output>
  </>;
}

const saved = (): AuthoringDraft => JSON.parse(screen.getByLabelText("测试草稿").textContent!);

it("offers executable whole-video composition and keeps unsupported identity and unfinished absence/repeat unavailable", () => {
  const changed = vi.fn();
  render(<Harness initial={document()} changed={changed} />);
  const scope = screen.getByLabelText("成员组合范围");
  expect(scope).toHaveValue("global");
  for (const name of ["同一目标（暂不可用）", "同一轨迹（暂不可用）", "同一区域（暂不可用）"])
    expect(within(scope).getByRole("option", { name })).toBeDisabled();
  const mode = screen.getByLabelText("分支之间的关系");
  expect(within(mode).getByRole("option", { name: "锚点后未发生" })).toBeDisabled();
  expect(within(mode).getByRole("option", { name: "窗口内重复发生" })).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});

it("preserves a loaded identity restriction until the human explicitly changes its meaning to whole-video", () => {
  const initial = document({ correlation_scope: "track", correlation_source_ref: "condition:detect_first" });
  const before = structuredClone(initial), changed = vi.fn();
  render(<Harness initial={initial} changed={changed} />);
  expect(screen.getByLabelText("成员组合范围")).toHaveValue("track");
  expect(screen.getByText(/原关联配置已保留/)).toHaveTextContent("进入区域 / 检测目标");
  expect(saved()).toEqual(before);
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "改为同一视频整体并移除关联" }));
  const expected = structuredClone(before);
  expected.patterns[0].correlation_scope = "global";
  expected.patterns[0].correlation_source_ref = null;
  expect(saved()).toEqual(expected);
  expect(initial).toEqual(before);
});

it("also allows explicitly removing an unusable saved source when its scope already says whole-video", () => {
  render(<Harness initial={document({ correlation_source_ref: "condition:missing" })} changed={vi.fn()} />);
  expect(screen.getByText(/原关联配置已保留/)).toHaveTextContent("来源已不可用");
  expect(saved().patterns[0].correlation_source_ref).toBe("condition:missing");
  fireEvent.click(screen.getByRole("button", { name: "改为同一视频整体并移除关联" }));
  expect(saved().patterns[0].correlation_source_ref).toBeNull();
});

it.each([
  { mode: "hold" as const, seconds: 4 },
  { mode: "until_end" as const },
  { mode: "current_frame" as const, seconds: 4 },
])("keeps loaded group validity $mode unchanged and offers an explicit event-validity repair", (validity) => {
  const initial = document({ validity }), changed = vi.fn();
  render(<Harness initial={initial} changed={changed} />);
  expect(saved().patterns[0].validity).toEqual(validity);
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByText(/编排结果按事件自身的起止时间有效/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "恢复按事件起止时间有效" }));
  const expected = structuredClone(initial);
  expected.patterns[0].validity = { mode: "current_frame" };
  expect(saved()).toEqual(expected);
});

it("still edits real sequence order and delay without changing unrelated saved constraints", () => {
  render(<Harness initial={document({ correlation_scope: "track", correlation_source_ref: "condition:detect_first" })} changed={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "步骤2上移" }));
  fireEvent.change(screen.getByLabelText("最长间隔（秒，留空不限制）"), { target: { value: "9" } });
  expect(saved().patterns[0]).toMatchObject({
    branch_keys: ["second", "first"], correlation_scope: "track",
    correlation_source_ref: "condition:detect_first",
    transition: { from_anchor: "previous.qualified", minimum_seconds: 1, maximum_seconds: 9 },
  });
});

import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthoringTimeFields } from "../../src/components/authoring/AuthoringTimeFields";
import type { AuthoringCapability, AuthoringDraft, AuthoringTime, AuthoringValidity } from "../../src/data/authoringApi";

afterEach(cleanup);
const document = {
  branches: [{ key: "branch", name: "区域判断", media_type: "video", logic: "AND", time: { mode: "immediate" }, conditions: [{ key: "predicate", name: "判断", operator: "ATOM", capability_id: "state.check", parameters: {}, children: [] }] }],
  resources: [], patterns: [], results: [], final_decision: null,
} as unknown as AuthoringDraft;

function Harness({
  initialTime = { mode: "immediate" }, initialValidity = { mode: "current_frame" },
  media = "video", changed, ownerType = "condition_set", ownerRef = "condition:predicate",
}: {
  initialTime?: AuthoringTime; initialValidity?: AuthoringValidity;
  media?: string; changed: (value: unknown) => void;
  ownerType?: string; ownerRef?: string;
}) {
  const [time, setTime] = useState(initialTime);
  const [validity, setValidity] = useState(initialValidity);
  const currentDocument = structuredClone(document);
  currentDocument.branches[0].conditions[0].time = time;
  const catalog = [{ capability_id: "state.check", output_value_type: ownerType, authoring_result_kinds: ["decision"] }] as unknown as AuthoringCapability[];
  return <>
    <AuthoringTimeFields name="区域事件" media={media} time={time} validity={validity}
      document={currentDocument} catalog={catalog} ownerRef={ownerRef} onTime={(value) => { changed(value); setTime(value); }}
      onValidity={(value) => { changed(value); setValidity(value); }} />
    <output aria-label="测试时间配置">{JSON.stringify({ time, validity })}</output>
  </>;
}

const saved = () => JSON.parse(screen.getByLabelText("测试时间配置").textContent!) as {
  time: AuthoringTime; validity: AuthoringValidity;
};

it.each(["continuous", "cumulative", "ratio"])("does not offer a second hold after %s has created events", (mode) => {
  const changed = vi.fn();
  render(<Harness initialTime={{ mode, duration_seconds: 2 }} changed={changed} />);
  const validity = screen.getByLabelText("成立后有效多久");
  expect(within(validity).getByRole("option", { name: "再保持一段时间" })).toBeDisabled();
  expect(within(validity).getByRole("option", { name: "按事件起止时间有效" })).toBeEnabled();
  expect(changed).not.toHaveBeenCalled();
});

it("preserves saved hold and duration while changing timing, then repairs only by explicit action", () => {
  const changed = vi.fn();
  render(<Harness initialValidity={{ mode: "hold", seconds: 3 }} changed={changed} />);
  fireEvent.change(screen.getByLabelText("满足多久才成立"), { target: { value: "continuous" } });
  expect(saved().validity).toEqual({ mode: "hold", seconds: 3 });
  expect(screen.getByLabelText("成立后保持（秒）")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("持续或累计时长（秒）"), { target: { value: "2" } });
  const time = saved().time;
  fireEvent.click(screen.getByRole("button", { name: "改为按事件起止时间有效" }));
  expect(saved()).toEqual({ time, validity: { mode: "current_frame" } });
});

it("keeps a loaded until-end policy until the human explicitly chooses event validity", () => {
  const changed = vi.fn();
  render(<Harness initialTime={{ mode: "continuous", duration_seconds: 2 }} initialValidity={{ mode: "until_end" }} changed={changed} />);
  expect(changed).not.toHaveBeenCalled();
  expect(saved().validity).toEqual({ mode: "until_end" });
  fireEvent.click(screen.getByRole("button", { name: "改为按事件起止时间有效" }));
  expect(saved().validity).toEqual({ mode: "current_frame" });
});

it("keeps hold available for immediate video conditions and retains its saved value when returning to immediate", () => {
  render(<Harness initialTime={{ mode: "continuous", duration_seconds: 2 }} initialValidity={{ mode: "hold", seconds: 3 }} changed={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("满足多久才成立"), { target: { value: "immediate" } });
  const select = screen.getByLabelText("成立后有效多久");
  expect(within(select).getByRole("option", { name: "再保持一段时间" })).toBeEnabled();
  expect(screen.getByLabelText("成立后保持（秒）")).toBeEnabled();
  expect(saved().validity).toEqual({ mode: "hold", seconds: 3 });
  fireEvent.change(screen.getByLabelText("成立后保持（秒）"), { target: { value: "5" } });
  expect(saved().validity).toEqual({ mode: "hold", seconds: 5 });
});

it("does not introduce time holding for an image", () => {
  const changed = vi.fn();
  render(<Harness media="image" changed={changed} />);
  expect(within(screen.getByLabelText("成立后有效多久")).getByRole("option", { name: "再保持一段时间" })).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});

it.each(["entity_set", "track_set", "event_set", "unknown"])("does not offer hold for an immediate %s result and preserves its original policy", (ownerType) => {
  const changed = vi.fn();
  render(<Harness ownerType={ownerType} initialValidity={{ mode: "hold", seconds: 4 }} changed={changed} />);
  expect(within(screen.getByLabelText("成立后有效多久")).getByRole("option", { name: "再保持一段时间" })).toBeDisabled();
  expect(saved().validity).toEqual({ mode: "hold", seconds: 4 });
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消不适用的保持设置" }));
  expect(saved().validity).toEqual({ mode: "current_frame" });
});

it("does not assume an unresolved owner supports holding", () => {
  render(<Harness ownerRef="condition:missing" changed={vi.fn()} />);
  expect(within(screen.getByLabelText("成立后有效多久")).getByRole("option", { name: "再保持一段时间" })).toBeDisabled();
});

const identityDocument = () => {
  const doc = structuredClone(document);
  const condition = (key: string, name: string, capability_id: string) => ({
    key, name, operator: "ATOM", capability_id, parameters: {}, children: [], role: "support",
  });
  doc.branches[0].conditions = [
    condition("detect", "独立检测结果", "target.detect"),
    condition("tracks", "车辆轨迹", "motion.track"),
    condition("derived", "保留身份的目标结果", "subject.same_attributes"),
    { ...condition("timed", "已经计时的目标", "target.detect"), time: { mode: "continuous", duration_seconds: 2 } },
    ...doc.branches[0].conditions,
  ] as AuthoringDraft["branches"][number]["conditions"];
  doc.branches.push({ ...structuredClone(doc.branches[0]), key: "image", name: "图片来源", media_type: "image", conditions: [condition("image_track", "图片中的原轨迹", "motion.track")] } as AuthoringDraft["branches"][number]);
  return doc;
};
const identityCatalog = [
  { capability_id: "target.detect", output_value_type: "entity_set", authoring_result_kinds: ["entities"] },
  { capability_id: "motion.track", output_value_type: "track_set", authoring_result_kinds: ["tracks"] },
  { capability_id: "subject.same_attributes", output_value_type: "entity_set", authoring_result_kinds: ["entities"] },
  { capability_id: "state.check", output_value_type: "condition_set", authoring_result_kinds: ["decision"] },
] as unknown as AuthoringCapability[];
const identityTime: AuthoringTime = {
  mode: "continuous", duration_seconds: 2, allowed_gap_seconds: 0.25,
  identity_scope: "object", identity_source_ref: "condition:derived",
};
function identityFields(time: AuthoringTime, changed = vi.fn()) {
  return <AuthoringTimeFields name="区域事件" media="video" time={time} document={identityDocument()}
    catalog={identityCatalog} ownerRef="condition:predicate" onTime={changed} onValidity={vi.fn()} />;
}

it("offers same-media actual tracks first for same-object timing without rewriting a saved entity source", () => {
  const changed = vi.fn();
  render(identityFields(identityTime, changed));
  const select = screen.getByRole("combobox", { name: /计时对象或区域/ });
  const options = within(select).getAllByRole("option");
  expect(options.map((option) => (option as HTMLOptionElement).value)).toEqual([
    "", "condition:tracks", "condition:detect", "condition:derived",
  ]);
  expect(select).toHaveValue("condition:derived");
  expect(screen.getByText(/跨帧判断同一个目标，需要稳定的轨迹身份/)).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("仍需检查它是否保留轨迹身份");
  expect(changed).not.toHaveBeenCalled();
});

it("changes the identity source only after an explicit track selection and keeps timing values", () => {
  const changed = vi.fn();
  const ui = render(identityFields(identityTime, changed));
  fireEvent.change(screen.getByRole("combobox", { name: /计时对象或区域/ }), {
    target: { value: "condition:tracks" },
  });
  const next = { ...identityTime, identity_source_ref: "condition:tracks" };
  expect(changed).toHaveBeenCalledExactlyOnceWith(next);
  ui.rerender(identityFields(next, changed));
  expect(screen.getByRole("combobox", { name: /计时对象或区域/ })).toHaveValue("condition:tracks");
  expect(screen.queryByText(/仍需检查它是否保留轨迹身份/)).toBeNull();
});

it("keeps unavailable saved identity references visible instead of substituting a track", () => {
  const changed = vi.fn();
  render(identityFields({ ...identityTime, identity_source_ref: "condition:missing" }, changed));
  expect(screen.getByRole("combobox", { name: /计时对象或区域/ })).toHaveValue("condition:missing");
  expect(screen.getByRole("option", { name: "原来源不可用（保留待修正）" })).toBeInTheDocument();
  expect(changed).not.toHaveBeenCalled();
});

it("keeps track-only timing choices restricted to tracks", () => {
  render(identityFields({ ...identityTime, identity_scope: "track", identity_source_ref: "condition:tracks" }));
  const select = screen.getByRole("combobox", { name: /计时对象或区域/ });
  expect(within(select).getAllByRole("option").map((option) => (option as HTMLOptionElement).value))
    .toEqual(["", "condition:tracks"]);
  expect(screen.queryByText(/仍需检查它是否保留轨迹身份/)).toBeNull();
});

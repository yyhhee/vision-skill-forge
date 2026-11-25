import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  AuthoringResourceBinding,
  buildResourceBinding,
  resourceBindingCapabilities,
} from "../../src/components/authoring/AuthoringResourceBinding";
import type {
  AuthoringCapability,
  AuthoringDraft,
  AuthoringParameter,
} from "../../src/data/authoringApi";

afterEach(cleanup);
const prototype = HTMLDialogElement.prototype;
const showDescriptor = Object.getOwnPropertyDescriptor(prototype, "showModal");
const closeDescriptor = Object.getOwnPropertyDescriptor(prototype, "close");
beforeAll(() => {
  Object.defineProperty(prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});
afterAll(() => {
  if (showDescriptor)
    Object.defineProperty(prototype, "showModal", showDescriptor);
  else Reflect.deleteProperty(prototype, "showModal");
  if (closeDescriptor)
    Object.defineProperty(prototype, "close", closeDescriptor);
  else Reflect.deleteProperty(prototype, "close");
});
const parameter = (
  parameter_id: string,
  editor: string,
  value: unknown = null,
  required = false,
): AuthoringParameter => ({
  parameter_id,
  editor,
  label: parameter_id,
  help: "",
  default: value,
  choices: [],
  minimum: null,
  maximum: null,
  required,
});
const capability = (
  capability_id: string,
  parameters: AuthoringParameter[],
  types = ["entity_set"],
  media = ["image", "video"],
  output = "entity_set",
): AuthoringCapability => ({
  capability_id,
  version: "1.0",
  display_name: capability_id,
  category: "测试",
  description: "",
  parameters,
  accepted_source_types: types,
  media_requirements: media,
  output_value_type: output,
  authoring_result_kinds: output === "entity_set" ? ["entities"] : ["boolean"],
});
const catalog = [
  capability("target.detect", [], ["frame_set"]),
  capability("motion.track", [], ["entity_set"], ["video"], "track_set"),
  capability("spatial.membership", [
    parameter("source", "source_select", null, true),
    parameter("scope", "scene_resource_select", "full_frame"),
    parameter("inside", "select", true),
    parameter("minimum_overlap", "percentage", 30),
  ]),
  capability(
    "motion.direction",
    [
      parameter("source", "source_select", null, true),
      parameter("reference", "direction_resource_select", null, true),
      parameter("angle", "angle_degrees", 60),
    ],
    ["track_set"],
    ["video"],
    "condition_set",
  ),
  capability("custom.zone_score", [
    parameter("candidates", "source_select", [], true),
    parameter("zone", "scene_resource_select", null, true),
    parameter("score", "number", 4),
    parameter("review_note", "text", null, true),
  ]),
];
const draft = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "工作区",
  description: "",
  source_type: "manual",
  media_requirement: "both",
  branches: [
    {
      key: "b",
      name: "检测零件",
      media_type: "image",
      logic: "OR",
      required_count: null,
      time: { mode: "immediate" },
      conditions: [
        {
          key: "detect",
          name: "零件",
          operator: "ATOM",
          capability_id: "target.detect",
          parameters: { targets: ["bolt"] },
          negated: false,
          children: [],
          required_count: null,
        },
      ],
    },
    {
      key: "video",
      name: "移动轨迹",
      media_type: "video",
      logic: "AND",
      required_count: null,
      time: { mode: "immediate" },
      conditions: [
        {
          key: "tracks",
          name: "跟踪",
          operator: "ATOM",
          capability_id: "motion.track",
          parameters: {},
          negated: false,
          children: [],
          required_count: null,
        },
      ],
    },
  ],
  resources: [
    {
      key: "area",
      name: "检查区",
      resource_type: "region",
      semantic_role: "user_defined",
      media_types: ["image"],
      minimum_items: 1,
    },
    {
      key: "arrow",
      name: "参考方向",
      resource_type: "direction",
      semantic_role: "user_defined",
      media_types: ["video"],
      minimum_items: 1,
    },
  ],
  scene_profiles: [],
  patterns: [],
  final_decision: {
    name: "原判定",
    combination: "OR",
    source_refs: ["branch:b"],
  },
  results: [
    {
      key: "out",
      name: "原输出",
      source_ref: "condition:detect",
      result_kind: "entities",
    },
  ],
  trigger_policy: {},
  pending_decisions: [],
});
const choice = {
  resourceKey: "area",
  capabilityId: "spatial.membership",
  sourceRef: "condition:detect",
};

it("creates an independent branch with exact manifest parameters without rewriting original logic or outputs", () => {
  const original = draft(),
    before = structuredClone(original);
  const result = buildResourceBinding(original, catalog, choice);
  expect(original).toEqual(before);
  expect(result.document.branches.slice(0, 2)).toEqual(before.branches);
  const added = result.document.branches[2];
  expect(added.media_type).toBe("image");
  expect(added.conditions[0].parameters).toEqual({
    source: "condition:detect",
    scope: "resource:area",
    inside: true,
    minimum_overlap: 30,
  });
  expect(added.conditions[0].key).toBe(result.conditionKey);
  expect(result.document.final_decision).toEqual(before.final_decision);
  expect(result.document.results).toEqual(before.results);
  expect(result.missing).toEqual([]);
});

it("uses arbitrary registered parameter names and preserves array sources and missing required fields", () => {
  const result = buildResourceBinding(draft(), catalog, {
    ...choice,
    capabilityId: "custom.zone_score",
  });
  expect(result.document.branches[2].conditions[0].parameters).toEqual({
    candidates: ["condition:detect"],
    zone: "resource:area",
    score: 4,
  });
  expect(result.missing).toEqual(["review_note"]);
});

it("binds direction resources only to a compatible video source", () => {
  const document = draft();
  expect(
    resourceBindingCapabilities(catalog, document.resources[1]).map(
      (entry) => entry.capability_id,
    ),
  ).toEqual(["motion.direction"]);
  const result = buildResourceBinding(document, catalog, {
    resourceKey: "arrow",
    capabilityId: "motion.direction",
    sourceRef: "condition:tracks",
  });
  expect(result.document.branches[2].media_type).toBe("video");
  expect(result.document.branches[2].conditions[0].parameters).toEqual({
    source: "condition:tracks",
    reference: "resource:arrow",
    angle: 60,
  });
  expect(() =>
    buildResourceBinding(document, catalog, {
      resourceKey: "arrow",
      capabilityId: "motion.direction",
      sourceRef: "condition:detect",
    }),
  ).toThrow(/兼容/);
});

it("adds to an explicitly chosen existing branch without changing its OR grouping", () => {
  const document = draft();
  const result = buildResourceBinding(document, catalog, {
    ...choice,
    branchKey: "b",
  });
  expect(result.document.branches).toHaveLength(2);
  expect(result.document.branches[0].logic).toBe("OR");
  expect(result.document.branches[0].conditions).toHaveLength(2);
  expect(result.document.branches[0].conditions[0]).toEqual(
    document.branches[0].conditions[0],
  );
});

it("rejects branch feedback, wrong media, missing resources and unregistered capabilities atomically", () => {
  const document = draft(),
    before = structuredClone(document);
  expect(() =>
    buildResourceBinding(document, catalog, {
      ...choice,
      sourceRef: "branch:b",
      branchKey: "b",
    }),
  ).toThrow(/循环/);
  expect(() =>
    buildResourceBinding(document, catalog, { ...choice, branchKey: "video" }),
  ).toThrow(/不兼容/);
  expect(() =>
    buildResourceBinding(document, catalog, {
      ...choice,
      resourceKey: "missing",
    }),
  ).toThrow(/不存在/);
  expect(() =>
    buildResourceBinding(document, catalog, {
      ...choice,
      capabilityId: "invented",
    }),
  ).toThrow(/不能使用/);
  expect(document).toEqual(before);
});

it("requires an explicit source before adding and selects the new condition for review", () => {
  const document = draft(),
    onSelect = vi.fn(),
    onClose = vi.fn();
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) =>
    change(document),
  );
  render(
    <AuthoringResourceBinding
      document={document}
      catalog={catalog}
      resourceKey="area"
      edit={edit}
      onSelect={onSelect}
      onClose={onClose}
    />,
  );
  expect(
    screen.getByRole("button", { name: "添加条件并在画布查看" }),
  ).toBeDisabled();
  expect(edit).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("使用哪个结果"), {
    target: { value: "condition:detect" },
  });
  fireEvent.click(screen.getByRole("button", { name: "添加条件并在画布查看" }));
  expect(edit).toHaveBeenCalledOnce();
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(
    document.branches[2].conditions[0].key,
  );
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.results).toHaveLength(1);
});

it("shows missing parameters and rejects a cyclic branch choice before the parent edit wrapper", () => {
  const document = draft(),
    edit = vi.fn();
  render(
    <AuthoringResourceBinding
      document={document}
      catalog={catalog}
      resourceKey="area"
      edit={edit}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("要做什么"), {
    target: { value: "custom.zone_score" },
  });
  expect(screen.getByText(/添加后还需在画布补充：review_note/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("要做什么"), {
    target: { value: "spatial.membership" },
  });
  fireEvent.change(screen.getByLabelText("使用哪个结果"), {
    target: { value: "branch:b" },
  });
  fireEvent.change(screen.getByLabelText("放在哪里"), {
    target: { value: "b" },
  });
  expect(screen.getByText(/沿用“任一满足”组合/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "添加条件并在画布查看" }));
  expect(screen.getByRole("alert")).toHaveTextContent("循环依赖");
  expect(edit).not.toHaveBeenCalled();
});

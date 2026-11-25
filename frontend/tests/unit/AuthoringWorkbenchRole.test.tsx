import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  workbenchNodeTypes,
  type WorkbenchData,
} from "../../src/components/authoring/AuthoringWorkbenchNode";
import { projectAuthoringWorkbench } from "../../src/data/authoringWorkbenchProjection";
import type { AuthoringDraft } from "../../src/data/authoringApi";

// Only the node's business grouping is under test; real handle gestures remain in browser QA.
vi.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top", Left: "left", Right: "right", Bottom: "bottom" },
  useUpdateNodeInternals: () => vi.fn(),
}));
afterEach(cleanup);
const document = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "部件检查",
  description: "",
  source_type: "manual",
  media_requirement: "image",
  branches: [
    {
      key: "parts",
      name: "部件属性",
      media_type: "image",
      logic: "AND",
      required_count: null,
      time: { mode: "immediate" },
      conditions: [
        {
          key: "input",
          name: "检测输入",
          role: "support",
          operator: "ATOM",
          capability_id: "target.detect",
          parameters: { targets: ["metal plate"] },
          negated: false,
          children: [],
          required_count: null,
        },
        {
          key: "check",
          name: "外观判断",
          operator: "ATOM",
          capability_id: "test.surface",
          parameters: { source: "condition:input" },
          negated: false,
          children: [],
          required_count: null,
        },
      ],
    },
  ],
  resources: [],
  scene_profiles: [],
  patterns: [],
  final_decision: null,
  results: [],
  trigger_policy: {},
  pending_decisions: [],
});
function show(doc: AuthoringDraft) {
  const card = projectAuthoringWorkbench(doc).cards[0];
  const data: WorkbenchData = {
    card,
    selected: "",
    choose: vi.fn(),
    chooseCondition: vi.fn(),
    chooseReference: vi.fn(),
    sources: [],
    targets: [],
    editable: false,
    choosePort: vi.fn(),
  };
  const Renderer = workbenchNodeTypes.workbench;
  render(
    <Renderer {...({ id: card.id, data } as Parameters<typeof Renderer>[0])} />,
  );
}
it("renders preparation outside the branch AND members while retaining its visible source", () => {
  show(document());
  const preparation = screen.getByRole("region", { name: "部件属性准备步骤" });
  const predicates = screen.getByLabelText("部件属性参与判断的条件");
  expect(
    within(preparation).getByRole("button", {
      name: "编辑条件：检测输入",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    within(predicates).queryByRole("button", {
      name: "编辑条件：检测输入",
      exact: true,
    }),
  ).toBeNull();
  expect(
    within(predicates).getByRole("button", {
      name: "编辑条件：外观判断",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    within(predicates).getByRole("button", {
      name: "定位来源：部件属性 / 检测输入",
      exact: true,
    }),
  ).toBeVisible();
});
it("does not display an AND membership bracket when only preparation nodes exist", () => {
  const doc = document();
  doc.branches[0].conditions.pop();
  show(doc);
  expect(
    screen.getByText("尚无参与判断的条件，请明确选择判断步骤。", {
      exact: true,
    }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "编辑部件属性逻辑组合", exact: true }),
  ).toBeNull();
});

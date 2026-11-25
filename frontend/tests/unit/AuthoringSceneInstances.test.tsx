import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { AuthoringScenes } from "../../src/components/authoring/AuthoringScenes";
import type { AuthoringDraft } from "../../src/data/authoringApi";
import * as sceneImageHook from "../../src/hooks/useSceneImage";

const dialogPrototype = HTMLDialogElement.prototype;
const originalShow = Object.getOwnPropertyDescriptor(
  dialogPrototype,
  "showModal",
);
const originalClose = Object.getOwnPropertyDescriptor(dialogPrototype, "close");
beforeAll(() => {
  Object.defineProperty(dialogPrototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(dialogPrototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});
afterAll(() => {
  if (originalShow)
    Object.defineProperty(dialogPrototype, "showModal", originalShow);
  else Reflect.deleteProperty(dialogPrototype, "showModal");
  if (originalClose)
    Object.defineProperty(dialogPrototype, "close", originalClose);
  else Reflect.deleteProperty(dialogPrototype, "close");
});
beforeEach(() => {
  vi.spyOn(sceneImageHook, "useSceneImage").mockReturnValue({
    preview: {
      url: "blob:original",
      hash: "a".repeat(64),
      width: 1000,
      height: 700,
      name: "original.png",
    },
    error: "",
    notice: "",
    uploading: false,
    restoring: false,
    failedFile: null,
    unassigned: false,
    load: vi.fn(),
    retry: vi.fn(),
    reload: vi.fn(),
  });
  vi.stubGlobal(
    "DOMPoint",
    class {
      constructor(
        public x: number,
        public y: number,
      ) {}
      matrixTransform() {
        return this;
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const triangle = [
  [0.1, 0.1],
  [0.8, 0.1],
  [0.8, 0.8],
];
const draft = (type: "region" | "direction" = "region"): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "自建技能",
  description: "",
  source_type: "manual",
  media_requirement: "image",
  branches: [],
  patterns: [],
  results: [],
  final_decision: null,
  pending_decisions: [],
  trigger_policy: {},
  resources: [
    {
      key: "area",
      name: "检查范围",
      resource_type: type,
      semantic_role: "user_defined",
      media_types: ["image"],
      minimum_items: 1,
    },
  ],
  scene_profiles: [
    {
      scene_profile_id: "scene",
      display_name: "当前场景",
      media_fingerprint: "a".repeat(64),
      collections: [
        {
          requirement_id: "area",
          completed: true,
          items: [
            {
              resource_id: "first",
              resource_type: type,
              display_name: "检查范围",
              semantic_role: "user_defined",
              geometry: {
                coordinate_space: "normalized",
                points: type === "region" ? triangle : triangle.slice(0, 2),
                source_width: 1000,
                source_height: 700,
              },
            },
          ],
        },
      ],
    },
  ],
});
function mount(initial: AuthoringDraft, compact: boolean) {
  let current = structuredClone(initial);
  let edits = 0;
  function Host() {
    const [document, setDocument] = useState(current);
    const [selected, setSelected] = useState("");
    const [history, setHistory] = useState<AuthoringDraft[]>([]);
    return (
      <>
        <button
          onClick={() => {
            const previous = history.at(-1);
            if (previous) {
              current = previous;
              setDocument(previous);
              setHistory(history.slice(0, -1));
            }
          }}
        >
          撤销草稿修改
        </button>
        <AuthoringScenes
          compact={compact}
          document={document}
          focus=""
          onFocus={vi.fn()}
          selectedResource={selected}
          onSelectResource={setSelected}
          edit={(change) => {
            const next = structuredClone(document);
            change(next);
            edits += 1;
            setHistory([...history, document]);
            current = next;
            setDocument(next);
          }}
        />
      </>
    );
  }
  render(<Host />);
  return { current: () => current, edits: () => edits };
}
function drawPoint(x = 200, y = 140) {
  const canvas = screen.getByRole("img", { name: "原图归一化标注画布" });
  Object.defineProperty(canvas, "getScreenCTM", {
    configurable: true,
    value: () => ({ inverse: () => ({}) }),
  });
  fireEvent.click(canvas, { clientX: x, clientY: y });
}

it.each([true, false])(
  "primary Add region reuses the selected rules and preserves the first polygon (compact=%s)",
  (compact) => {
    const initial = draft();
    const host = mount(initial, compact);
    expect(host.edits()).toBe(0);
    fireEvent.click(
      screen.getByRole("button", { name: "添加区域", exact: true }),
    );
    drawPoint(500, 150);
    drawPoint(800, 150);
    drawPoint(800, 550);
    fireEvent.click(
      screen.getByRole("button", { name: "标注完成", exact: true }),
    );
    expect(host.current().resources).toEqual(initial.resources);
    const collection = host.current().scene_profiles[0].collections[0];
    expect(collection.items).toHaveLength(2);
    expect(collection.items[0]).toEqual(
      initial.scene_profiles[0].collections[0].items[0],
    );
    expect(collection.items[1].display_name).toBe("检查范围 2");
    expect(collection.completed).toBe(true);
    expect(host.current().branches).toEqual(initial.branches);
  },
);

it("moves an unused already drawn area only after an explicit target rule and confirmation, with undo", () => {
  const initial = draft();
  initial.branches.push({
    key: "b",
    name: "区域判断",
    media_type: "image",
    logic: "AND",
    required_count: null,
    time: { mode: "immediate" },
    conditions: [
      {
        key: "count",
        name: "每块区域数量",
        operator: "ATOM",
        capability_id: "measure.count",
        parameters: { scope: "resource:area", group_by: "region" },
        children: [],
        negated: false,
        required_count: null,
      },
    ],
  });
  initial.resources.push({
    ...initial.resources[0],
    key: "unused",
    name: "另一块区域",
  });
  initial.scene_profiles[0].collections.push({
    requirement_id: "unused",
    completed: true,
    items: [
      {
        ...initial.scene_profiles[0].collections[0].items[0],
        resource_id: "second",
        display_name: "另一块区域",
      },
    ],
  });
  const host = mount(initial, false);
  expect(host.edits()).toBe(0);
  fireEvent.click(
    screen.getByRole("button", { name: "选择资源：另一块区域", exact: true }),
  );
  expect(host.edits()).toBe(0);
  fireEvent.click(
    screen.getByRole("button", { name: "复用已有区域规则", exact: true }),
  );
  const dialog = screen.getByRole("dialog", { name: "将当前区域用于已有规则" });
  expect(
    within(dialog).getByRole("button", { name: "确认加入" }),
  ).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText("当前区域复用哪套规则"), {
    target: { value: "area" },
  });
  expect(dialog).toHaveTextContent("每块区域数量");
  expect(host.edits()).toBe(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "确认加入" }));
  expect(
    host
      .current()
      .scene_profiles[0].collections[0].items.map((entry) => entry.resource_id),
  ).toEqual(["first", "second"]);
  expect(
    screen.queryByRole("button", { name: "选择资源：另一块区域", exact: true }),
  ).toBeNull();
  expect(
    within(screen.getByRole("combobox", { name: "当前区域或方向" })).getByRole(
      "option",
      { name: "另一块区域", exact: true },
    ),
  ).toBeInTheDocument();
  expect(host.current().branches).toEqual(initial.branches);
  fireEvent.click(screen.getByRole("button", { name: "撤销草稿修改" }));
  expect(host.current()).toEqual(initial);
});

it("drawing a direction from a selected region binds exactly that region in the existing direction rule", () => {
  const initial = draft();
  initial.media_requirement = "video";
  initial.resources[0].media_types = ["video"];
  initial.resources.push({
    ...initial.resources[0],
    key: "arrows",
    name: "正常通行方向",
    resource_type: "direction",
    paired_region_key: "area",
  });
  const host = mount(initial, false);
  fireEvent.click(
    screen.getByRole("button", { name: "为当前区域画方向", exact: true }),
  );
  drawPoint(200, 150);
  drawPoint(200, 550);
  fireEvent.click(
    screen.getByRole("button", { name: "标注完成", exact: true }),
  );
  const arrows = host
    .current()
    .scene_profiles[0].collections.find(
      (entry) => entry.requirement_id === "arrows",
    )!;
  expect(arrows.items[0].paired_resource_id).toBe("first");
  expect(arrows.items[0].geometry.points).toEqual([
    [0.2, 150 / 700],
    [0.2, 550 / 700],
  ]);
  expect(arrows.completed).toBe(true);
  expect(host.current().resources).toEqual(initial.resources);
  expect(host.current().branches).toEqual(initial.branches);
});

it.each([true, false])(
  "selects a genuinely new empty region and immediately draws only into it (compact=%s)",
  (compact) => {
    const initial = draft();
    const host = mount(initial, compact);
    const add = screen.getByRole("button", {
      name: "再画一块区域",
      exact: true,
    });
    expect(add.closest("details")).toBeNull();
    fireEvent.click(add);
    const collection = host.current().scene_profiles[0].collections[0];
    expect(host.current().resources).toEqual(initial.resources);
    expect(collection.completed).toBe(false);
    expect(collection.items).toHaveLength(2);
    expect(collection.items[1].geometry.points).toEqual([]);
    const picker = screen.getByRole("combobox", {
      name: "正在编辑哪一处",
      exact: true,
    });
    expect(picker.closest("details")).toBeNull();
    expect(picker).toHaveValue(collection.items[1].resource_id);
    expect(
      within(picker).getByRole("option", { selected: true }),
    ).toHaveTextContent("第2块区域（尚未绘制）");
    expect(
      screen.getByRole("img", { name: "原图归一化标注画布" }),
    ).toHaveAttribute("data-drawing", "true");
    expect(
      screen.getByRole("button", { name: "标注完成", exact: true }),
    ).toBeDisabled();
    drawPoint();
    expect(
      host.current().scene_profiles[0].collections[0].items[0].geometry.points,
    ).toEqual(triangle);
    expect(
      host.current().scene_profiles[0].collections[0].items[1].geometry.points,
    ).toEqual([[0.2, 0.2]]);
    fireEvent.change(picker, { target: { value: "first" } });
    expect(picker).toHaveValue("first");
    expect(
      screen.getByRole("img", { name: "原图归一化标注画布" }),
    ).toHaveAttribute("data-drawing", "false");
  },
);

it.each([true, false])(
  "uses direction wording and deletes just the selected direction after confirmation (compact=%s)",
  (compact) => {
    const initial = draft("direction");
    const host = mount(initial, compact);
    fireEvent.click(
      screen.getByRole("button", { name: "再画一条方向", exact: true }),
    );
    const secondId =
      host.current().scene_profiles[0].collections[0].items[1].resource_id;
    fireEvent.click(
      screen.getByRole("button", { name: "删除当前这条方向", exact: true }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "删除当前标注",
      exact: true,
    });
    expect(dialog).toHaveTextContent("当前场景 / 检查范围 · 第2条方向");
    expect(
      host.current().scene_profiles[0].collections[0].items[1].resource_id,
    ).toBe(secondId);
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "仅删除这处标注",
        exact: true,
      }),
    );
    expect(host.current().scene_profiles[0].collections[0].items).toEqual(
      initial.scene_profiles[0].collections[0].items,
    );
    expect(host.current().scene_profiles[0].collections[0].completed).toBe(
      false,
    );
    expect(host.current().resources).toEqual(initial.resources);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "撤销草稿修改", exact: true }),
    );
    expect(host.current().scene_profiles[0].collections[0].items).toHaveLength(
      2,
    );
  },
);

it.each([true, false])(
  "keeps cancellation read-only and leaves an empty collection drawable after its last region is removed (compact=%s)",
  (compact) => {
    const initial = draft();
    const other = structuredClone(initial.scene_profiles[0]);
    other.scene_profile_id = "other";
    other.display_name = "其他场景";
    initial.scene_profiles.push(other);
    const host = mount(initial, compact);
    const remove = screen.getByRole("button", {
      name: "删除当前这块区域",
      exact: true,
    });
    fireEvent.click(remove);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "取消",
        exact: true,
      }),
    );
    expect(host.edits()).toBe(0);
    expect(host.current()).toEqual(initial);
    fireEvent.click(remove);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "关闭对话框",
        exact: true,
      }),
    );
    expect(host.edits()).toBe(0);
    fireEvent.click(remove);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("最后一处标注");
    expect(dialog).toHaveTextContent("撤销");
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "仅删除这处标注",
        exact: true,
      }),
    );
    expect(host.current().scene_profiles[0].collections[0]).toEqual({
      requirement_id: "area",
      completed: false,
      items: [],
    });
    expect(host.current().scene_profiles[1]).toEqual(initial.scene_profiles[1]);
    expect(host.current().resources).toEqual(initial.resources);
    expect(
      screen.getByRole("button", { name: "标注完成", exact: true }),
    ).toBeDisabled();
    drawPoint();
    expect(host.current().scene_profiles[0].collections[0].items).toHaveLength(
      1,
    );
    expect(
      host.current().scene_profiles[0].collections[0].items[0].geometry.points,
    ).toEqual([[0.2, 0.2]]);
    expect(host.current().scene_profiles[0].collections[0].completed).toBe(
      false,
    );
  },
);

it("previews paired direction impact and preserves direction geometry, pairing and condition references", () => {
  const initial = draft();
  initial.resources.push({
    ...initial.resources[0],
    key: "direction",
    name: "车流方向",
    resource_type: "direction",
    paired_region_key: "area",
  });
  initial.scene_profiles[0].collections.push({
    requirement_id: "direction",
    completed: true,
    items: [
      {
        ...initial.scene_profiles[0].collections[0].items[0],
        resource_id: "arrow",
        resource_type: "direction",
        display_name: "车流方向",
        paired_resource_id: "first",
        geometry: { points: triangle.slice(0, 2) },
      },
    ],
  });
  const otherScene = structuredClone(initial.scene_profiles[0]);
  otherScene.scene_profile_id = "other-scene";
  otherScene.display_name = "另一张图片";
  initial.scene_profiles.push(otherScene);
  initial.branches.push({
    key: "branch",
    name: "区域判断",
    media_type: "image",
    logic: "AND",
    conditions: [
      {
        key: "condition",
        name: "区域内目标",
        operator: "ATOM",
        capability_id: "spatial.membership",
        parameters: { regions: "resource:area" },
        negated: false,
        children: [],
        required_count: null,
      },
    ],
    required_count: null,
    time: { mode: "immediate" },
  });
  const host = mount(initial, false);
  fireEvent.click(
    screen.getByRole("button", { name: "删除当前这块区域", exact: true }),
  );
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "当前场景 / 车流方向 · 第1条方向",
  );
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
  expect(dialog).not.toHaveTextContent("另一张图片 / 车流方向");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "仅删除这处标注", exact: true }),
  );
  expect(host.current().scene_profiles[0].collections[1]).toEqual(
    initial.scene_profiles[0].collections[1],
  );
  expect(host.current().branches).toEqual(initial.branches);
  expect(host.current().resources).toEqual(initial.resources);
  expect(host.current().scene_profiles[1]).toEqual(otherScene);
});

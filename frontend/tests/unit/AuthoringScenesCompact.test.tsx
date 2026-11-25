import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthoringScenes } from "../../src/components/authoring/AuthoringScenes";
import type { AuthoringDraft } from "../../src/data/authoringApi";
import { imageRuns } from "../../src/data/imageRuns";

// Controlled image decoding tests UI state and draft edits, not real image fidelity.
const hash = "a".repeat(64);
const triangle = [
  [0.1, 0.1],
  [0.8, 0.1],
  [0.8, 0.8],
];
const originalURL = URL;
const revoke = vi.fn();
const draft = (): AuthoringDraft => ({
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
      name: "检查区域",
      resource_type: "region",
      semantic_role: "user_defined",
      media_types: ["image"],
      minimum_items: 1,
    },
  ],
  scene_profiles: [
    {
      scene_profile_id: "scene",
      display_name: "当前场景",
      media_fingerprint: hash,
      collections: [
        {
          requirement_id: "area",
          completed: true,
          items: [
            {
              resource_id: "one",
              resource_type: "region",
              display_name: "检查区域",
              semantic_role: "user_defined",
              geometry: {
                points: triangle,
                coordinate_space: "normalized",
                source_width: 640,
                source_height: 480,
              },
            },
          ],
        },
      ],
    },
  ],
});

beforeEach(() => {
  vi.spyOn(imageRuns, "upload").mockResolvedValue({
    media_id: `media_${"1".repeat(32)}`,
    sha256: hash,
    pixel_image_sha256: "c".repeat(64),
    width: 640,
    height: 480,
    bytes: 2,
  });
  revoke.mockClear();
  vi.stubGlobal(
    "URL",
    class extends originalURL {
      static createObjectURL = vi.fn(() => "blob:actual-local-upload");
      static revokeObjectURL = revoke;
    },
  );
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      naturalWidth = 640;
      naturalHeight = 480;
      async decode() {}
    },
  );
  vi.stubGlobal("crypto", {
    randomUUID: () => "12345678-1234-1234-1234-123456789abc",
    subtle: { digest: vi.fn(async () => new Uint8Array(32).fill(0xaa).buffer) },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function chooseImage() {
  const file = new File(["controlled image bytes"], "my-picture.png", {
    type: "image/png",
  });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => new Uint8Array([1, 2]).buffer,
  });
  fireEvent.change(screen.getByLabelText("标注图片"), {
    target: { files: [file] },
  });
  return file;
}
async function upload() {
  chooseImage();
  await waitFor(() =>
    expect(
      screen
        .getByRole("img", { name: "原图归一化标注画布" })
        .querySelector("image"),
    ).toHaveAttribute("href", "blob:actual-local-upload"),
  );
  // A decoded local preview alone is not ready: the upload must also settle.
  await screen.findByText(/原图已关联到草稿|新图片已上传，但没有覆盖原场景/);
}

describe("compact scene preview uses the same draft and actual selected media", () => {
  it("starts empty after reload and requires the original image without a demo fallback", () => {
    const doc = draft(),
      edit = vi.fn();
    render(
      <AuthoringScenes
        document={doc}
        edit={edit}
        focus=""
        onFocus={vi.fn()}
        compact
      />,
    );
    expect(screen.getByText("重新选择标注原图")).toBeVisible();
    expect(
      screen.queryByRole("img", { name: "原图归一化标注画布" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "标注完成" })).toBeDisabled();
    expect(edit).not.toHaveBeenCalled();
    expect(
      doc.scene_profiles[0].collections[0].items[0].geometry.points,
    ).toEqual(triangle);
  });

  it("shows all current-scene shapes and selects resources without modifying the draft", async () => {
    const doc = draft(),
      edit = vi.fn(),
      select = vi.fn();
    doc.resources.push({
      key: "direction",
      name: "参考方向",
      resource_type: "direction",
      semantic_role: "user_defined",
      media_types: ["image"],
      minimum_items: 1,
    });
    doc.scene_profiles[0].collections.push({
      requirement_id: "direction",
      completed: true,
      items: [
        {
          resource_id: "arrow",
          resource_type: "direction",
          display_name: "参考方向",
          semantic_role: "user_defined",
          geometry: {
            points: [
              [0.2, 0.4],
              [0.6, 0.4],
            ],
          },
        },
      ],
    });
    const before = structuredClone(doc);
    render(
      <AuthoringScenes
        document={doc}
        edit={edit}
        focus=""
        onFocus={vi.fn()}
        compact
        onSelectResource={select}
      />,
    );
    await upload();
    expect(edit).toHaveBeenCalledTimes(1);
    const associated = structuredClone(doc);
    edit.mock.calls[0][0](associated);
    expect(associated.scene_profiles[0].source_image).toMatchObject({
      media_id: `media_${"1".repeat(32)}`,
      sha256: hash,
      name: "my-picture.png",
    });
    expect(associated.scene_profiles[0].collections).toEqual(
      before.scene_profiles[0].collections,
    );
    edit.mockClear();
    const svg = screen.getByRole("img", { name: "原图归一化标注画布" });
    expect(svg.querySelectorAll("polygon")).toHaveLength(1);
    expect(svg.querySelectorAll("polyline")).toHaveLength(1);
    fireEvent.click(screen.getByLabelText("选择参考方向"));
    expect(select).toHaveBeenLastCalledWith("direction");
    expect(edit).not.toHaveBeenCalled();
    expect(doc).toEqual(before);
  });

  it("keeps the loaded blob when the same instance switches between compact and full scene views", async () => {
    const props = {
      document: draft(),
      edit: vi.fn(),
      focus: "",
      onFocus: vi.fn(),
    };
    const view = render(<AuthoringScenes {...props} compact />);
    await upload();
    view.rerender(<AuthoringScenes {...props} compact={false} />);
    expect(
      screen
        .getByRole("img", { name: "原图归一化标注画布" })
        .querySelector("image"),
    ).toHaveAttribute("href", "blob:actual-local-upload");
    view.rerender(<AuthoringScenes {...props} compact />);
    expect(revoke).not.toHaveBeenCalled();
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:actual-local-upload");
  });

  it("does not overlay or complete saved coordinates on a different image", async () => {
    const doc = draft(),
      edit = vi.fn();
    doc.scene_profiles[0].media_fingerprint = "b".repeat(64);
    render(
      <AuthoringScenes
        document={doc}
        edit={edit}
        focus=""
        onFocus={vi.fn()}
        compact
      />,
    );
    await upload();
    expect(screen.getByRole("alert")).toHaveTextContent("原图不一致");
    expect(
      screen
        .getByRole("img", { name: "原图归一化标注画布" })
        .querySelectorAll("polygon"),
    ).toHaveLength(0);
    expect(screen.getByRole("button", { name: "继续标注" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "标注完成" })).toBeDisabled();
    expect(edit).not.toHaveBeenCalled();
  });

  it.each(["dimensions", "unbound"])(
    "blocks %s conflicts without rebinding stored geometry to the upload",
    async (conflict) => {
      const doc = draft(),
        edit = vi.fn();
      if (conflict === "dimensions")
        doc.scene_profiles[0].collections[0].items[0].geometry.source_width = 1280;
      else doc.scene_profiles[0].media_fingerprint = null;
      const before = structuredClone(doc);
      render(
        <AuthoringScenes
          document={doc}
          edit={edit}
          focus=""
          onFocus={vi.fn()}
          compact
        />,
      );
      await upload();
      expect(screen.getByRole("alert")).toHaveTextContent(
        conflict === "dimensions" ? "尺寸" : "缺少原图绑定",
      );
      expect(
        screen
          .getByRole("img", { name: "原图归一化标注画布" })
          .querySelectorAll("polygon"),
      ).toHaveLength(0);
      expect(screen.getByRole("button", { name: "标注完成" })).toBeDisabled();
      expect(doc).toEqual(before);
      expect(edit).not.toHaveBeenCalled();
    },
  );

  it("never borrows another scene completion or ignores an unfinished second instance", async () => {
    const doc = draft(),
      other = structuredClone(doc.scene_profiles[0]);
    other.scene_profile_id = "other";
    other.display_name = "其他场景";
    doc.scene_profiles.push(other);
    doc.scene_profiles[0].collections[0].completed = false;
    doc.scene_profiles[0].collections[0].items.push({
      ...structuredClone(doc.scene_profiles[0].collections[0].items[0]),
      resource_id: "unfinished",
      geometry: { points: [] },
    });
    render(
      <AuthoringScenes
        document={doc}
        edit={vi.fn()}
        focus=""
        onFocus={vi.fn()}
        compact
      />,
    );
    await upload();
    expect(
      screen.getByRole("button", { name: /检查区域.*待标注/ }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "标注完成" })).toBeDisabled();
    expect(doc.active_scene_profile_id).toBeUndefined();
  });

  it("blocks completion after a failed upload until retry succeeds or selection is abandoned", async () => {
    const doc = draft(),
      edit = vi.fn(),
      pending = vi.fn();
    vi.mocked(imageRuns.upload).mockRejectedValueOnce(Error("本机上传失败"));
    render(
      <AuthoringScenes
        document={doc}
        edit={edit}
        focus=""
        onFocus={vi.fn()}
        onMediaPending={pending}
        compact
      />,
    );
    chooseImage();
    await screen.findByText(/本机上传失败.*原图尚未关联成功/);
    expect(screen.getByRole("button", { name: "标注完成" })).toBeDisabled();
    expect(pending).toHaveBeenLastCalledWith(true);
    expect(edit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重新上传原图" }));
    await screen.findByText(/原图已关联到草稿/);
    expect(imageRuns.upload).toHaveBeenCalledTimes(2);
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(edit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "标注完成" })).toBeEnabled();

    vi.mocked(imageRuns.upload).mockRejectedValueOnce(Error("再次上传失败"));
    edit.mockClear();
    chooseImage();
    await screen.findByText(/再次上传失败.*原图尚未关联成功/);
    fireEvent.click(screen.getByRole("button", { name: "放弃本次图片选择" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("img", { name: "原图归一化标注画布" }),
      ).toBeNull(),
    );
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(edit).not.toHaveBeenCalled();
    expect(
      doc.scene_profiles[0].collections[0].items[0].geometry.points,
    ).toEqual(triangle);
  });

  it.each(["discard", "new scene"])(
    "keeps a successfully uploaded mismatched image pending until %s is explicitly chosen",
    async (action) => {
      let current = draft();
      current.scene_profiles[0].media_fingerprint = "b".repeat(64);
      const original = structuredClone(current.scene_profiles[0]),
        pending = vi.fn(),
        edits = vi.fn();
      function Host() {
        const [doc, setDoc] = useState(current);
        return (
          <AuthoringScenes
            compact
            document={doc}
            focus=""
            onFocus={vi.fn()}
            onMediaPending={pending}
            edit={(change) => {
              edits();
              current = structuredClone(doc);
              change(current);
              setDoc(current);
            }}
          />
        );
      }
      render(<Host />);
      await upload();
      expect(pending).toHaveBeenLastCalledWith(true);
      expect(screen.getByRole("button", { name: "标注完成" })).toBeDisabled();
      expect(screen.queryByRole("button", { name: "重新上传原图" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "放弃本次图片选择" }),
      ).toBeEnabled();
      expect(edits).not.toHaveBeenCalled();
      expect(current.scene_profiles[0]).toEqual(original);

      if (action === "discard") {
        fireEvent.click(
          screen.getByRole("button", { name: "放弃本次图片选择" }),
        );
        await waitFor(() =>
          expect(
            screen.queryByRole("img", { name: "原图归一化标注画布" }),
          ).toBeNull(),
        );
        expect(current.scene_profiles).toHaveLength(1);
        expect(edits).not.toHaveBeenCalled();
      } else {
        fireEvent.click(screen.getByText("场景与标注设置"));
        fireEvent.click(screen.getByRole("button", { name: "新建标注场景" }));
        await waitFor(() => expect(pending).toHaveBeenLastCalledWith(false));
        expect(current.scene_profiles).toHaveLength(2);
        expect(current.scene_profiles[1].source_image).toMatchObject({
          media_id: `media_${"1".repeat(32)}`,
          sha256: hash,
          name: "my-picture.png",
        });
        expect(current.scene_profiles[1].collections).toEqual([]);
        expect(
          screen
            .getByRole("img", { name: "原图归一化标注画布" })
            .querySelector("image"),
        ).toHaveAttribute("href", "blob:actual-local-upload");
        expect(revoke).not.toHaveBeenCalled();
        expect(edits).toHaveBeenCalledTimes(1);
      }
      expect(pending).toHaveBeenLastCalledWith(false);
      expect(current.scene_profiles[0]).toEqual(original);
      expect(imageRuns.upload).toHaveBeenCalledTimes(1);
    },
  );

  it("draws normalized coordinates and marks only the current draft complete, without saving", async () => {
    let current = draft();
    current.scene_profiles[0].media_fingerprint = null;
    current.scene_profiles[0].collections = [];
    const saved = vi.fn();
    vi.stubGlobal("fetch", saved);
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
    function Host() {
      const [doc, setDoc] = useState(current);
      return (
        <AuthoringScenes
          compact
          document={doc}
          focus=""
          onFocus={vi.fn()}
          edit={(change) => {
            current = structuredClone(doc);
            change(current);
            setDoc(current);
          }}
        />
      );
    }
    render(<Host />);
    await upload();
    await waitFor(() =>
      expect(current.scene_profiles[0].source_image).toMatchObject({
        media_id: `media_${"1".repeat(32)}`,
        sha256: hash,
        width: 640,
        height: 480,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "开始标注" }));
    const svg = screen.getByRole("img", { name: "原图归一化标注画布" });
    Object.defineProperty(svg, "getScreenCTM", {
      value: () => ({ inverse: () => ({}) }),
    });
    for (const [x, y] of [
      [64, 48],
      [512, 48],
      [512, 384],
    ])
      fireEvent.click(svg, { clientX: x, clientY: y });
    fireEvent.click(screen.getByRole("button", { name: "标注完成" }));
    expect(current.scene_profiles[0].media_fingerprint).toBe(hash);
    expect(current.scene_profiles[0].collections[0].completed).toBe(true);
    expect(
      current.scene_profiles[0].collections[0].items[0].geometry,
    ).toMatchObject({
      points: triangle,
      source_width: 640,
      source_height: 480,
    });
    expect(saved).not.toHaveBeenCalled();
  });
});

it.each([true, false])(
  "restarts annotation on a replacement image in compact=%s without copying old geometry",
  async (compact) => {
    let current = draft();
    current.scene_profiles[0].media_fingerprint = "b".repeat(64);
    const original = structuredClone(current.scene_profiles[0]);
    const selected = vi.fn();
    const pending = vi.fn();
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
    function Host() {
      const [doc, setDoc] = useState(current);
      return (
        <AuthoringScenes
          compact={compact}
          document={doc}
          focus=""
          onFocus={vi.fn()}
          onImageSelected={selected}
          onMediaPending={pending}
          edit={(change) => {
            current = structuredClone(doc);
            change(current);
            setDoc(current);
          }}
        />
      );
    }
    render(<Host />);
    await upload();
    expect(selected).not.toHaveBeenCalled();
    expect(pending).toHaveBeenLastCalledWith(true);
    fireEvent.click(
      screen.getByRole("button", { name: "在新图片上重新标注", exact: true }),
    );
    await waitFor(() => expect(pending).toHaveBeenLastCalledWith(false));
    expect(current.scene_profiles).toHaveLength(2);
    expect(current.scene_profiles[0]).toEqual(original);
    const replacement = current.scene_profiles[1];
    expect(replacement.collections).toEqual([]);
    expect(current.active_scene_profile_id).toBe(replacement.scene_profile_id);
    expect(selected).toHaveBeenCalledWith(
      replacement.source_image,
      replacement.scene_profile_id,
    );
    const svg = screen.getByRole("img", { name: "原图归一化标注画布" });
    expect(svg).toHaveAttribute("data-drawing", "true");
    expect(svg.querySelectorAll("polygon")).toHaveLength(0);
    Object.defineProperty(svg, "getScreenCTM", {
      value: () => ({ inverse: () => ({}) }),
    });
    for (const [x, y] of [
      [64, 48],
      [512, 48],
      [512, 384],
    ])
      fireEvent.click(svg, { clientX: x, clientY: y });
    fireEvent.click(
      screen.getByRole("button", { name: "标注完成", exact: true }),
    );
    expect(current.scene_profiles[1].collections[0]).toMatchObject({
      requirement_id: "area",
      completed: true,
    });
    expect(
      current.scene_profiles[1].collections[0].items[0].geometry.points,
    ).toEqual(triangle);
    expect(current.scene_profiles[0]).toEqual(original);
    expect(imageRuns.upload).toHaveBeenCalledTimes(1);
  },
);

it("starts a new compact region immediately even when the linked canvas selects that resource", async () => {
  let current = draft();
  current.resources = [];
  current.scene_profiles[0].media_fingerprint = null;
  current.scene_profiles[0].collections = [];
  function Host() {
    const [doc, setDoc] = useState(current);
    const [selected, setSelected] = useState("");
    return (
      <AuthoringScenes
        compact
        document={doc}
        focus=""
        selectedResource={selected}
        onSelectResource={setSelected}
        onFocus={vi.fn()}
        edit={(change) => {
          current = structuredClone(doc);
          change(current);
          setDoc(current);
        }}
      />
    );
  }
  render(<Host />);
  await upload();
  fireEvent.click(
    screen.getByRole("button", { name: "添加区域", exact: true }),
  );
  expect(current.resources).toHaveLength(1);
  expect(
    screen.getByRole("img", { name: "原图归一化标注画布" }),
  ).toHaveAttribute("data-drawing", "true");
  expect(
    screen.getByRole("button", { name: "停止绘制", exact: true }),
  ).toBeEnabled();
});

it("links a region to its actual editable condition and offers the parent binding action", async () => {
  const current = draft();
  current.branches = [
    {
      key: "people",
      name: "人员",
      media_type: "image",
      logic: "AND",
      required_count: null,
      time: { mode: "immediate" },
      conditions: [
        {
          key: "inside",
          name: "区域内人员",
          operator: "ATOM",
          capability_id: "spatial.membership",
          parameters: { regions: "resource:area" },
          negated: false,
          children: [],
          required_count: null,
        },
      ],
    },
  ];
  const focus = vi.fn(),
    bind = vi.fn(),
    selected = vi.fn();
  render(
    <AuthoringScenes
      compact
      document={current}
      edit={vi.fn()}
      focus=""
      onFocus={focus}
      onBindCondition={bind}
      onImageSelected={selected}
    />,
  );
  await upload();
  expect(selected).toHaveBeenCalledTimes(1);
  fireEvent.click(
    screen.getByRole("button", { name: "编辑条件：区域内人员", exact: true }),
  );
  expect(focus).toHaveBeenLastCalledWith("inside");
  fireEvent.click(
    screen.getByRole("button", { name: "关联其它条件", exact: true }),
  );
  expect(bind).toHaveBeenCalledWith("area");
});

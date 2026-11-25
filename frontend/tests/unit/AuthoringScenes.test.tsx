import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { AuthoringScenes } from "../../src/components/authoring/AuthoringScenes";
import type { AuthoringDraft } from "../../src/data/authoringApi";
import * as sceneImageHook from "../../src/hooks/useSceneImage";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("selects a runtime scene explicitly without merging or changing other geometry", () => {
  const doc = document([
    [0, 0],
    [1, 0],
    [0, 1],
  ]);
  doc.scene_profiles.push({
    ...structuredClone(doc.scene_profiles[0]),
    scene_profile_id: "s2",
    display_name: "场景2",
  });
  const before = structuredClone(doc.scene_profiles);
  render(
    <AuthoringScenes
      document={doc}
      edit={(change) => change(doc)}
      focus="s2"
      onFocus={vi.fn()}
    />,
  );
  expect(screen.getByText(/尚未选择，多个场景不会自动合并/)).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "将当前场景用于图片运行" }),
  );
  expect(doc.active_scene_profile_id).toBe("s2");
  expect(doc.scene_profiles).toEqual(before);
});
const document = (points: unknown) =>
  ({
    resources: [
      {
        key: "r",
        name: "区域",
        resource_type: "region",
        semantic_role: "test",
        media_types: ["image"],
        minimum_items: 1,
      },
    ],
    scene_profiles: [
      {
        scene_profile_id: "s",
        display_name: "场景",
        media_fingerprint: "a".repeat(64),
        collections: [
          {
            requirement_id: "r",
            completed: true,
            items: [
              {
                resource_id: "i",
                resource_type: "region",
                display_name: "区域",
                semantic_role: "test",
                geometry: { coordinate_space: "normalized", points },
              },
            ],
          },
        ],
      },
    ],
  }) as unknown as AuthoringDraft;
it("keeps malformed imported geometry inspectable without changing raw coordinates", () => {
  const doc = document([null, ["bad", 1], [0.1, 0.2]]);
  render(
    <AuthoringScenes
      document={doc}
      edit={vi.fn()}
      focus="r"
      onFocus={vi.fn()}
    />,
  );
  expect(screen.getByRole("img", { name: "原图归一化标注画布" })).toBeVisible();
  expect(screen.getByText(/原坐标含无效点/)).toBeVisible();
  expect(doc.scene_profiles[0].collections[0].items[0].geometry.points).toEqual(
    [null, ["bad", 1], [0.1, 0.2]],
  );
});
it("missing preview is not incorrectly described as a different image", () => {
  render(
    <AuthoringScenes
      document={document([
        [0.1, 0.1],
        [0.8, 0.1],
        [0.8, 0.8],
      ])}
      edit={vi.fn()}
      focus="r"
      onFocus={vi.fn()}
    />,
  );
  expect(screen.getByText(/尚未加载原图/)).toBeVisible();
  expect(screen.queryByText(/指纹不一致/)).toBeNull();
});

it("opens completed full-scene geometry in selection mode and preserves it until explicit editing", () => {
  const doc = document([
    [0.1, 0.1],
    [0.8, 0.1],
    [0.8, 0.8],
  ]);
  const load = vi.fn();
  vi.spyOn(sceneImageHook, "useSceneImage").mockReturnValue({
    preview: {
      url: "blob:controlled-original",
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
    load,
    retry: vi.fn(),
    reload: vi.fn(),
  });
  const before = structuredClone(doc.scene_profiles[0].collections);
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) => change(doc));
  render(
    <AuthoringScenes document={doc} edit={edit} focus="r" onFocus={vi.fn()} />,
  );
  const canvas = screen.getByRole("img", { name: "原图归一化标注画布" });
  expect(canvas).toHaveAttribute("data-drawing", "false");
  expect(edit).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "继续标注", exact: true }),
  );
  expect(canvas).toHaveAttribute("data-drawing", "true");
  fireEvent.click(
    screen.getByRole("button", { name: "标注完成", exact: true }),
  );
  expect(canvas).toHaveAttribute("data-drawing", "false");
  expect(doc.scene_profiles[0].collections).toEqual(before);
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("场景设置", { exact: true }));
  fireEvent.change(screen.getByLabelText("场景名称", { exact: true }), {
    target: { value: "重新命名场景" },
  });
  expect(doc.scene_profiles[0].display_name).toBe("重新命名场景");
  expect(doc.scene_profiles[0].scene_profile_id).toBe("s");
  expect(doc.scene_profiles[0].collections).toEqual(before);
});

it("does not attach another same-sized image to a video scene, even without a scene fingerprint", () => {
  const doc = document([
    [0.1, 0.1],
    [0.8, 0.1],
    [0.8, 0.8],
  ]);
  const firstFrame = {
    media_id: "frame",
    sha256: "a".repeat(64),
    pixel_image_sha256: "c".repeat(64),
    width: 1000,
    height: 700,
    name: "video-first-frame.png",
  };
  doc.scene_profiles[0].source_image = firstFrame;
  doc.scene_profiles[0].media_fingerprint = null;
  doc.scene_profiles[0].source_video = {
    video_id: "video",
    sha256: "d".repeat(64),
    width: 1000,
    height: 700,
    fps: 25,
    frame_count: 250,
    duration: 10,
    bytes: 10000,
    preview_frame_index: 0,
  };
  const otherImage = {
    ...firstFrame,
    media_id: "other",
    sha256: "b".repeat(64),
    pixel_image_sha256: "e".repeat(64),
    name: "other.png",
  };
  const hook = vi.spyOn(sceneImageHook, "useSceneImage").mockReturnValue({
    preview: {
      url: "blob:other",
      hash: otherImage.sha256,
      width: 1000,
      height: 700,
      name: otherImage.name,
      source: otherImage,
    },
    error: "",
    notice: "",
    uploading: false,
    restoring: false,
    failedFile: null,
    unassigned: true,
    load: vi.fn(),
    retry: vi.fn(),
    reload: vi.fn(),
  });
  const before = structuredClone(doc.scene_profiles[0]);
  const edit = vi.fn((change: (draft: AuthoringDraft) => void) => change(doc));
  render(
    <AuthoringScenes document={doc} edit={edit} focus="r" onFocus={vi.fn()} />,
  );
  expect(hook.mock.calls[0][0].attach(otherImage, "s")).toBe(false);
  expect(edit).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "当前图片不是该视频的标注首帧",
  );
  expect(
    screen.getByRole("button", { name: "继续标注", exact: true }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "新建标注场景", exact: true }),
  );
  expect(doc.scene_profiles[0]).toEqual(before);
  expect(doc.scene_profiles).toHaveLength(2);
  expect(doc.scene_profiles[1].source_image).toEqual(otherImage);
  expect(doc.scene_profiles[1].source_video).toBeUndefined();
  expect(doc.scene_profiles[1].collections).toEqual([]);
});
it.each([
  { compact: true, media: "image" as const },
  { compact: false, media: "image" as const },
  { compact: true, media: "video" as const },
  { compact: false, media: "video" as const },
])(
  "adds an independent region and a second instance to an already completed $media scene in compact=$compact",
  ({ compact, media }) => {
    let current = document([
      [0.1, 0.1],
      [0.8, 0.1],
      [0.8, 0.8],
    ]);
    current.media_requirement = media;
    current.resources[0].media_types = [media];
    current.branches = [];
    if (media === "video") {
      current.scene_profiles[0].source_image = {
        media_id: "first_frame",
        sha256: "a".repeat(64),
        pixel_image_sha256: "c".repeat(64),
        width: 1000,
        height: 700,
        name: "original.png",
      };
      current.scene_profiles[0].source_video = {
        video_id: "original_video",
        sha256: "d".repeat(64),
        width: 1000,
        height: 700,
        fps: 25,
        frame_count: 250,
        duration: 10,
        bytes: 10000,
        preview_frame_index: 0,
      };
    }
    const original = structuredClone(current.scene_profiles[0].collections[0]);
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
    function Host() {
      const [doc, setDoc] = useState(current);
      const [focus, setFocus] = useState("r");
      const [selected, setSelected] = useState("r");
      return (
        <AuthoringScenes
          compact={compact}
          document={doc}
          focus={focus}
          onFocus={setFocus}
          selectedResource={selected}
          onSelectResource={setSelected}
          edit={(change) => {
            current = structuredClone(doc);
            change(current);
            setDoc(current);
          }}
        />
      );
    }
    render(<Host />);
    const canvas = screen.getByRole("img", { name: "原图归一化标注画布" });
    Object.defineProperty(canvas, "getScreenCTM", {
      value: () => ({ inverse: () => ({}) }),
    });
    expect(canvas).toHaveAttribute("data-drawing", "false");
    fireEvent.click(
      screen.getByRole("button", { name: "新建独立区域", exact: true }),
    );
    expect(current.resources).toHaveLength(2);
    expect(canvas).toHaveAttribute("data-drawing", "true");
    for (const [clientX, clientY] of [
      [100, 100],
      [300, 100],
      [300, 300],
    ])
      fireEvent.click(canvas, { clientX, clientY });
    fireEvent.click(
      screen.getByRole("button", { name: "标注完成", exact: true }),
    );
    expect(current.scene_profiles[0].collections[0]).toEqual(original);
    expect(current.scene_profiles[0].collections[1].completed).toBe(true);
    const firstNewItem = structuredClone(
      current.scene_profiles[0].collections[1].items[0],
    );
    fireEvent.click(
      screen.getByRole("button", { name: "再画一块区域", exact: true }),
    );
    expect(current.resources).toHaveLength(2);
    expect(canvas).toHaveAttribute("data-drawing", "true");
    for (const [clientX, clientY] of [
      [500, 100],
      [700, 100],
      [700, 300],
    ])
      fireEvent.click(canvas, { clientX, clientY });
    fireEvent.click(
      screen.getByRole("button", { name: "标注完成", exact: true }),
    );
    expect(current.scene_profiles[0].collections[1].items).toHaveLength(2);
    expect(current.scene_profiles[0].collections[1].items[0]).toEqual(
      firstNewItem,
    );
    expect(current.scene_profiles[0].collections[0]).toEqual(original);
    expect(current.scene_profiles[0].collections[1].completed).toBe(true);
  },
);

it("preserves an invalid saved direction pairing until an explicit selection and completes only one-to-one current-scene pairs", () => {
  let current = document([
    [0.1, 0.1],
    [0.8, 0.1],
    [0.8, 0.8],
  ]);
  current.media_requirement = "video";
  current.branches = [];
  current.resources[0].media_types = ["video"];
  current.resources.push({
    key: "directions",
    name: "各区通行方向",
    resource_type: "direction",
    semantic_role: "user_defined",
    media_types: ["video"],
    minimum_items: 1,
    paired_region_key: "r",
  });
  current.scene_profiles[0].collections[0].items.push({
    ...structuredClone(current.scene_profiles[0].collections[0].items[0]),
    resource_id: "second_area",
  });
  current.scene_profiles[0].collections.push({
    requirement_id: "directions",
    completed: true,
    items: [
      {
        resource_id: "arrow1",
        resource_type: "direction",
        display_name: "方向1",
        semantic_role: "user_defined",
        paired_resource_id: "removed_area",
        geometry: {
          points: [
            [0.1, 0.1],
            [0.2, 0.2],
          ],
        },
      },
      {
        resource_id: "arrow2",
        resource_type: "direction",
        display_name: "方向2",
        semantic_role: "user_defined",
        paired_resource_id: "second_area",
        geometry: {
          points: [
            [0.3, 0.3],
            [0.4, 0.4],
          ],
        },
      },
    ],
  });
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
  const edits = vi.fn();
  function Host() {
    const [doc, setDoc] = useState(current);
    return (
      <AuthoringScenes
        document={doc}
        focus="directions"
        onFocus={vi.fn()}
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
  expect(
    screen.getByRole("combobox", { name: "当前方向对应的区域" }),
  ).toHaveValue("removed_area");
  expect(
    screen.getByRole("option", { name: "原配对区域不可用（保留待修改）" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "标注完成", exact: true }),
  ).toBeDisabled();
  expect(edits).not.toHaveBeenCalled();
  expect(
    screen.getByRole("option", { name: "区域 · 第2块区域（已有对应方向）" }),
  ).toBeDisabled();
  fireEvent.change(
    screen.getByRole("combobox", { name: "当前方向对应的区域" }),
    { target: { value: "i" } },
  );
  const directions = current.scene_profiles[0].collections[1];
  expect(directions.items[0].paired_resource_id).toBe("i");
  expect(directions.items[1].paired_resource_id).toBe("second_area");
  expect(directions.completed).toBe(false);
  expect(
    screen.getByRole("button", { name: "标注完成", exact: true }),
  ).toBeEnabled();
  fireEvent.click(
    screen.getByRole("button", { name: "标注完成", exact: true }),
  );
  expect(current.scene_profiles[0].collections[1].completed).toBe(true);
});

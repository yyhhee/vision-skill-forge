import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthoringImageRun } from "../../src/components/authoring/AuthoringImageRun";
import { imageRuns } from "../../src/data/imageRuns";
import { request } from "../../src/data/authoringApi";
import type {
  AuthoringCompilation,
  SavedAuthoring,
} from "../../src/data/authoringApi";

vi.mock("../../src/data/authoringApi", async (original) => ({
  ...(await original<typeof import("../../src/data/authoringApi")>()),
  request: vi.fn(),
}));

vi.mock("../../src/data/imageRuns", async (original) => ({
  ...(await original<typeof import("../../src/data/imageRuns")>()),
  imageRuns: {
    connection: vi.fn(),
    list: vi.fn(),
    upload: vi.fn(),
    start: vi.fn(),
    get: vi.fn(),
  },
}));
const saved = {
  skill_id: "skill_1",
  revision: 2,
  document: { display_name: "测试" },
} as SavedAuthoring;
const compiled: AuthoringCompilation = {
  status: "compiled",
  document_hash: "hash",
  compiler_version: "controlled-test",
  can_run: false,
  models_called: false,
  boundary: "controlled unit fixture",
  issues: [],
  artifact: null,
};
const model = {
  configured: true,
  adapter: "rex_openai",
  model: "real-config-name",
  endpoint: "http://127.0.0.1:8000/v1",
  connection_checked: false,
  message: "仅配置，尚未连接验证",
};
const media = {
  media_id: "media_test",
  sha256: "sha",
  pixel_image_sha256: "pixel",
  width: 100,
  height: 80,
  bytes: 100,
};
const storedMedia = {
  ...media,
  media_id: `media_${"1".repeat(32)}`,
  sha256: "a".repeat(64),
  pixel_image_sha256: "b".repeat(64),
};
const sceneImage = {
  media_id: storedMedia.media_id,
  sha256: storedMedia.sha256,
  pixel_image_sha256: storedMedia.pixel_image_sha256,
  width: storedMedia.width,
  height: storedMedia.height,
  name: "saved-scene.png",
};
const storedScene = {
  scene_profile_id: "scene_one",
  display_name: "已保存场景",
  media_fingerprint: sceneImage.sha256,
  source_image: sceneImage,
  collections: [],
};
const withScene = {
  ...saved,
  document: {
    ...saved.document,
    scene_profiles: [storedScene],
  },
} as SavedAuthoring;
beforeEach(() => {
  vi.mocked(imageRuns.connection).mockResolvedValue(model);
  vi.mocked(imageRuns.list).mockResolvedValue([]);
  vi.mocked(imageRuns.upload).mockResolvedValue(media);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
describe("real image verification controls", () => {
  it("restores a shared annotation selection after remount without upload, save or inference", async () => {
    const view = render(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
        selection={{ source: sceneImage, media: storedMedia, origin: "scene" }}
      />,
    );
    await screen.findByAltText("本次选用的已保存场景图片");
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).toBeChecked();
    view.unmount();
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty
        busy={false}
        onBusy={vi.fn()}
        selection={{ source: sceneImage, media: storedMedia, origin: "scene" }}
      />,
    );
    await screen.findByAltText("本次选用的已保存场景图片");
    expect(screen.getByText(/使用当前标注图片，无需再次上传/)).toBeVisible();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
    expect(imageRuns.upload).not.toHaveBeenCalled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });

  it("does not use a shared reference whose metadata no longer matches the actual file", async () => {
    vi.mocked(request).mockResolvedValue({ ...storedMedia, width: 101 });
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
        selection={{ source: sceneImage, origin: "scene" }}
      />,
    );
    await screen.findByText("图片引用与实际文件不一致，请重新选择图片。");
    expect(screen.queryByAltText("本次选用的已保存场景图片")).toBeNull();
    expect(imageRuns.upload).not.toHaveBeenCalled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });

  it("changing the shared image clears the previous consent and preserves the new exact identity", async () => {
    const props = {
      saved,
      compilation: compiled,
      dirty: false,
      busy: false,
      onBusy: vi.fn(),
    };
    const view = render(
      <AuthoringImageRun
        {...props}
        selection={{ source: sceneImage, media: storedMedia, origin: "scene" }}
      />,
    );
    await screen.findByAltText("本次选用的已保存场景图片");
    fireEvent.click(screen.getByRole("checkbox"));
    const other = {
      ...storedMedia,
      media_id: `media_${"2".repeat(32)}`,
      sha256: "c".repeat(64),
    };
    view.rerender(
      <AuthoringImageRun
        {...props}
        selection={{
          source: {
            ...sceneImage,
            media_id: other.media_id,
            sha256: other.sha256,
            name: "second.png",
          },
          media: other,
          origin: "scene",
        }}
      />,
    );
    await screen.findByText("second.png");
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByAltText("本次选用的已保存场景图片")).toHaveAttribute(
      "src",
      expect.stringContaining(other.media_id),
    );
    expect(imageRuns.start).not.toHaveBeenCalled();
  });
  it("explains every unmet start requirement and removes each after it is fulfilled", async () => {
    const view = render(
      <AuthoringImageRun
        saved={saved}
        compilation={null}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    await screen.findByText(/real-config-name/);
    expect(screen.getByText("当前配置尚未检查。")).toBeVisible();
    expect(screen.getByText("选择一张测试图片。")).toBeVisible();
    expect(screen.getByText("勾选上方确认。")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
    view.rerender(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    expect(screen.queryByText("当前配置尚未检查。")).toBeNull();
    fireEvent.change(screen.getByLabelText(/上传验证图片/), {
      target: {
        files: [new File(["image"], "test.png", { type: "image/png" })],
      },
    });
    await waitFor(() =>
      expect(screen.queryByText("选择一张测试图片。")).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.queryByText("勾选上方确认。")).toBeNull();
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeEnabled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });
  it("offers an explicit prepare action that saves and checks only when requested", async () => {
    const prepare = vi.fn();
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={null}
        dirty
        busy={false}
        onBusy={vi.fn()}
        onPrepare={prepare}
      />,
    );
    await screen.findByText(/real-config-name/);
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存并检查配置" }));
    expect(prepare).toHaveBeenCalledOnce();
    expect(imageRuns.start).not.toHaveBeenCalled();
    expect(imageRuns.upload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "先保存并检查" }));
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
  });

  it("keeps the checked start blocked and shows locatable, deduplicated configuration problems beside it", async () => {
    const prepare = vi.fn(),
      resolve = vi.fn();
    const issue = {
      code: "resource_geometry",
      target: "area_1",
      path: "scene_profiles",
      message: "“检查区域”的第2块区域尚未绘制。",
      action: "绘制或删除这块区域。",
    };
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={{
          ...compiled,
          status: "blocked",
          issues: [
            issue,
            issue,
            {
              ...issue,
              code: "resource_unfinished",
              message: "“检查区域”尚未完成标注。",
            },
          ],
        }}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
        onPrepare={prepare}
        onResolveIssue={resolve}
        selection={{ source: sceneImage, media: storedMedia, origin: "scene" }}
      />,
    );
    await screen.findByAltText("本次选用的已保存场景图片");
    fireEvent.click(screen.getByRole("checkbox"));
    const requirements = within(
      screen.getByRole("group", { name: "开始检测前置条件" }),
    );
    expect(requirements.getAllByText(issue.message)).toHaveLength(1);
    expect(
      requirements.getAllByRole("button", { name: "去处理" }),
    ).toHaveLength(1);
    expect(
      requirements.getByText("其它检查信息（1）").closest("details"),
    ).not.toHaveAttribute("open");
    fireEvent.click(requirements.getByRole("button", { name: "去处理" }));
    expect(resolve).toHaveBeenCalledWith("area_1");
    fireEvent.click(requirements.getByRole("button", { name: "先检查配置" }));
    expect(prepare).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });

  it("shows pending or prepared configuration without treating connection configuration as a successful test", async () => {
    const view = render(
      <AuthoringImageRun
        saved={saved}
        compilation={null}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
        onPrepare={vi.fn()}
      />,
    );
    await screen.findByText(/real-config-name/);
    expect(screen.getByRole("button", { name: "检查配置" })).toBeEnabled();
    expect(screen.getByText("待检查")).toBeInTheDocument();
    const technical = screen.getByText("模型连接与保存说明").closest("details");
    expect(technical).not.toHaveAttribute("open");
    view.rerender(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
        onPrepare={vi.fn()}
      />,
    );
    expect(screen.getByText("可测试")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });

  it("uses the exact saved scene image by GET only, with a new explicit consent still required", async () => {
    vi.mocked(request).mockResolvedValue(storedMedia);
    const before = structuredClone(withScene);
    render(
      <AuthoringImageRun
        saved={withScene}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    await screen.findByText(/real-config-name/);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "使用已保存场景图片" }));
    await screen.findByAltText("本次选用的已保存场景图片");
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/media/${sceneImage.media_id}`,
      undefined,
      "GET",
      expect.any(AbortSignal),
    );
    expect(screen.getByText("saved-scene.png")).toBeInTheDocument();
    expect(screen.getByText(/沿用已保存原图，未重复上传/)).toBeInTheDocument();
    const start = screen.getByRole("button", { name: "开始真实图片检测" });
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(start).toBeEnabled();
    expect(imageRuns.upload).not.toHaveBeenCalled();
    expect(imageRuns.start).not.toHaveBeenCalled();
    expect(withScene).toEqual(before);
  });

  it.each([
    ["ID", { media_id: `media_${"2".repeat(32)}` }],
    ["original hash", { sha256: "c".repeat(64) }],
    ["normalized hash", { pixel_image_sha256: "c".repeat(64) }],
    ["width", { width: 101 }],
    ["height", { height: 81 }],
  ])(
    "refuses a stored %s mismatch instead of uploading or accepting a substitute",
    async (_name, patch) => {
      vi.mocked(request).mockResolvedValue({ ...storedMedia, ...patch });
      render(
        <AuthoringImageRun
          saved={withScene}
          compilation={compiled}
          dirty={false}
          busy={false}
          onBusy={vi.fn()}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "使用已保存场景图片" }),
      );
      await screen.findByText(/原图无法读取或校验不一致/);
      expect(screen.queryByAltText("本次选用的已保存场景图片")).toBeNull();
      expect(
        screen.getByRole("button", { name: "开始真实图片检测" }),
      ).toBeDisabled();
      expect(imageRuns.upload).not.toHaveBeenCalled();
      expect(imageRuns.start).not.toHaveBeenCalled();
    },
  );

  it("keeps a missing saved file explicit and never displays the raw service error", async () => {
    vi.mocked(request).mockRejectedValue(
      Error("private provider debug details"),
    );
    render(
      <AuthoringImageRun
        saved={withScene}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "使用已保存场景图片" }));
    await screen.findByText(/原图无法读取或校验不一致/);
    expect(screen.queryByText(/private provider/)).toBeNull();
    expect(imageRuns.upload).not.toHaveBeenCalled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });

  it("does not select among multiple scenes implicitly; explicit runtime choice selects only that source", async () => {
    const secondImage = {
      ...sceneImage,
      media_id: `media_${"2".repeat(32)}`,
      name: "second.png",
    };
    const document = {
      ...withScene.document,
      scene_profiles: [
        storedScene,
        {
          ...storedScene,
          scene_profile_id: "scene_two",
          source_image: secondImage,
        },
      ],
    };
    const view = render(
      <AuthoringImageRun
        saved={{ ...saved, document }}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    await screen.findByText(/有多个场景，请先明确选择运行场景/);
    expect(
      screen.queryByRole("button", { name: "使用已保存场景图片" }),
    ).toBeNull();
    expect(request).not.toHaveBeenCalled();
    vi.mocked(request).mockResolvedValue({
      ...storedMedia,
      media_id: secondImage.media_id,
    });
    view.rerender(
      <AuthoringImageRun
        saved={{
          ...saved,
          document: { ...document, active_scene_profile_id: "scene_two" },
        }}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "使用已保存场景图片" }));
    await screen.findByAltText("本次选用的已保存场景图片");
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/media/${secondImage.media_id}`,
      undefined,
      "GET",
      expect.any(AbortSignal),
    );
    expect(screen.getByText("second.png")).toBeInTheDocument();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });

  it("does not reuse an invalid explicit runtime choice or an unsaved source", async () => {
    const view = render(
      <AuthoringImageRun
        saved={{
          ...withScene,
          document: {
            ...withScene.document,
            active_scene_profile_id: "missing",
          },
        }}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "使用已保存场景图片" }),
    ).toBeNull();
    view.rerender(
      <AuthoringImageRun
        saved={withScene}
        compilation={compiled}
        dirty
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "使用已保存场景图片" }),
    ).toBeDisabled();
    expect(request).not.toHaveBeenCalled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });

  it("clears image selection and consent when a different skill is opened", async () => {
    const view = render(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    await screen.findByText(/real-config-name/);
    fireEvent.change(screen.getByLabelText(/上传验证图片/), {
      target: { files: [new File(["x"], "test.png", { type: "image/png" })] },
    });
    await screen.findByAltText("本次上传并完成方向归一化的真实图片");
    fireEvent.click(screen.getByRole("checkbox"));
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeEnabled();
    view.rerender(
      <AuthoringImageRun
        saved={{ ...saved, skill_id: "skill_second" }}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    expect(
      screen.queryByAltText("本次上传并完成方向归一化的真实图片"),
    ).toBeNull();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });
  it("blocks a different annotated image before requesting inference", async () => {
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={
          {
            ...compiled,
            artifact: {
              plan_hash: "controlled-plan",
              registry_hash: "controlled-registry",
              source_nodes: {},
              node_sources: {},
              output_bindings: [],
              spec: {
                nodes: [
                  {
                    id: "bound",
                    op: "media.image_bound@1.0",
                    inputs: {},
                    params: {
                      sha256: "another-original",
                      width: 100,
                      height: 80,
                    },
                  },
                ],
              },
            },
          } as AuthoringCompilation
        }
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    await screen.findByText(/real-config-name/);
    fireEvent.change(screen.getByLabelText(/上传验证图片/), {
      target: { files: [new File(["x"], "test.png", { type: "image/png" })] },
    });
    await screen.findByText(/验证图片与标注原图不一致/);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(
      screen.getByRole("button", { name: "开始真实图片检测" }),
    ).toBeDisabled();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });
  it("requires saved compiled input, upload and explicit consent; never runs on opening", async () => {
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    await screen.findByText(/real-config-name/);
    const run = screen.getByRole("button", { name: "开始真实图片检测" });
    expect(run.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText(/上传验证图片/), {
      target: { files: [new File(["x"], "test.png", { type: "image/png" })] },
    });
    await screen.findByAltText("本次上传并完成方向归一化的真实图片");
    expect(run.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(run.hasAttribute("disabled")).toBe(false));
    expect(imageRuns.start).not.toHaveBeenCalled();
  });
  it("dirty draft remains blocked even after consent and upload", async () => {
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    await screen.findByText(/real-config-name/);
    fireEvent.change(screen.getByLabelText(/上传验证图片/), {
      target: { files: [new File(["x"], "test.png", { type: "image/png" })] },
    });
    await screen.findByAltText("本次上传并完成方向归一化的真实图片");
    fireEvent.click(screen.getByRole("checkbox"));
    expect(
      screen
        .getByRole("button", { name: "开始真实图片检测" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(imageRuns.start).not.toHaveBeenCalled();
  });
  it("reports upload failure without inventing a preview or running", async () => {
    vi.mocked(imageRuns.upload).mockRejectedValue(Error("图片内容无效"));
    render(
      <AuthoringImageRun
        saved={saved}
        compilation={compiled}
        dirty={false}
        busy={false}
        onBusy={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText(/上传验证图片/), {
      target: { files: [new File(["bad"], "test.png", { type: "image/png" })] },
    });
    await screen.findByText("图片内容无效");
    expect(
      screen.queryByAltText("本次上传并完成方向归一化的真实图片"),
    ).toBeNull();
    expect(imageRuns.start).not.toHaveBeenCalled();
  });
});

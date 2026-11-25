import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthoringGeneration,
  type GeneratedPreview,
} from "../../src/components/authoring/AuthoringGeneration";
import type { ExampleInput } from "../../src/data/authoringExamples";

const preview: GeneratedPreview = {
  model_calls: 1,
  elapsed_ms: 1000,
  boundary: "仅草稿，没有执行",
  document: {
    schema_version: "authoring.1",
    display_name: "新任务",
    description: "识别车辆",
    source_type: "manual",
    media_requirement: "image",
    branches: [],
    resources: [],
    scene_profiles: [],
    patterns: [],
    final_decision: null,
    results: [],
    trigger_policy: {},
    pending_decisions: [],
  },
  validation: {
    draft_valid: false,
    can_compile: false,
    can_run: false,
    issues: [],
    boundary: "未编译",
  },
  compilation: {
    status: "blocked",
    document_hash: "d",
    compiler_version: "test",
    can_run: false,
    models_called: false,
    issues: [],
    boundary: "尚未运行",
    artifact: null,
  },
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function setup(
  configured = true,
  canAdopt = true,
  error = false,
  initial?: ExampleInput,
) {
  const fetcher = vi.fn(async (url: string) => ({
    ok: !(url.endsWith("/generate") && error),
    json: async () =>
      url.endsWith("/generation-model")
        ? {
            configured,
            model: configured ? "planner-test" : null,
            message: configured ? "未探测连接" : "尚未配置",
            connection_checked: false,
          }
        : error
          ? { detail: "模型响应无效，未采用" }
          : preview,
  }));
  vi.stubGlobal("fetch", fetcher);
  const onAdopt = vi.fn(async () => {}),
    onPending = vi.fn(),
    onBusy = vi.fn();
  render(
    <AuthoringGeneration
      initial={initial}
      busy={false}
      canAdopt={canAdopt}
      onAdopt={onAdopt}
      onPending={onPending}
      onBusy={onBusy}
    />,
  );
  return { fetcher, onAdopt, onPending, onBusy, user: userEvent.setup() };
}
async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("生成技能名称"), "新任务");
  await user.type(screen.getByLabelText("一句话任务描述"), "识别车辆");
  await user.click(screen.getByRole("checkbox"));
}
describe("real LLM creation staging", () => {
  it("prefills a reference without a model call; uncertain adoption reuses identity and preserves lineage", async () => {
    const initial: ExampleInput = {
      id: "P01_fire_smoke",
      name: "烟火",
      instruction: "检测烟雾或明火",
      media: "both",
      sourceSha256: "a".repeat(64),
    };
    const { fetcher, user, onAdopt } = setup(true, true, false, initial);
    await screen.findByText(/planner-test/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("一句话任务描述")).toHaveValue(
      initial.instruction,
    );
    expect(screen.getByRole("combobox", { name: "生成媒体类型" })).toHaveValue(
      "both",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "生成待审核草稿" }));
    await screen.findByText("生成完成 · 请审核业务含义");
    onAdopt.mockRejectedValueOnce(new Error("响应不确定，保留预览"));
    await user.click(
      screen.getByRole("button", { name: "用此草稿新建技能并编辑" }),
    );
    await screen.findByRole("alert");
    await user.click(
      screen.getByRole("button", { name: "用此草稿新建技能并编辑" }),
    );
    expect(onAdopt).toHaveBeenCalledTimes(2);
    expect(onAdopt.mock.calls[0]).toEqual(onAdopt.mock.calls[1]);
    expect(onAdopt.mock.calls[0][0].reference_example?.source_sha256).toBe(
      initial.sourceSha256,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("does not generate on mount and requires explicit consent", async () => {
    const { fetcher, user, onPending } = setup();
    await screen.findByText(/planner-test/);
    const generate = screen.getByRole("button", { name: "生成待审核草稿" });
    expect((generate as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("生成技能名称"), "新任务");
    await user.type(screen.getByLabelText("一句话任务描述"), "识别车辆");
    expect((generate as HTMLButtonElement).disabled).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(onPending).toHaveBeenLastCalledWith(true);
  });
  it("one call only; preview is not saved until explicit adoption; edits invalidate", async () => {
    const { fetcher, user, onAdopt } = setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "生成待审核草稿" }));
    await screen.findByText("生成完成 · 请审核业务含义");
    expect(onAdopt).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
    await user.click(
      screen.getByRole("button", { name: "用此草稿新建技能并编辑" }),
    );
    expect(onAdopt).toHaveBeenCalledWith(
      preview.document,
      expect.stringMatching(/^[0-9a-f]{32}$/),
    );
    expect(screen.queryByText("生成完成 · 请审核业务含义")).toBeNull();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "生成待审核草稿" }));
    await screen.findByText("生成完成 · 请审核业务含义");
    await user.selectOptions(screen.getByLabelText("生成媒体类型"), "video");
    expect(screen.queryByText("生成完成 · 请审核业务含义")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("does not overwrite a dirty current skill", async () => {
    const { user, onAdopt } = setup(true, false);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "生成待审核草稿" }));
    await screen.findByText("生成完成 · 请审核业务含义");
    expect(
      (
        screen.getByRole("button", {
          name: "用此草稿新建技能并编辑",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(onAdopt).not.toHaveBeenCalled();
  });
  it("does not fallback or retry after model failure, preserving inputs", async () => {
    const { fetcher, user, onAdopt } = setup(true, true, true);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "生成待审核草稿" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("模型响应无效"),
    );
    expect(
      (screen.getByLabelText("一句话任务描述") as HTMLTextAreaElement).value,
    ).toBe("识别车辆");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(onAdopt).not.toHaveBeenCalled();
  });
  it("unconfigured model cannot generate", async () => {
    const { user, fetcher } = setup(false);
    await fill(user);
    expect(
      (
        screen.getByRole("button", {
          name: "生成待审核草稿",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

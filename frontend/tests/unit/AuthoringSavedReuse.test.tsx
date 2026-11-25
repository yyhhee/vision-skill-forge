import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AuthoringExamples } from "../../src/components/authoring/AuthoringExamples";
import { UnifiedSkills } from "../../src/components/authoring/UnifiedSkills";
import { SavedSkillCopyDialog } from "../../src/components/authoring/SavedSkillCopyDialog";
import { authoringApi, type SavedAuthoring } from "../../src/data/authoringApi";
import {
  loadExamples,
  type AuthoringExample,
} from "../../src/data/authoringExamples";

vi.mock("../../src/components/AppShell", () => ({
  AppShell: ({ children }: PropsWithChildren) => <>{children}</>,
}));
vi.mock("../../src/data/authoringApi", async (original) => ({
  ...(await original<typeof import("../../src/data/authoringApi")>()),
  authoringApi: { list: vi.fn(), loadExample: vi.fn(), copy: vi.fn() },
}));
vi.mock("../../src/data/authoringExamples", async (original) => ({
  ...(await original<typeof import("../../src/data/authoringExamples")>()),
  loadExamples: vi.fn(),
}));
const saved: SavedAuthoring = {
  skill_id: `skill_${"1".repeat(32)}`,
  revision: 3,
  updated_at: "2026-10-29T08:00:00Z",
  document: {
    schema_version: "authoring.1",
    display_name: "已保存区域检测",
    description: "检测指定区域中的人员",
    source_type: "manual",
    media_requirement: "image",
    branches: [],
    resources: [],
    scene_profiles: [],
    patterns: [],
    results: [],
    final_decision: null,
    trigger_policy: {},
    pending_decisions: [],
  },
  validation: {
    draft_valid: true,
    can_compile: true,
    can_run: false,
    issues: [],
    boundary: "not run",
  },
};
const example: AuthoringExample = {
  id: "P08_road_debris",
  name: "道路异物",
  instruction: "检测道路区域中的异物",
  media: ["image", "video"],
  source_sha256: "a".repeat(64),
  has_editor_document: true,
  boundary: "not accuracy verified",
  saved_template: {
    version: "1",
    document_sha256: "b".repeat(64),
    media_kind: "image",
    configuration_status: "compiled",
    known_limits: ["换图后需重新确认道路区域。"],
    existing_skill_id: null,
    existing_revision: null,
  },
};
const dialogPrototype = HTMLDialogElement.prototype;
const oldShow = Object.getOwnPropertyDescriptor(dialogPrototype, "showModal"),
  oldClose = Object.getOwnPropertyDescriptor(dialogPrototype, "close");
beforeAll(() => {
  Object.defineProperty(dialogPrototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(dialogPrototype, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});
afterAll(() => {
  if (oldShow) Object.defineProperty(dialogPrototype, "showModal", oldShow);
  else delete dialogPrototype.showModal;
  if (oldClose) Object.defineProperty(dialogPrototype, "close", oldClose);
  else delete dialogPrototype.close;
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadExamples).mockResolvedValue({ items: [example] });
  vi.mocked(authoringApi.list).mockResolvedValue([saved]);
  vi.mocked(authoringApi.loadExample).mockResolvedValue(saved);
  vi.mocked(authoringApi.copy).mockResolvedValue({
    ...saved,
    skill_id: `skill_${"2".repeat(32)}`,
    revision: 1,
  });
});

describe("saved example and skill reuse", () => {
  it("shows human case numbering, expandable long descriptions and visible model limitations without losing configuration text", async () => {
    const instruction =
      "识别已注册的多种特殊车辆，包括完整审核描述中的全部类别、参数与限制。".repeat(
        4,
      );
    vi.mocked(loadExamples).mockResolvedValue({
      items: [
        {
          ...example,
          saved_template: {
            ...example.saved_template!,
            instruction,
            known_limits: [
              "Rex 在此类场景仍可能漏检。",
              "更换图片需重新确认区域。",
            ],
          },
        },
      ],
    });
    render(<AuthoringExamples onOpen={vi.fn()} />);
    const card = await screen.findByRole("article", {
      name: `案例：${example.id}`,
      exact: true,
    });
    expect(within(card).getByText("P08 · 图片")).toBeVisible();
    expect(within(card).queryByText(example.id, { exact: true })).toBeNull();
    const toggle = within(card).getByRole("button", {
      name: "展开完整描述",
      exact: true,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(card).getByText(instruction)).toHaveClass("is-collapsed");
    await userEvent.click(toggle);
    expect(
      within(card).getByRole("button", { name: "收起完整描述", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(within(card).getByText(instruction)).not.toHaveClass("is-collapsed");
    expect(within(card).getByText("效果待确认")).toBeVisible();
    expect(within(card).getByText("Rex 在此类场景仍可能漏检。")).toBeVisible();
    expect(
      within(card).getByText("更多使用提示（1）").closest("details"),
    ).not.toHaveAttribute("open");
  });
  it("describes the actual reviewed saved configuration rather than an older source instruction", async () => {
    vi.mocked(loadExamples).mockResolvedValue({
      items: [
        {
          ...example,
          saved_template: {
            ...example.saved_template!,
            name: "已审核道路异物",
            instruction: "识别标注区域中的3类道路异物。",
          },
        },
      ],
    });
    render(<AuthoringExamples onOpen={vi.fn()} />);
    expect(
      await screen.findByRole("heading", {
        name: "已审核道路异物",
        exact: true,
      }),
    ).toBeVisible();
    expect(screen.getByText("识别标注区域中的3类道路异物。")).toBeVisible();
    expect(screen.queryByText(example.instruction)).toBeNull();
    await userEvent.type(screen.getByLabelText("搜索示例技能"), "3类");
    expect(
      screen.getByRole("article", { name: `案例：${example.id}` }),
    ).toBeVisible();
  });
  it("loads the complete saved example on an explicit click, then opens its existing editable copy without another create request", async () => {
    const open = vi.fn();
    render(<AuthoringExamples onOpen={open} />);
    expect(authoringApi.loadExample).not.toHaveBeenCalled();
    await userEvent.click(
      await screen.findByRole("button", { name: "加载技能", exact: true }),
    );
    expect(authoringApi.loadExample).toHaveBeenCalledWith(
      example.id,
      expect.stringMatching(/^[a-f0-9]{32}$/),
      "reuse",
    );
    expect(open).toHaveBeenCalledWith(`/skills/${saved.skill_id}/editor`);
    await userEvent.click(
      await screen.findByRole("button", { name: "继续编辑", exact: true }),
    );
    expect(authoringApi.loadExample).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("按此描述新建")).toBeNull();
    expect(screen.queryByText("组合任务示例")).toBeNull();
  });
  it("an already loaded example opens directly, while new copy is explicit and preserves its original", async () => {
    vi.mocked(loadExamples).mockResolvedValue({
      items: [
        {
          ...example,
          saved_template: {
            ...example.saved_template!,
            existing_skill_id: saved.skill_id,
            existing_revision: 3,
          },
        },
      ],
    });
    const open = vi.fn();
    render(<AuthoringExamples onOpen={open} />);
    await userEvent.click(
      await screen.findByRole("button", { name: "继续编辑", exact: true }),
    );
    expect(authoringApi.loadExample).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("button", { name: "新建副本", exact: true }),
    );
    expect(authoringApi.loadExample).toHaveBeenCalledWith(
      example.id,
      expect.stringMatching(/^[a-f0-9]{32}$/),
      "copy",
    );
    expect(example.saved_template!.existing_skill_id).toBeNull();
  });
  it("failed load stays recoverable and reuses its creation identity when retried", async () => {
    vi.mocked(authoringApi.loadExample).mockRejectedValueOnce(
      new Error("暂时无法加载，请重试。"),
    );
    const open = vi.fn();
    render(<AuthoringExamples onOpen={open} />);
    await userEvent.click(
      await screen.findByRole("button", { name: "加载技能", exact: true }),
    );
    await screen.findByRole("alert");
    expect(open).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("button", { name: "加载技能", exact: true }),
    );
    expect(vi.mocked(authoringApi.loadExample).mock.calls[0]).toEqual(
      vi.mocked(authoringApi.loadExample).mock.calls[1],
    );
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("prevents duplicate clicks during loading and explains unavailable saved configurations without regeneration fallback", async () => {
    let finish!: (value: SavedAuthoring) => void;
    vi.mocked(authoringApi.loadExample).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<AuthoringExamples onOpen={vi.fn()} />);
    const load = await screen.findByRole("button", {
      name: "加载技能",
      exact: true,
    });
    fireEvent.click(load);
    fireEvent.click(load);
    expect(authoringApi.loadExample).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "正在加载…" })).toBeDisabled();
    finish(saved);
    await screen.findByRole("button", { name: "继续编辑", exact: true });
  });
  it("searches the actual saved example list and keeps the primary effect limitation visible", async () => {
    render(<AuthoringExamples onOpen={vi.fn()} />);
    await screen.findByRole("button", { name: "加载技能", exact: true });
    expect(
      screen.getByText(example.saved_template!.known_limits[0]),
    ).toBeVisible();
    expect(screen.getByText("效果待确认")).toBeVisible();
    expect(screen.queryByText("使用提示", { exact: true })).toBeNull();
    await userEvent.type(screen.getByLabelText("搜索示例技能"), "不存在的任务");
    expect(screen.getByText("没有匹配的示例技能。")).toBeVisible();
    expect(screen.queryByRole("article")).toBeNull();
  });
  it("does not claim that saved examples with missing configuration are executable", async () => {
    vi.mocked(loadExamples).mockResolvedValue({
      items: [{ ...example, saved_template: null }],
    });
    render(<AuthoringExamples onOpen={vi.fn()} />);
    expect(await screen.findByText("保存配置暂不可用")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "加载技能", exact: true }),
    ).toBeDisabled();
    expect(authoringApi.loadExample).not.toHaveBeenCalled();
  });
  it("personal library opens saved skills directly and shows compact usable metadata", async () => {
    const navigate = vi.fn();
    render(<UnifiedSkills navigate={navigate} />);
    const card = await screen.findByRole("article", {
      name: `技能：${saved.document.display_name}`,
      exact: true,
    });
    expect(within(card).getByText("图片 · 修订 3")).toBeVisible();
    expect(within(card).getByText("0 个分支 · 0 个输出")).toBeVisible();
    expect(screen.queryByText(/未发布/)).toBeNull();
    await userEvent.click(
      within(card).getByRole("button", { name: "打开编辑", exact: true }),
    );
    expect(navigate).toHaveBeenCalledWith(`/skills/${saved.skill_id}/editor`);
    expect(authoringApi.copy).not.toHaveBeenCalled();
  });
  it("copy dialog saves a named independent copy with the exact source revision and preserves its full source", async () => {
    const snapshot = structuredClone(saved),
      done = vi.fn();
    render(
      <SavedSkillCopyDialog source={saved} onClose={vi.fn()} onSaved={done} />,
    );
    await userEvent.clear(screen.getByLabelText("副本名称"));
    await userEvent.type(screen.getByLabelText("副本名称"), "另一机位的规则");
    await userEvent.click(
      screen.getByRole("button", { name: "保存副本", exact: true }),
    );
    expect(authoringApi.copy).toHaveBeenCalledWith(
      saved,
      expect.stringMatching(/^[a-f0-9]{32}$/),
      "另一机位的规则",
    );
    expect(done).toHaveBeenCalledOnce();
    expect(saved).toEqual(snapshot);
  });
  it("copy cancellation writes nothing; a failure preserves the name and retry identity", async () => {
    const close = vi.fn(),
      done = vi.fn();
    vi.mocked(authoringApi.copy).mockRejectedValueOnce(
      new Error("原技能已更新，请刷新后复制。"),
    );
    render(
      <SavedSkillCopyDialog source={saved} onClose={close} onSaved={done} />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "取消", exact: true }),
    );
    expect(close).toHaveBeenCalledOnce();
    expect(authoringApi.copy).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("button", { name: "保存副本", exact: true }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("原技能已更新");
    expect(screen.getByLabelText("副本名称")).toHaveValue(
      "已保存区域检测 副本",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "保存副本", exact: true }),
    );
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(vi.mocked(authoringApi.copy).mock.calls[0]).toEqual(
      vi.mocked(authoringApi.copy).mock.calls[1],
    );
  });
});

import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { AuthoringSkillSettings } from "../../src/components/authoring/AuthoringSkillSettings";
import type {
  AuthoringDraft,
  SavedAuthoring,
} from "../../src/data/authoringApi";

afterEach(cleanup);
// jsdom does not implement native dialog methods; interaction/focus trapping is
// checked in Chromium, while these tests exercise the controlled draft contract.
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
const original = (): AuthoringDraft => ({
  schema_version: "authoring.1",
  display_name: "货物检查",
  description: "检查传送带上的货物。",
  media_requirement: "image",
  source_type: "manual",
  branches: [],
  resources: [],
  scene_profiles: [],
  patterns: [],
  final_decision: null,
  results: [],
  trigger_policy: {},
  pending_decisions: [],
});
function callbacks() {
  return {
    onClose: vi.fn(),
    onSave: vi.fn(),
    onExport: vi.fn(),
    onImport: vi.fn(),
    onReload: vi.fn(),
  };
}

it("requires saving pending edits before copying and can cancel the nested copy dialog without closing settings", () => {
  const source = {
    skill_id: "skill_" + "1".repeat(32),
    revision: 3,
    document: original(),
  } as SavedAuthoring;
  const handlers = callbacks(),
    copied = vi.fn();
  const props = {
    document: source.document,
    edit: vi.fn(),
    busy: false,
    ...handlers,
    saved: source,
    onCopied: copied,
  };
  const view = render(<AuthoringSkillSettings {...props} canCopy={false} />);
  expect(screen.getByRole("button", { name: "另存副本" })).toBeDisabled();
  expect(screen.getByText("先保存当前修改，再另存副本。")).toBeVisible();
  view.rerender(<AuthoringSkillSettings {...props} canCopy />);
  fireEvent.click(screen.getByRole("button", { name: "另存副本" }));
  const child = screen.getByRole("dialog", { name: "另存技能副本" });
  expect(child).toBeVisible();
  expect(screen.getByLabelText("副本名称")).toHaveValue("货物检查 副本");
  fireEvent.click(within(child).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog", { name: "另存技能副本" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "技能设置" })).toBeVisible();
  expect(handlers.onClose).not.toHaveBeenCalled();
  expect(copied).not.toHaveBeenCalled();
});

it("edits the shared draft directly, but saves only when explicitly requested", () => {
  const seed = original();
  const before = structuredClone(seed);
  const handlers = callbacks();
  const onSave = vi.fn();
  function Harness() {
    const [document, setDocument] = useState(seed);
    return (
      <AuthoringSkillSettings
        document={document}
        edit={(change) =>
          setDocument((previous) => {
            const next = structuredClone(previous);
            change(next);
            return next;
          })
        }
        busy={false}
        {...handlers}
        onSave={() => onSave(document)}
      />
    );
  }
  render(<Harness />);
  expect(screen.getByRole("dialog", { name: "技能设置" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("技能名称", { exact: true }), {
    target: { value: "包裹外观检查" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "媒体能力" }), {
    target: { value: "video" },
  });
  fireEvent.change(screen.getByLabelText("说明（可留空）"), {
    target: { value: "按视频检查包裹状态。" },
  });
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    ...seed,
    display_name: "包裹外观检查",
    description: "按视频检查包裹状态。",
    media_requirement: "video",
  });
  expect(seed).toEqual(before);
  fireEvent.click(screen.getByRole("button", { name: "关闭技能设置" }));
  expect(handlers.onClose).toHaveBeenCalledOnce();
  expect(onSave).toHaveBeenCalledOnce();
});

it("keeps unresolved review content visible while backup and provenance start collapsed", () => {
  render(
    <AuthoringSkillSettings
      document={original()}
      edit={vi.fn()}
      busy={false}
      {...callbacks()}
      reviewContent={<p>区域二尚未确定，请先修改条件。</p>}
      originContent={<p>模型生成来源记录</p>}
    >
      <p>另一个需要审核的事项</p>
    </AuthoringSkillSettings>,
  );
  expect(screen.getByText("区域二尚未确定，请先修改条件。")).toBeVisible();
  expect(screen.getByText("另一个需要审核的事项")).toBeVisible();
  const more = screen.getByText("备份与更多操作").parentElement!;
  expect(more).not.toHaveAttribute("open");
  expect(screen.getByText("模型生成来源记录")).not.toBeVisible();
  fireEvent.click(screen.getByText("备份与更多操作"));
  expect(more).toHaveAttribute("open");
  expect(screen.getByText("模型生成来源记录")).toBeVisible();
});

it("routes backup operations to their explicit callbacks and permits selecting the same import twice", () => {
  const handlers = callbacks();
  render(
    <AuthoringSkillSettings
      document={original()}
      edit={vi.fn()}
      busy={false}
      {...handlers}
    />,
  );
  fireEvent.click(screen.getByText("备份与更多操作"));
  fireEvent.click(screen.getByRole("button", { name: "导出当前输入备份" }));
  fireEvent.click(screen.getByRole("button", { name: "重新加载服务器" }));
  const input = screen.getByLabelText("导入草稿备份");
  const file = new File(["{}"], "skill.json", { type: "application/json" });
  fireEvent.change(input, { target: { files: [file] } });
  expect(input).toHaveValue("");
  fireEvent.change(input, { target: { files: [file] } });
  expect(handlers.onImport).toHaveBeenCalledTimes(2);
  expect(handlers.onImport).toHaveBeenNthCalledWith(2, file);
  expect(handlers.onExport).toHaveBeenCalledOnce();
  expect(handlers.onReload).toHaveBeenCalledOnce();
  expect(handlers.onSave).not.toHaveBeenCalled();
});

it("disables editing and write actions while busy without trapping the close action", () => {
  const handlers = callbacks();
  render(
    <AuthoringSkillSettings
      document={original()}
      edit={vi.fn()}
      busy
      {...handlers}
    />,
  );
  expect(screen.getByLabelText("技能名称", { exact: true })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "媒体能力" })).toBeDisabled();
  expect(screen.getByLabelText("说明（可留空）")).toBeDisabled();
  fireEvent.click(screen.getByText("备份与更多操作"));
  expect(screen.getByLabelText("导入草稿备份")).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "导出当前输入备份" }),
  ).toBeDisabled();
  expect(screen.getByRole("button", { name: "重新加载服务器" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "关闭技能设置" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "关闭技能设置" }));
  expect(handlers.onClose).toHaveBeenCalledOnce();
});

it("does not allow an empty name to be saved and closes on native dialog cancel", () => {
  const handlers = callbacks();
  render(
    <AuthoringSkillSettings
      document={{ ...original(), display_name: "  " }}
      edit={vi.fn()}
      busy={false}
      {...handlers}
    />,
  );
  expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(handlers.onClose).toHaveBeenCalledOnce();
  expect(handlers.onSave).not.toHaveBeenCalled();
});

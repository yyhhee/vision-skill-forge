import { useState } from "react";
import {
  authoringKey,
  type AuthoringCapability,
  type AuthoringCondition,
  type AuthoringDraft,
} from "../../data/authoringApi";
import { newAuthoringCondition } from "../../data/authoringEditing";
import { Button, Modal } from "../ui";

/** Explicit draft construction. An empty parameter is a pending user choice, never a guessed rule. */
export function AuthoringCanvasAdd({
  document,
  catalog,
  initialBranch,
  edit,
  onSelect,
  onClose,
}: {
  document: AuthoringDraft;
  catalog: AuthoringCapability[];
  initialBranch?: string;
  edit: (change: (draft: AuthoringDraft) => void) => void;
  onSelect: (key: string) => void;
  onClose: () => void;
}) {
  const [branchKey, setBranchKey] = useState(
    initialBranch ?? document.branches[0]?.key ?? "",
  );
  const [parentKey, setParentKey] = useState("");
  const [kind, setKind] = useState("condition");
  const [capabilityId, setCapabilityId] = useState("target.detect");
  const branch = document.branches.find((b) => b.key === branchKey);
  const capability = catalog.find((c) => c.capability_id === capabilityId);
  const groups: AuthoringCondition[] = [];
  const collect = (nodes: AuthoringCondition[]) =>
    nodes.forEach((node) => {
      if (node.operator !== "ATOM" && node.operator !== "NOT")
        groups.push(node);
      collect(node.children);
    });
  if (branch) collect(branch.conditions);
  const add = () => {
    if (!branch || (kind === "condition" && !capability)) return;
    const key = authoringKey("condition");
    edit((draft) => {
      const owner = draft.branches.find((b) => b.key === branchKey)!;
      let destination = owner.conditions;
      const find = (
        nodes: AuthoringCondition[],
      ): AuthoringCondition | undefined => {
        for (const node of nodes) {
          if (node.key === parentKey) return node;
          const child = find(node.children);
          if (child) return child;
        }
      };
      if (parentKey) {
        const parent = find(owner.conditions);
        if (!parent || parent.operator === "ATOM" || parent.operator === "NOT")
          throw Error("当前括号组已变化，请重新选择。");
        destination = parent.children;
      }
      destination.push(
        kind === "condition"
          ? {
              ...newAuthoringCondition(),
              key,
              name: capability!.display_name,
              capability_id: capabilityId,
              parameters: Object.fromEntries(
                capability!.parameters
                  .filter((p) => p.default !== null)
                  .map((p) => [p.parameter_id, structuredClone(p.default)]),
              ),
            }
          : {
              ...newAuthoringCondition(),
              key,
              name:
                kind === "AND"
                  ? "全部满足条件组"
                  : kind === "OR"
                    ? "任一满足条件组"
                    : "取反条件组",
              operator: kind as "AND" | "OR" | "NOT",
              capability_id: null,
              parameters: {},
              children: Array.from(
                { length: kind === "NOT" ? 1 : 2 },
                newAuthoringCondition,
              ),
            },
      );
    });
    onSelect(key);
    onClose();
  };
  return (
    <Modal
      title="添加条件或逻辑组"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            disabled={!branch || (kind === "condition" && !capability)}
            onClick={add}
          >
            添加到画布
          </Button>
        </>
      }
    >
      <label>
        放入分支
        <select
          value={branchKey}
          onChange={(e) => {
            setBranchKey(e.target.value);
            setParentKey("");
          }}
        >
          <option value="">请选择分支</option>
          {document.branches.map((b) => (
            <option key={b.key} value={b.key}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        放置位置
        <select
          value={parentKey}
          onChange={(e) => setParentKey(e.target.value)}
        >
          <option value="">分支内，与现有条件并列</option>
          {groups.map((g) => (
            <option key={g.key} value={g.key}>
              括号组 / {g.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        添加内容
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="condition">业务条件</option>
          <option value="AND">逻辑组：全部满足（AND）</option>
          <option value="OR">逻辑组：任一满足（OR）</option>
          <option value="NOT">逻辑组：单项取反（NOT）</option>
        </select>
      </label>
      {kind === "condition" ? (
        <>
          <label>
            选择能力
            <select
              value={capabilityId}
              onChange={(e) => setCapabilityId(e.target.value)}
            >
              {catalog
                .filter(
                  (c) =>
                    !branch ||
                    c.media_requirements.includes(branch.media_type) ||
                    c.media_requirements.includes("both"),
                )
                .map((c) => (
                  <option key={c.capability_id} value={c.capability_id}>
                    {c.category} / {c.display_name}
                  </option>
                ))}
            </select>
          </label>
          <p>{capability?.description}</p>
        </>
      ) : (
        <p>
          新组包含{kind === "NOT" ? "一项" : "两项"}
          待配置条件；添加后可在画布逐项编辑，也可调整括号内的组合方式。
        </p>
      )}
      <p>
        添加后仍是草稿。需要补齐目标、来源和参数，并通过编译检查后才能验证图片；未接通的执行能力会在检查中说明。
      </p>
    </Modal>
  );
}

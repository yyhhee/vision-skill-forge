import {
  authoringKey,
  type AuthoringBranch,
  type AuthoringDraft,
  type AuthoringResult,
} from "../../data/authoringApi";
import { Button } from "../ui";
export function AuthoringBranchFields({
  selectedBranch,
  draft,
  selected,
  edit,
  setSelected,
  branchOutput,
  outputKinds,
  outputNames,
  onManageOutputs,
}: {
  selectedBranch: AuthoringBranch;
  draft: AuthoringDraft;
  selected: string;
  edit: (change: (doc: AuthoringDraft) => void) => void;
  setSelected: (key: string) => void;
  branchOutput: AuthoringResult | undefined;
  outputKinds: string[];
  outputNames: Record<string, string>;
  onManageOutputs: () => void;
}) {
  return (
    <>
      {" "}
      {selectedBranch && (
        <>
          <label>
            分支名称
            <input
              value={selectedBranch.name}
              onChange={(e) =>
                edit((d) => {
                  d.branches.find((b) => b.key === selected)!.name =
                    e.target.value;
                })
              }
            />
          </label>
          <p>
            当前分支时间：
            {selectedBranch.time.mode === "immediate"
              ? "当前画面立即判断"
              : "已设置视频时间约束"}
            。在下方“时间与有效期”编辑，不会复制到子条件。
          </p>
          <label>
            分支媒体
            <select
              value={selectedBranch.media_type}
              onChange={(e) =>
                edit((d) => {
                  d.branches.find((b) => b.key === selected)!.media_type = e
                    .target.value as "image" | "video";
                })
              }
            >
              <option value="image">图片</option>
              <option value="video">视频</option>
            </select>
          </label>
          <label>
            组合方式
            <select
              value={selectedBranch.logic}
              onChange={(e) =>
                edit((d) => {
                  d.branches.find((b) => b.key === selected)!.logic = e.target
                    .value as "AND" | "OR";
                })
              }
            >
              <option value="AND">全部条件满足</option>
              <option value="OR">任一条件满足</option>
              <option value="N_OF_M">至少指定项数满足</option>
            </select>
          </label>
          {selectedBranch.logic === "N_OF_M" && (
            <label>
              分支至少满足条件数
              <input
                type="number"
                min="1"
                max={selectedBranch.conditions.length}
                value={selectedBranch.required_count ?? ""}
                onChange={(e) =>
                  edit((d) => {
                    d.branches.find((b) => b.key === selected)!.required_count =
                      e.target.value ? Number(e.target.value) : null;
                  })
                }
              />
            </label>
          )}
          <Button
            disabled={!!branchOutput}
            onClick={() =>
              edit((d) => {
                d.results.push({
                  key: authoringKey("output"),
                  name: selectedBranch.name + "结果",
                  source_ref: `branch:${selected}`,
                  result_kind: outputKinds[0] ?? "entities",
                });
              })
            }
          >
            添加本分支输出
          </Button>
          {branchOutput && (
            <Button onClick={onManageOutputs}>
              管理本分支的{" "}
              {
                draft.results.filter(
                  (r) => r.source_ref === `branch:${selected}`,
                ).length
              }{" "}
              项输出
            </Button>
          )}
          {branchOutput && (
            <label>
              结果类型
              <select
                value={branchOutput.result_kind}
                onChange={(e) =>
                  edit((d) => {
                    d.results.find(
                      (r) => r.key === branchOutput.key,
                    )!.result_kind = e.target.value;
                  })
                }
              >
                {!outputKinds.includes(branchOutput.result_kind) && (
                  <option value={branchOutput.result_kind}>
                    原类型不兼容（请重新选择）
                  </option>
                )}
                {outputKinds.map((kind) => (
                  <option key={kind} value={kind}>
                    {outputNames[kind] ?? kind}
                  </option>
                ))}
              </select>
              <small>
                输出读取分支的组合结果，不会退回最后一项。实际类型将在编译检查中复核；改变条件不会自动覆盖已有输出。
              </small>
            </label>
          )}
          <Button
            onClick={() =>
              edit((d) => {
                const key = authoringKey("condition");
                d.branches
                  .find((b) => b.key === selected)!
                  .conditions.push({
                    key,
                    name: "新条件",
                    operator: "ATOM",
                    capability_id: "target.detect",
                    parameters: { targets: [] },
                    negated: false,
                    children: [],
                    required_count: null,
                  });
                setSelected(key);
              })
            }
          >
            添加条件
          </Button>
        </>
      )}
    </>
  );
}

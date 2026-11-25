import {
  authoringDependents,
  authoringKey,
  type AuthoringDraft,
  type AuthoringPattern,
} from "../../data/authoringApi";
import { sourceChoices } from "../../data/authoringEditing";
import {
  removeAuthoringNode,
  type AuthoringRemovalTarget,
} from "../../data/authoringRemoval";
import { Button } from "../ui";
import "./authoring-composition.css";
const modes: Record<string, string> = {
  all_active: "并行：所有成员当前都成立",
  all_completed: "所有成员均已完成",
  all_completed_within_window: "窗口内所有成员均完成",
  any: "任一成员成立",
  n_of_m: "至少指定项数成立",
  exclusive: "仅一个成员成立",
  sequence: "依次发生",
  absence: "锚点后未发生",
  repeat: "窗口内重复发生",
};
export function AuthoringComposition({
  document,
  edit,
  selected,
  setSelected,
  onRemove,
}: {
  document: AuthoringDraft;
  edit: (f: (d: AuthoringDraft) => void) => void;
  selected: string;
  setSelected: (key: string) => void;
  onRemove?: (target: AuthoringRemovalTarget) => void;
}) {
  const group = document.patterns.find((p) => p.key === selected);
  const correlationScope = group?.correlation_scope ?? "global";
  const correlationSource = group?.correlation_source_ref;
  const invalidGroupValidity =
    !!group?.validity &&
    (group.validity.mode !== "current_frame" || group.validity.seconds != null);
  const patch = (value: Partial<AuthoringPattern>) =>
    edit((d) => {
      Object.assign(
        d.patterns.find((p) => p.key === selected)!,
        value,
      );
    });
  const members = [
    ...document.branches
      .filter((b) => b.media_type === "video")
      .map((b) => ({ key: b.key, name: b.name })),
    ...document.patterns
      .filter((p) => p.key !== selected)
      .map((p) => ({ key: p.key, name: `编排组 / ${p.name}` })),
  ];
  const move = (index: number, delta: number) => {
    if (!group) return;
    const next = [...group.branch_keys];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    patch({ branch_keys: next });
  };
  return (
    <section aria-label="服务端分支编排" className="authoring-composition">
      <h2>组合分支，不修改分支内部条件</h2>
      <p>
        选择视频分支或已保存的编排组，设置先后、并行或任一成立；保存并检查后用于视频验证。
      </p>
      <div className="composition-group-picker">
        <Button
          onClick={() =>
            edit((d) => {
              const key = authoringKey("pattern");
              d.patterns.push({
                key,
                name: "新编排组",
                media_type: "video",
                mode: "all_active",
                branch_keys: [],
                correlation_scope: "global",
              });
              setSelected(key);
            })
          }
        >
          新建编排组
        </Button>
        <label>
          选择要编辑的组
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">请选择</option>
            {document.patterns.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {group && (
        <>
          <div className="composition-group-fields">
            <label>
              编排组名称
              <input
                value={group.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            <label>
              分支之间的关系
              <select
                value={group.mode}
                onChange={(e) => patch({ mode: e.target.value })}
              >
                {Object.entries(modes).map(([key, label]) => (
                  <option
                    value={key}
                    key={key}
                    disabled={["absence", "repeat"].includes(key)}
                  >
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="composition-notes">
            {group.mode !== "sequence" && group.transition && (
              <p>
                之前的先后间隔已保留，当前关系不使用；切回“依次发生”后可继续编辑。
              </p>
            )}
            <p>
              “未发生／重复”暂不能在这里新建。已有配置会保留，需经检查确认可运行。
            </p>
          </div>
          <div className="composition-members-grid">
            <fieldset className="composition-member-picker">
              <legend>选择成员（仅视频分支或其它编排组）</legend>
              {members.map((m) => (
                <label className="authoring-choice" key={m.key}>
                  <input
                    type="checkbox"
                    checked={group.branch_keys.includes(m.key)}
                    onChange={(e) =>
                      patch({
                        branch_keys: e.target.checked
                          ? [...group.branch_keys, m.key]
                          : group.branch_keys.filter((k) => k !== m.key),
                      })
                    }
                  />
                  {m.name}
                </label>
              ))}
            </fieldset>
            <section className="composition-selected-members">
              <h3>已选成员与步骤</h3>
              <ol className="composition-steps">
                {group.branch_keys.map((key, i) => (
                  <li key={key}>
                    <span className="composition-step-name">
                      <span className="composition-step-number">{i + 1}</span>
                      {members.find((m) => m.key === key)?.name ??
                        "原成员已不可用"}
                    </span>
                    <div className="composition-step-actions">
                      <Button disabled={i === 0} onClick={() => move(i, -1)}>
                        步骤{i + 1}上移
                      </Button>
                      <Button
                        disabled={i === group.branch_keys.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        步骤{i + 1}下移
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
          <div className="composition-threshold-fields">
            {group.mode === "n_of_m" && (
              <label>
                至少成立成员数
                <input
                  type="number"
                  min="1"
                  max={group.branch_keys.length}
                  value={group.required_count ?? ""}
                  onChange={(e) =>
                    patch({
                      required_count: e.target.value
                        ? Number(e.target.value)
                        : null,
                    })
                  }
                />
              </label>
            )}
            {["all_completed_within_window", "absence", "repeat"].includes(
              group.mode,
            ) && (
              <label>
                观察窗口（秒）
                <input
                  type="number"
                  min="0.1"
                  value={group.window_seconds ?? ""}
                  onChange={(e) =>
                    patch({
                      window_seconds: e.target.value
                        ? Number(e.target.value)
                        : null,
                    })
                  }
                />
              </label>
            )}
          </div>
          <details className="composition-advanced" open key={group.key}>
            <summary>
              时间与成员关联
              <span className="composition-settings-summary">
                {group.mode === "sequence" &&
                  `间隔 ${group.transition?.minimum_seconds ?? 0} 秒至 ${group.transition?.maximum_seconds == null ? "不限" : `${group.transition.maximum_seconds} 秒`} · `}
                {group.mode === "sequence" &&
                  `${({ "previous.start": "从前一步开始", "previous.qualified": "从前一步满足", "previous.end": "从前一步结束" } as Record<string, string>)[group.transition?.from_anchor ?? "previous.qualified"] ?? "原间隔起点"} · `}
                {(
                  {
                    global: "同一媒体整体",
                    object: "同一目标",
                    track: "同一轨迹",
                    region: "同一区域",
                    pair: "原目标对",
                  } as Record<string, string>
                )[group.correlation_scope ?? "global"] ?? "原关联设置"}
                {group.correlation_scope &&
                  group.correlation_scope !== "global" &&
                  group.correlation_source_ref &&
                  ` · ${sourceChoices(document).find((source) => source.id === group.correlation_source_ref)?.name ?? document.resources.find((resource) => `resource:${resource.key}` === group.correlation_source_ref)?.name ?? "关联来源待确认"}`}
              </span>
            </summary>
            {group.mode === "sequence" && (
              <fieldset className="composition-transition-fields">
                <legend>前一步到后一步</legend>
                <label>
                  从前一步什么时候开始计间隔
                  <select
                    value={
                      group.transition?.from_anchor ?? "previous.qualified"
                    }
                    onChange={(e) =>
                      patch({
                        transition: {
                          from_anchor: e.target.value,
                          to_anchor: "next.start",
                          minimum_seconds:
                            group.transition?.minimum_seconds ?? 0,
                          maximum_seconds:
                            group.transition?.maximum_seconds ?? null,
                        },
                      })
                    }
                  >
                    <option value="previous.start">前一步开始</option>
                    <option value="previous.qualified">前一步满足</option>
                    <option value="previous.end">前一步结束</option>
                  </select>
                </label>
                <label>
                  最短间隔（秒）
                  <input
                    type="number"
                    min="0"
                    value={group.transition?.minimum_seconds ?? 0}
                    onChange={(e) =>
                      patch({
                        transition: {
                          ...group.transition,
                          from_anchor:
                            group.transition?.from_anchor ??
                            "previous.qualified",
                          minimum_seconds: Number(e.target.value),
                          maximum_seconds:
                            group.transition?.maximum_seconds ?? null,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  最长间隔（秒，留空不限制）
                  <input
                    type="number"
                    min="0"
                    value={group.transition?.maximum_seconds ?? ""}
                    onChange={(e) =>
                      patch({
                        transition: {
                          ...group.transition,
                          from_anchor:
                            group.transition?.from_anchor ??
                            "previous.qualified",
                          minimum_seconds:
                            group.transition?.minimum_seconds ?? 0,
                          maximum_seconds: e.target.value
                            ? Number(e.target.value)
                            : null,
                        },
                      })
                    }
                  />
                </label>
              </fieldset>
            )}
            <div className="composition-correlation-fields">
              <label>
                成员组合范围
                <select
                  value={correlationScope}
                  onChange={(e) =>
                    patch({
                      correlation_scope: e.target.value,
                      correlation_source_ref: null,
                    })
                  }
                >
                  <option value="global">同一视频整体</option>
                  <option value="object" disabled>同一目标（暂不可用）</option>
                  <option value="track" disabled>同一轨迹（暂不可用）</option>
                  <option value="region" disabled>同一区域（暂不可用）</option>
                  {correlationScope === "pair" && (
                    <option value="pair" disabled>原目标对配置（暂不可用）</option>
                  )}
                </select>
              </label>
              <p>
                当前支持组合同一段视频中的分支事件。要求成员属于同一目标、轨迹或区域的跨分支关联，尚不能运行。
              </p>
              {(correlationScope !== "global" || correlationSource) && (
                <div role="status">
                  <p>
                    原关联配置已保留，尚未修改。
                    {correlationSource &&
                      `原来源：${sourceChoices(document).find((source) => source.id === correlationSource)?.name ?? document.resources.find((resource) => `resource:${resource.key}` === correlationSource)?.name ?? "来源已不可用"}。`}
                    可保留草稿，或明确改为同一视频整体；后者不再要求成员属于同一个目标。
                  </p>
                  <Button
                    onClick={() =>
                      patch({
                        correlation_scope: "global",
                        correlation_source_ref: null,
                      })
                    }
                  >
                    改为同一视频整体并移除关联
                  </Button>
                </div>
              )}
            </div>
          </details>
          <div className="composition-notes">
            <p>编排结果按事件自身的起止时间有效，无需再设置保持时长。</p>
            {invalidGroupValidity && (
              <div role="status">
                <p>
                  原有效期配置已保留：
                  {group.validity?.mode === "hold"
                    ? `再保持${group.validity.seconds ?? "未填写"}秒`
                    : group.validity?.mode === "until_end"
                      ? "保持到视频结束"
                      : `当前模式保留了${group.validity?.seconds}秒保持时长`}
                  。此设置不能用于编排事件，请明确恢复后再检查。
                </p>
                <Button onClick={() => patch({ validity: { mode: "current_frame" } })}>
                  恢复按事件起止时间有效
                </Button>
              </div>
            )}
          </div>
          <div className="composition-dependencies">
            <p>
              被引用：
              {[
                ...document.patterns
                  .filter((p) => p.branch_keys.includes(group.key))
                  .map((p) => p.name),
                ...authoringDependents(document, `pattern:${group.key}`),
              ]
                .filter((v, i, a) => a.indexOf(v) === i)
                .join("、") || "没有下游引用"}
            </p>
            <Button
              variant="danger"
              onClick={() =>
                onRemove
                  ? onRemove({ kind: "pattern", key: selected })
                  : edit((d) => {
                      Object.assign(
                        d,
                        removeAuthoringNode(d, {
                          kind: "pattern",
                          key: selected,
                        }),
                      );
                      setSelected("");
                    })
              }
            >
              删除此编排组
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

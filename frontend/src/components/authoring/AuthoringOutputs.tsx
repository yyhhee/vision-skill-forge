import { useEffect, useRef } from "react";
import {
  authoringKey,
  authoringResultKinds,
  type AuthoringCapability,
  type AuthoringDraft,
  type AuthoringFinal,
} from "../../data/authoringApi";
import { sourceChoices } from "../../data/authoringEditing";
import { connectionSources } from "../../data/authoringConnections";
import {
  removeAuthoringNode,
  type AuthoringRemovalTarget,
} from "../../data/authoringRemoval";
import { Button } from "../ui";
const names: Record<string, string> = {
  entities: "目标列表",
  count: "数量",
  value: "数值",
  boolean: "是否满足",
  decision: "判断结果",
  tracks: "轨迹列表",
  events: "事件列表",
};
export function AuthoringOutputs({
  document,
  catalog,
  edit,
  focus,
  onRemove,
}: {
  document: AuthoringDraft;
  catalog: AuthoringCapability[];
  edit: (f: (d: AuthoringDraft) => void) => void;
  focus?: string;
  onRemove?: (target: AuthoringRemovalTarget) => void;
}) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focus) return;
    const target = Array.from(
      root.current?.querySelectorAll<HTMLElement>("[data-output-key]") ?? [],
    ).find((element) => element.dataset.outputKey === focus);
    if (target) {
      target.scrollIntoView?.({ block: "start", behavior: "instant" });
      target
        .querySelector<HTMLInputElement>("input")
        ?.focus({ preventScroll: true });
    }
  }, [focus]);
  const choices = sourceChoices(document);
  const final = document.final_decision;
  const cooldownSeconds = Number(document.trigger_policy.cooldown_seconds ?? 0);
  const finalChoices = choices.filter(
    (s) => s.id.startsWith("branch:") || s.id.startsWith("pattern:"),
  );
  const patchFinal = (value: Partial<AuthoringFinal>) =>
    edit((d) => {
      Object.assign(d.final_decision!, value);
    });
  const kinds = (source: string) =>
    authoringResultKinds(document, source, catalog);
  const unitField = (result: AuthoringDraft["results"][number]) => (
    <label>
      显示单位（可选）
      <input
        aria-label="显示单位（可选）"
        placeholder="例如：辆、个、米"
        value={result.unit ?? ""}
        onChange={(event) =>
          edit((draft) => {
            draft.results.find((item) => item.key === result.key)!.unit =
              event.target.value === "" ? null : event.target.value;
          })
        }
      />
      <small>仅用于结果显示，不会换算数值或改变判断条件。</small>
    </label>
  );
  const outputSources = connectionSources(document, catalog).filter(
    (source) =>
      source.valueType !== "unknown" &&
      source.resultKinds.some((kind) => names[kind]),
  );
  const sourceGroups = new Map<string, typeof outputSources>();
  outputSources.forEach((source) => {
    const label = source.resultKinds
      .map((kind) => names[kind])
      .filter(Boolean)
      .join("、");
    sourceGroups.set(label, [...(sourceGroups.get(label) ?? []), source]);
  });
  return (
    <section ref={root} aria-label="服务端最终判定与输出">
      <h2>最终判定与业务输出</h2>
      <p>
        组合规则与显示结果分开设置。不填技术ID，也不会更换来源后悄悄改类型。
      </p>
      {!final ? (
        <Button
          disabled={!finalChoices.length}
          onClick={() =>
            edit((d) => {
              d.final_decision = {
                name: "最终判定",
                combination: "AND",
                source_refs: [finalChoices[0].id],
              };
            })
          }
        >
          从首个分支或组建立最终判定
        </Button>
      ) : (
        <fieldset data-output-key="final">
          <legend>最终判定</legend>
          <label>
            判定名称
            <input
              value={final.name}
              onChange={(e) => patchFinal({ name: e.target.value })}
            />
          </label>
          <label>
            最终组合
            <select
              value={final.combination}
              onChange={(e) =>
                patchFinal({
                  combination: e.target.value as AuthoringFinal["combination"],
                })
              }
            >
              <option value="AND">全部满足</option>
              <option value="OR">任一满足</option>
              <option value="N_OF_M">至少指定项数</option>
            </select>
          </label>
          {finalChoices.map((s) => (
            <label className="authoring-choice" key={s.id}>
              <input
                type="checkbox"
                checked={final.source_refs.includes(s.id)}
                onChange={(e) =>
                  patchFinal({
                    source_refs: e.target.checked
                      ? [...final.source_refs, s.id]
                      : final.source_refs.filter((r) => r !== s.id),
                  })
                }
              />
              {s.name}
            </label>
          ))}
          {final.combination === "N_OF_M" && (
            <label>
              至少满足分支或组数
              <input
                type="number"
                min="1"
                max={final.source_refs.length}
                value={final.required_count ?? ""}
                onChange={(e) =>
                  patchFinal({
                    required_count: e.target.value
                      ? Number(e.target.value)
                      : null,
                  })
                }
              />
            </label>
          )}
          <Button
            variant="danger"
            onClick={() =>
              onRemove
                ? onRemove({ kind: "final", key: "primary" })
                : edit((d) =>
                    Object.assign(
                      d,
                      removeAuthoringNode(d, { kind: "final", key: "primary" }),
                    ),
                  )
            }
          >
            移除最终判定
          </Button>
        </fieldset>
      )}
      <Button
        disabled={!choices.length}
        onClick={() =>
          edit((d) =>
            d.results.push({
              key: authoringKey("output"),
              name: "新输出",
              source_ref: choices[0].id,
              result_kind: kinds(choices[0].id)[0] ?? "boolean",
            }),
          )
        }
      >
        添加业务输出
      </Button>
      {document.results.map((result) => (
        <fieldset key={result.key} data-output-key={result.key}>
          <legend>{result.name}</legend>
          <label>
            输出名称
            <input
              value={result.name}
              onChange={(e) =>
                edit((d) => {
                  d.results.find((r) => r.key === result.key)!.name =
                    e.target.value;
                })
              }
            />
          </label>
          <label>
            输出来源
            <select
              aria-label="输出来源"
              value={result.source_ref}
              onChange={(e) =>
                edit((d) => {
                  d.results.find((r) => r.key === result.key)!.source_ref =
                    e.target.value;
                })
              }
            >
              <option value="">请选择来源</option>
              {result.source_ref &&
                !outputSources.some((s) => s.ref === result.source_ref) && (
                  <option value={result.source_ref}>
                    原来源不兼容或不可用（保留待修正）
                  </option>
                )}
              {[...sourceGroups].map(([label, sources]) => (
                <optgroup label={label} key={label}>
                  {sources.map((s) => (
                    <option key={s.ref} value={s.ref}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label>
            业务结果类型
            <select
              aria-label="业务结果类型"
              value={result.result_kind}
              onChange={(e) =>
                edit((d) => {
                  d.results.find((r) => r.key === result.key)!.result_kind =
                    e.target.value;
                })
              }
            >
              {result.source_ref &&
                !kinds(result.source_ref).includes(result.result_kind) && (
                  <option value={result.result_kind} disabled>
                    {names[result.result_kind] ?? "原类型"}
                    （与当前来源不兼容，待修改）
                  </option>
                )}
              {(result.source_ref
                ? kinds(result.source_ref)
                : Object.keys(names)
              )
                .filter((k) => names[k])
                .map((k) => (
                  <option value={k} key={k}>
                    {names[k] ?? k}
                  </option>
                ))}
            </select>
          </label>
          {["count", "value"].includes(result.result_kind) ? (
            unitField(result)
          ) : result.unit != null ? (
            <details>
              <summary>原有显示单位</summary>
              <p>
                当前结果不是数量或数值，已有单位仍保留；可在这里明确修改或清空。切换结果类型不会自动删除单位。
              </p>
              {unitField(result)}
            </details>
          ) : null}
          {result.source_ref &&
            !kinds(result.source_ref).includes(result.result_kind) && (
              <p role="status">
                已保留原结果类型，但它与当前来源不兼容。请在“业务结果类型”中明确选择要显示的结果；保存和检查前不会自动替换。
              </p>
            )}
          <details
            open={
              (!!result.save_policy && result.save_policy !== "always") ||
              result.evidence_policy === "none"
            }
          >
            <summary>验证结果保存设置</summary>
            <label>
              结果保存方式
              <select
                aria-label="结果保存方式"
                value={result.save_policy ?? "always"}
                onChange={(e) =>
                  edit((d) => {
                    d.results.find((r) => r.key === result.key)!.save_policy =
                      e.target.value;
                  })
                }
              >
                <option value="always">保存每次验证结果</option>
                <option value="on_match" disabled>
                  仅命中时保存（尚未接入）
                </option>
                <option value="on_change" disabled>
                  结果变化时保存（尚未接入）
                </option>
                <option value="never" disabled>
                  不保存结果（尚未接入）
                </option>
              </select>
            </label>
            <label>
              验证证据留存
              <select
                aria-label="验证证据留存"
                value={result.evidence_policy ?? "optional"}
                onChange={(e) =>
                  edit((d) => {
                    d.results.find(
                      (r) => r.key === result.key,
                    )!.evidence_policy = e.target.value;
                  })
                }
              >
                <option value="required">必须留存</option>
                <option value="optional">允许留存</option>
                <option value="none" disabled>
                  不留存（当前验证不可用）
                </option>
              </select>
            </label>
            <p>
              每次验证保留输入、结果和证据，包含未命中。原有不支持的策略保持原值，需明确改回可用设置后才能运行。
            </p>
          </details>
          <Button
            variant="danger"
            onClick={() =>
              onRemove
                ? onRemove({ kind: "output", key: result.key })
                : edit((d) =>
                    Object.assign(
                      d,
                      removeAuthoringNode(d, {
                        kind: "output",
                        key: result.key,
                      }),
                    ),
                  )
            }
          >
            删除输出：{result.name}
          </Button>
        </fieldset>
      ))}
      {cooldownSeconds !== 0 && (
        <aside aria-label="原有事件冷却">
          <p>
            已保存的事件冷却为 {cooldownSeconds} 秒。
            当前图片和视频验证无法执行此设置。
          </p>
          <Button
            onClick={() =>
              edit((draft) => {
                draft.trigger_policy.cooldown_seconds = 0;
              })
            }
          >
            取消事件冷却
          </Button>
        </aside>
      )}
    </section>
  );
}

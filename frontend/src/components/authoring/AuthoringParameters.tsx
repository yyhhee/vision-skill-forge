import type { ReactNode } from "react";
import {
  allAuthoringConditions,
  type AuthoringCapability,
  type AuthoringCondition,
  type AuthoringDraft,
} from "../../data/authoringApi";
import { connectionCandidates } from "../../data/authoringConnections";
import { parameterPresentation } from "../../data/authoringParameterPresentation";
import "./authoring-parameters.css";
export function AuthoringParameters({
  capability,
  catalog,
  selectedCondition,
  draft,
  changeCondition,
}: {
  capability: AuthoringCapability | undefined;
  catalog: AuthoringCapability[];
  selectedCondition: AuthoringCondition;
  draft: AuthoringDraft | null;
  changeCondition: (change: (c: AuthoringCondition) => void) => void;
}) {
  return (
    <>
      <label>
        这一步的作用
        <select
          aria-label="这一步的作用"
          value={selectedCondition.role ?? "predicate"}
          onChange={(event) =>
            changeCondition((condition) => {
              condition.role = event.target.value as "predicate" | "support";
            })
          }
        >
          <option value="predicate">参与分支判断</option>
          <option value="support">仅提供输入</option>
        </select>
        <small>
          准备步骤仅提供输入，不参与此层的真假组合；其结果仍可供其它条件或业务输出使用。
        </small>
      </label>
      {capability?.parameters.map((p) => {
        const presentation = parameterPresentation(
          capability,
          selectedCondition,
          p,
        );
        if (presentation.hidden) return null;
        const { value, active, choices } = presentation;
        const patch = (next: unknown) =>
          changeCondition((c) => {
            c.parameters[p.parameter_id] = next;
          });
        const choiceValue = (raw: string) =>
          choices.find((choice) => String(choice) === raw) ?? null;
        const choiceLabel = (choice: unknown) =>
          p.choice_labels?.[String(choice)] ?? String(choice);
        const refs =
          draft && p.editor === "source_select"
            ? connectionCandidates(
                draft,
                catalog,
                `condition:${selectedCondition.key}:${p.parameter_id}`,
              ).map((source) => ({ id: source.ref, name: source.name }))
            : [];
        const wrap = (field: ReactNode) =>
          active ? (
            field
          ) : (
            <details
              key={p.parameter_id}
              className="authoring-inactive-parameter"
            >
              <summary>{p.label}：当前模式不使用</summary>
              <p>
                保留原值，不会自动修改。如配置检查提示不兼容，可在此调整或恢复默认。
              </p>
              {field}
              <button
                type="button"
                onClick={() => patch(structuredClone(p.default))}
              >
                恢复此项默认值
              </button>
            </details>
          );
        if (p.editor === "source_select" && Array.isArray(value)) {
          const selectedRefs = value.map(String);
          const unavailable = selectedRefs.filter(
            (ref) => !refs.some((source) => source.id === ref),
          );
          return wrap(
            <fieldset key={p.parameter_id} className="authoring-source-choices">
              <legend>
                {p.label}
                {p.required ? "（必填）" : ""}
              </legend>
              <p>勾选一个或多个已有结果。</p>
              {unavailable.map((ref, index) => (
                <label key={ref}>
                  <input
                    type="checkbox"
                    checked
                    onChange={() =>
                      patch(selectedRefs.filter((source) => source !== ref))
                    }
                  />
                  原来源 {index + 1} 已不可用（取消勾选可移除）
                </label>
              ))}
              {refs.map((source) => (
                <label key={source.id}>
                  <input
                    type="checkbox"
                    checked={selectedRefs.includes(source.id)}
                    onChange={(event) =>
                      patch(
                        event.target.checked
                          ? [...selectedRefs, source.id]
                          : selectedRefs.filter((ref) => ref !== source.id),
                      )
                    }
                  />
                  {source.name}
                </label>
              ))}
              {!refs.length && (
                <p>
                  还没有可用来源。请先添加同一媒体中类型兼容的检测或筛选条件。
                </p>
              )}
              <small>{p.help}</small>
            </fieldset>,
          );
        }
        return wrap(
          <label key={p.parameter_id}>
            {p.label}
            {p.required ? "（必填）" : ""}
            {p.editor === "boolean" ? (
              <input
                type="checkbox"
                checked={!!value}
                onChange={(e) => patch(e.target.checked)}
              />
            ) : p.editor === "source_select" ? (
              <select
                value={String(value ?? "")}
                onChange={(e) => patch(e.target.value)}
              >
                <option value="">请选择来源</option>
                {!!value && !refs.some((ref) => ref.id === value) && (
                  <option value={String(value)}>
                    原来源不兼容或不可用（保留待修正）
                  </option>
                )}
                {refs.map((ref) => (
                  <option key={ref.id} value={ref.id}>
                    {ref.name}
                  </option>
                ))}
              </select>
            ) : p.choices.length ||
              Object.keys(p.choices_by_parameter ?? {}).length ? (
              p.editor === "multi_select" ? (
                <select
                  multiple
                  value={Array.isArray(value) ? value.map(String) : []}
                  onChange={(e) =>
                    patch(
                      Array.from(e.target.selectedOptions, (option) =>
                        choiceValue(option.value),
                      ),
                    )
                  }
                >
                  {choices.map((choice) => (
                    <option value={String(choice)} key={String(choice)}>
                      {choiceLabel(choice)}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  value={String(value ?? "")}
                  onChange={(e) => patch(choiceValue(e.target.value))}
                >
                  <option value="">请选择</option>
                  {value != null &&
                    value !== "" &&
                    !choices.some(
                      (choice) => String(choice) === String(value),
                    ) && (
                      <option value={String(value)}>
                        原选项在此模式不可用（保留待修正）
                      </option>
                    )}
                  {choices.map((choice) => (
                    <option value={String(choice)} key={String(choice)}>
                      {choiceLabel(choice)}
                    </option>
                  ))}
                </select>
              )
            ) : [
                "number",
                "duration",
                "frames",
                "percentage",
                "angle_degrees",
              ].includes(p.editor) ? (
              <input
                type="number"
                value={typeof value === "number" ? value : ""}
                min={p.minimum ?? undefined}
                max={p.maximum ?? undefined}
                onChange={(e) =>
                  patch(e.target.value === "" ? null : Number(e.target.value))
                }
              />
            ) : ["scene_resource_select", "direction_resource_select"].includes(
                p.editor,
              ) ? (
              <select
                value={String(value ?? "")}
                onChange={(e) => patch(e.target.value)}
              >
                <option value="">请选择区域或方向</option>
                {p.editor === "scene_resource_select" && (
                  <option value="full_frame">全画面</option>
                )}
                {draft?.resources
                  .filter(
                    (r) =>
                      r.resource_type ===
                        (p.editor === "direction_resource_select"
                          ? "direction"
                          : "region") &&
                      r.media_types.includes(
                        draft.branches.find((b) =>
                          allAuthoringConditions([b]).some(
                            (c) => c.key === selectedCondition.key,
                          ),
                        )?.media_type as "image" | "video",
                      ),
                  )
                  .map((r) => (
                    <option key={r.key} value={`resource:${r.key}`}>
                      {r.name}
                    </option>
                  ))}
                {!!value &&
                  value !== "full_frame" &&
                  !draft?.resources.some(
                    (r) => `resource:${r.key}` === value,
                  ) && (
                    <option value={String(value)}>
                      原资源不可用（保留待修正）
                    </option>
                  )}
              </select>
            ) : p.editor === "condition_tree" ? (
              <p>
                此能力的内部条件参数保留只读；外围括号逻辑请在完整条件树中编辑。
              </p>
            ) : (
              <input
                value={
                  Array.isArray(value) ? value.join("，") : String(value ?? "")
                }
                readOnly={p.editor === "readonly"}
                onChange={(e) => patch(e.target.value)}
                onBlur={(e) => {
                  if (p.editor === "multi_select")
                    patch(
                      e.target.value
                        .split(/[,，]/)
                        .map((v) => v.trim())
                        .filter(Boolean),
                    );
                }}
              />
            )}
            <small>{p.help}</small>
          </label>,
        );
      })}
    </>
  );
}

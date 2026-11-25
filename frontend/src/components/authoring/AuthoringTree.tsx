import {
  type AuthoringCondition,
  type AuthoringDraft,
} from "../../data/authoringApi";
import { Button } from "../ui";
import {
  dissolveCondition,
  moveCondition,
  newAuthoringCondition,
  wrapCondition,
} from "../../data/authoringEditing";
export function AuthoringTree({
  document,
  selected,
  onSelect,
  edit,
}: {
  document: AuthoringDraft;
  selected: string;
  onSelect: (key: string) => void;
  edit: (fn: (d: AuthoringDraft) => void) => void;
}) {
  const render = (nodes: AuthoringCondition[]): React.ReactNode => (
    <ul>
      {nodes.map((c) => (
        <li key={c.key}>
          <button
            aria-pressed={selected === c.key}
            onClick={() => onSelect(c.key)}
          >
            {c.name} · {c.operator === "ATOM" ? "条件" : `${c.operator} 括号组`}
          </button>
          {c.children.length > 0 && render(c.children)}
        </li>
      ))}
    </ul>
  );
  return (
    <section aria-label="完整条件树">
      <h3>条件树 · 点击任意层级编辑</h3>
      {document.branches.map((b) => (
        <div key={b.key}>
          <button onClick={() => onSelect(b.key)}>
            {b.name}（{b.logic}）
          </button>
          {render(b.conditions)}
        </div>
      ))}
      {document.branches.some((b) => find(b.conditions, selected)) && (
        <div className="authoring-actions">
          <Button onClick={() => edit((d) => moveCondition(d, selected, -1))}>
            条件上移
          </Button>
          <Button onClick={() => edit((d) => moveCondition(d, selected, 1))}>
            条件下移
          </Button>
          <Button
            onClick={() => edit((d) => wrapCondition(d, selected, "AND"))}
          >
            加 AND 括号组
          </Button>
          <Button onClick={() => edit((d) => wrapCondition(d, selected, "OR"))}>
            加 OR 括号组
          </Button>
          <Button
            onClick={() => edit((d) => wrapCondition(d, selected, "NOT"))}
          >
            取反此条件
          </Button>
          <Button onClick={() => edit((d) => dissolveCondition(d, selected))}>
            解散当前括号组
          </Button>
        </div>
      )}
      <p>
        新建 AND/OR
        组会保留当前条件并加入一个待配置条件，不会自动猜测业务。改变顺序不等于添加视频先后关系。
      </p>
    </section>
  );
}
function find(nodes: AuthoringCondition[], key: string): boolean {
  return nodes.some((c) => c.key === key || find(c.children, key));
}
export function AuthoringGroupFields({
  condition,
  onChange,
}: {
  condition: AuthoringCondition;
  onChange: (fn: (c: AuthoringCondition) => void) => void;
}) {
  return (
    <>
      <label>
        括号内如何组合
        <select
          value={condition.operator}
          onChange={(e) =>
            onChange((c) => {
              c.operator = e.target.value as AuthoringCondition["operator"];
            })
          }
        >
          <option value="AND" disabled={condition.children.length < 2}>
            全部满足
          </option>
          <option value="OR" disabled={condition.children.length < 2}>
            任一满足
          </option>
          <option value="NOT" disabled={condition.children.length !== 1}>
            单项取反
          </option>
          <option value="N_OF_M" disabled={condition.children.length < 2}>
            至少满足指定项数
          </option>
        </select>
      </label>
      {condition.operator === "N_OF_M" && (
        <label>
          至少满足项数
          <input
            type="number"
            min="1"
            max={condition.children.length}
            value={condition.required_count ?? ""}
            onChange={(e) =>
              onChange((c) => {
                c.required_count = e.target.value
                  ? Number(e.target.value)
                  : null;
              })
            }
          />
        </label>
      )}
      {condition.operator !== "NOT" && (
        <Button
          onClick={() =>
            onChange((c) => c.children.push(newAuthoringCondition()))
          }
        >
          向括号组添加条件
        </Button>
      )}
    </>
  );
}

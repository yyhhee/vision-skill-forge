import { useEffect, type CSSProperties } from "react";
import {
  Handle,
  Position,
  useUpdateNodeInternals,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  ArrowRightIcon,
  BellIcon,
  HashIcon,
  InfinityIcon,
  ImageIcon,
  MapPinIcon,
  PencilSimpleIcon,
  ShareNetworkIcon,
  StackIcon,
  SwatchesIcon,
  TargetIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import type {
  ConnectionSource,
  ConnectionTarget,
} from "../../data/authoringConnections";
import type { AuthoringRemovalTarget } from "../../data/authoringRemoval";
import type {
  WorkbenchCard,
  WorkbenchCondition,
  WorkbenchReference,
} from "../../data/authoringWorkbenchProjection";

export type WorkbenchData = {
  card: WorkbenchCard;
  selected: string;
  choose: (card: WorkbenchCard) => void;
  chooseCondition: (key: string) => void;
  chooseReference: (ref: WorkbenchReference) => void;
  sources: ConnectionSource[];
  targets: ConnectionTarget[];
  editable: boolean;
  choosePort: (targetId: string) => void;
  addCondition?: (branchKey?: string) => void;
  remove?: (target: AuthoringRemovalTarget) => void;
};
export type WorkbenchNode = Node<WorkbenchData, "workbench">;
const tones = ["#f59e0b", "#14b8a6", "#6366f1", "#e879ab"];

function Ports({ ownerRef, data }: { ownerRef: string; data: WorkbenchData }) {
  const source = data.sources.find((port) => port.ref === ownerRef);
  const targets = data.targets.filter((port) => port.ownerRef === ownerRef);
  if (!source && !targets.length) return null;
  return (
    <div
      className="aw-ports nodrag nopan"
      aria-label={`${source?.name ?? targets[0]?.name}连接端口`}
    >
      {targets.map((port) => (
        <div className="aw-port aw-input-port" key={port.id}>
          <Handle
            id={port.id}
            type="target"
            position={Position.Left}
            isConnectable={data.editable}
            aria-label={`输入端口：${port.name}`}
          />
          <button
            type="button"
            disabled={!data.editable}
            onClick={() => data.choosePort(port.id)}
            title="选择或断开此输入的来源"
          >
            {port.parameterId === "source_ref"
              ? "输入来源"
              : port.parameterId === "source_refs"
                ? "判断来源"
                : port.name.split(" / ").slice(1).join(" / ")}
            <span>
              {port.currentSources.length
                ? `已连接${port.currentSources.length}项`
                : "待连接"}
            </span>
          </button>
        </div>
      ))}
      {source && (
        <div className="aw-port aw-output-port">
          <span>{ownerRef.startsWith("branch:") ? "分支结果" : "结果"}</span>
          <Handle
            id={source.ref}
            type="source"
            position={Position.Right}
            isConnectable={data.editable}
            aria-label={`输出端口：${source.name}`}
          />
        </div>
      )}
    </div>
  );
}

function ReferenceButton({
  reference,
  choose,
}: {
  reference: WorkbenchReference;
  choose: (ref: WorkbenchReference) => void;
}) {
  return (
    <button
      type="button"
      className={`aw-reference nodrag nopan${reference.missing ? " aw-missing" : ""}`}
      disabled={reference.missing}
      data-source-ref={reference.ref}
      title={`${reference.label} (${reference.ref})`}
      aria-label={
        reference.missing ? reference.label : `定位来源：${reference.label}`
      }
      onClick={(event) => {
        event.stopPropagation();
        choose(reference);
      }}
    >
      {reference.missing ? "! " : "↗ "}
      {reference.label}
    </button>
  );
}

function ConditionRow({
  condition,
  data,
  depth = 0,
}: {
  condition: WorkbenchCondition;
  data: WorkbenchData;
  depth?: number;
}) {
  const grouped = condition.operator !== "ATOM";
  const support = condition.role === "support";
  const preparationChildren = condition.children.filter(
    (child) => child.role === "support",
  );
  const predicateChildren = condition.children.filter(
    (child) => child.role !== "support",
  );
  const Icon = grouped
    ? StackIcon
    : condition.capability?.includes("color")
      ? SwatchesIcon
      : condition.capability?.includes("count")
        ? HashIcon
        : condition.capability?.startsWith("spatial.")
          ? MapPinIcon
          : TargetIcon;
  const details = [...condition.parameters, ...condition.facts].join(" · ");
  return (
    <div
      className={`aw-condition${grouped ? " aw-condition-group" : ""}${support ? " aw-condition-support" : ""}${data.selected === condition.key ? " aw-selected-condition" : ""}`}
      data-condition-key={condition.key}
      data-condition-role={support ? "support" : "predicate"}
      data-condition-depth={Math.min(depth, 3)}
    >
      <button
        type="button"
        className="aw-condition-edit nodrag nopan"
        aria-label={`编辑条件：${condition.name}`}
        title={[condition.name, condition.capability, details]
          .filter(Boolean)
          .join("\n")}
        onClick={(event) => {
          event.stopPropagation();
          data.chooseCondition(condition.key);
        }}
      >
        <span className="aw-condition-title">
          <Icon
            size={24}
            weight={grouped ? "regular" : "fill"}
            aria-hidden="true"
          />
          <strong>
            {condition.negated && <span className="aw-not">NOT · </span>}
            {condition.name}
          </strong>
          <PencilSimpleIcon
            size={15}
            className="aw-row-pencil"
            aria-hidden="true"
          />
        </span>
        {support && (
          <span className="aw-group-logic">准备步骤（提供输入）</span>
        )}
        {grouped && (
          <span className="aw-group-logic">
            {support ? "组内：" : ""}
            {condition.logic} <b>{condition.operator}</b>
          </span>
        )}
        {!grouped && !condition.capability && (
          <span className="aw-missing">尚未选择能力</span>
        )}
      </button>
      {data.remove && (
        <button
          type="button"
          className="aw-remove-condition nodrag nopan"
          aria-label={`删除条件：${condition.name}`}
          title="删除此条件（先查看影响）"
          disabled={!data.editable}
          onClick={(event) => {
            event.stopPropagation();
            data.remove!({ kind: "condition", key: condition.key });
          }}
        >
          <TrashIcon size={15} />
        </button>
      )}
      {condition.references.length > 0 && (
        <div className="aw-condition-references">
          {condition.references.map((ref) => (
            <ReferenceButton
              key={ref.ref}
              reference={ref}
              choose={data.chooseReference}
            />
          ))}
        </div>
      )}
      {(condition.parameters.length > 0 ||
        condition.facts.length > 0 ||
        condition.capability) && (
        <details
          className="aw-condition-parameters nodrag nopan"
          onClick={(event) => event.stopPropagation()}
        >
          <summary>查看参数</summary>
          {condition.capability && <p>业务能力：{condition.capability}</p>}
          <ul>
            {[...condition.parameters, ...condition.facts].map(
              (value, index) => (
                <li key={index}>{value}</li>
              ),
            )}
          </ul>
        </details>
      )}
      {condition.children.length > 0 && (
        <div
          className="aw-nested-conditions"
          aria-label={`${condition.name}括号内条件`}
        >
          {preparationChildren.length > 0 && (
            <section aria-label={`${condition.name}的准备步骤`}>
              <p className="aw-group-logic">仅提供本组输入，不参与组合</p>
              {preparationChildren.map((child) => (
                <ConditionRow
                  key={child.key}
                  condition={child}
                  data={data}
                  depth={depth + 1}
                />
              ))}
            </section>
          )}
          {predicateChildren.map((child) => (
            <ConditionRow
              key={child.key}
              condition={child}
              data={data}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
      {grouped && condition.children.length === 0 && (
        <p className="aw-unconfigured">括号组内没有条件</p>
      )}
      <Ports ownerRef={`condition:${condition.key}`} data={data} />
    </div>
  );
}

function WorkbenchNodeCard({ data, id }: NodeProps<WorkbenchNode>) {
  const { card, selected, choose, chooseReference } = data;
  const preparations = card.conditions.filter(
    (condition) => condition.role === "support",
  );
  const predicates = card.conditions.filter(
    (condition) => condition.role !== "support",
  );
  const updateInternals = useUpdateNodeInternals();
  useEffect(() => {
    updateInternals(id);
  }, [id, card, data.sources, data.targets, updateInternals]);
  const Icon =
    card.kind === "branch"
      ? ShareNetworkIcon
      : card.kind === "resource"
        ? MapPinIcon
        : card.kind === "pattern"
          ? StackIcon
          : card.kind === "final"
            ? InfinityIcon
            : BellIcon;
  const editLabel =
    card.kind === "media"
      ? "设置输入画面"
      : card.kind === "branch"
        ? `编辑分支：${card.name}`
        : card.kind === "pattern"
          ? `编辑编排组：${card.name}`
          : card.kind === "output"
            ? `编辑业务输出：${card.name}`
            : card.kind === "final"
              ? `编辑最终判定：${card.name}`
              : `定位场景资源：${card.name}`;
  const visibleFacts =
    card.kind === "media"
      ? card.facts
      : card.kind === "resource"
        ? card.facts.slice(1)
        : card.kind === "branch"
          ? card.facts.filter(
              (fact) =>
                !fact.startsWith("即时判断") && fact !== "仅当前画面有效",
            )
          : card.kind === "pattern"
            ? card.facts
            : [];
  const hiddenFacts = card.facts.filter((fact) => !visibleFacts.includes(fact));
  const conditionRefs = new Set<string>();
  const collectRefs = (conditions: WorkbenchCondition[]) =>
    conditions.forEach((condition) => {
      condition.references.forEach((ref) => conditionRefs.add(ref.ref));
      collectRefs(condition.children);
    });
  collectRefs(card.conditions);
  const branchRefs =
    card.kind === "branch"
      ? card.references.filter((ref) => !conditionRefs.has(ref.ref))
      : [];
  return (
    <article
      className={`aw-card aw-${card.kind}${selected === card.key || selected === card.id ? " aw-selected-card" : ""}`}
      style={
        {
          "--aw-tone":
            card.kind === "branch" || card.kind === "resource"
              ? tones[card.tone % tones.length]
              : "#4f46e5",
        } as CSSProperties
      }
      aria-label={`${{ media: "输入", branch: "分支", resource: "场景资源", pattern: "编排组", final: "最终判定", output: "业务输出" }[card.kind]}：${card.name}`}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <Handle
        id="sequence-in"
        type="target"
        position={Position.Left}
        isConnectable={false}
      />
      <header className="aw-card-heading">
        {card.kind === "media" ? (
          <ImageIcon size={31} aria-hidden="true" />
        ) : (
          <Icon
            size={31}
            aria-hidden="true"
            weight={card.kind === "output" ? "fill" : "regular"}
          />
        )}
        <button
          type="button"
          className="aw-heading-edit nodrag nopan"
          aria-label={editLabel}
          title={card.name}
          onClick={(event) => {
            event.stopPropagation();
            choose(card);
          }}
        >
          <strong>{card.name}</strong>
          <span>{card.subtitle}</span>
        </button>
        <button
          type="button"
          className="aw-edit-icon nodrag nopan"
          aria-label={`${editLabel}参数`}
          onClick={(event) => {
            event.stopPropagation();
            choose(card);
          }}
        >
          <PencilSimpleIcon size={19} />
        </button>
      </header>
      {data.remove && card.kind !== "media" && card.kind !== "resource" && (
        <button
          type="button"
          className="aw-delete-card nodrag nopan"
          disabled={!data.editable}
          aria-label={`删除${{ branch: "分支", pattern: "编排组", final: "最终判定", output: "业务输出" }[card.kind]}：${card.name}`}
          onClick={(event) => {
            event.stopPropagation();
            data.remove!({
              kind: card.kind as AuthoringRemovalTarget["kind"],
              key: card.key,
            });
          }}
        >
          <TrashIcon size={15} />
          删除
        </button>
      )}
      {card.kind === "branch" && preparations.length > 0 && (
        <section
          className="aw-preparation-members"
          aria-label={`${card.name}准备步骤`}
        >
          <p className="aw-group-logic">准备步骤（提供输入）</p>
          <div className="aw-condition-list">
            {preparations.map((condition) => (
              <ConditionRow
                key={condition.key}
                condition={condition}
                data={data}
              />
            ))}
          </div>
        </section>
      )}
      {card.kind === "branch" ? (
        <div
          className={`aw-branch-members${predicates.some((c) => c.children.length || c.operator !== "ATOM") ? " aw-with-groups" : ""}`}
          aria-label={`${card.name}参与判断的条件`}
        >
          <div className="aw-condition-list">
            {predicates.map((condition) => (
              <ConditionRow
                key={condition.key}
                condition={condition}
                data={data}
              />
            ))}
            {!predicates.length && (
              <p className="aw-unconfigured">
                {preparations.length
                  ? "尚无参与判断的条件，请明确选择判断步骤。"
                  : "此分支尚无条件，点击分支添加。"}
              </p>
            )}
          </div>
          {predicates.length > 0 && (
            <>
              <span className="aw-logic-bracket" aria-hidden="true" />
              <button
                type="button"
                className="aw-logic-badge nodrag nopan"
                aria-label={`编辑${card.name}逻辑组合`}
                onClick={(event) => {
                  event.stopPropagation();
                  choose(card);
                }}
              >
                <span>{card.logic}</span>
                <b>{card.operator}</b>
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          {card.logic && (
            <button
              type="button"
              className="aw-summary-logic nodrag nopan"
              onClick={(event) => {
                event.stopPropagation();
                choose(card);
              }}
            >
              {card.logic} <b>{card.operator}</b>
            </button>
          )}
          {!!card.references.length && (
            <ol
              className={`aw-member-list${card.operator === "sequence" ? " aw-sequence" : ""}`}
              aria-label={
                card.operator === "sequence"
                  ? `${card.name}发生顺序`
                  : `${card.name}实际来源`
              }
            >
              {card.references.map((ref, index) => (
                <li key={`${ref.ref}:${index}`}>
                  {card.operator === "sequence" && (
                    <span className="aw-step-number">{index + 1}</span>
                  )}
                  <ReferenceButton reference={ref} choose={chooseReference} />
                  {card.operator === "sequence" &&
                    index < card.references.length - 1 && (
                      <ArrowRightIcon
                        className="aw-step-arrow"
                        aria-label="然后"
                        size={17}
                      />
                    )}
                </li>
              ))}
            </ol>
          )}
          {card.kind === "pattern" && !card.references.length && (
            <p className="aw-unconfigured">尚未选择编排成员</p>
          )}
          {card.kind === "final" && !card.references.length && (
            <p className="aw-unconfigured">尚未选择判定来源</p>
          )}
        </>
      )}
      {!!visibleFacts.length && (
        <div className="aw-card-facts" title={visibleFacts.join("\n")}>
          {visibleFacts.map((fact, index) => (
            <span key={index}>{fact}</span>
          ))}
        </div>
      )}
      {!!branchRefs.length && (
        <div className="aw-branch-sources">
          {branchRefs.map((ref) => (
            <ReferenceButton
              key={ref.ref}
              reference={ref}
              choose={chooseReference}
            />
          ))}
        </div>
      )}
      {!!hiddenFacts.length && (
        <details
          className="aw-card-parameters nodrag nopan"
          onClick={(event) => event.stopPropagation()}
        >
          <summary>查看配置</summary>
          <ul>
            {hiddenFacts.map((fact, index) => (
              <li key={index}>{fact}</li>
            ))}
          </ul>
        </details>
      )}
      {card.kind === "branch" && data.addCondition && (
        <button
          type="button"
          className="aw-add-condition nodrag nopan"
          disabled={!data.editable}
          onClick={(event) => {
            event.stopPropagation();
            data.addCondition!(card.key);
          }}
        >
          <PlusIcon size={16} />
          添加条件或逻辑组
        </button>
      )}
      <Ports ownerRef={card.id} data={data} />
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
      <Handle
        id="sequence-out"
        type="source"
        position={Position.Right}
        isConnectable={false}
      />
    </article>
  );
}
export const workbenchNodeTypes = { workbench: WorkbenchNodeCard };

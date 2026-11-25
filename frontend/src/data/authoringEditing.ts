import {
  allAuthoringConditions,
  authoringDependents,
  authoringKey,
  type AuthoringCondition,
  type AuthoringDraft,
} from "./authoringApi";

export const newAuthoringCondition = (): AuthoringCondition => ({
  key: authoringKey("condition"),
  name: "待配置条件",
  operator: "ATOM",
  capability_id: "target.detect",
  parameters: { targets: [] },
  negated: false,
  children: [],
  required_count: null,
});
export function conditionLocation(
  doc: AuthoringDraft,
  key: string,
): { nodes: AuthoringCondition[]; index: number } | null {
  const find = (
    nodes: AuthoringCondition[],
  ): { nodes: AuthoringCondition[]; index: number } | null => {
    const index = nodes.findIndex((c) => c.key === key);
    if (index >= 0) return { nodes, index };
    for (const c of nodes) {
      const nested = find(c.children);
      if (nested) return nested;
    }
    return null;
  };
  for (const b of doc.branches) {
    const result = find(b.conditions);
    if (result) return result;
  }
  return null;
}
export function moveCondition(doc: AuthoringDraft, key: string, delta: number) {
  const at = conditionLocation(doc, key);
  if (!at) return;
  const next = at.index + delta;
  if (next >= 0 && next < at.nodes.length)
    [at.nodes[at.index], at.nodes[next]] = [at.nodes[next], at.nodes[at.index]];
}
export function wrapCondition(
  doc: AuthoringDraft,
  key: string,
  operator: "AND" | "OR" | "NOT",
) {
  const at = conditionLocation(doc, key);
  if (!at) return;
  const original = at.nodes[at.index];
  at.nodes[at.index] = {
    ...newAuthoringCondition(),
    name: operator === "NOT" ? "不满足此条件" : "括号条件组",
    operator,
    capability_id: null,
    parameters: {},
    children:
      operator === "NOT" ? [original] : [original, newAuthoringCondition()],
  };
}
export function removeCondition(doc: AuthoringDraft, key: string) {
  const at = conditionLocation(doc, key);
  if (!at) return;
  const node = at.nodes[at.index];
  const keys = [
    node,
    ...allAuthoringConditions([{ conditions: node.children } as never]),
  ].map((c) => c.key);
  const without=structuredClone(doc);const removed=conditionLocation(without,key)!;removed.nodes.splice(removed.index,1);
  if (keys.some((id) => authoringDependents(without, `condition:${id}`).length))
    throw Error("条件或子条件仍被引用，请先修改来源。");
  const parent = allAuthoringConditions(doc.branches).find(
    (c) => c.children === at.nodes,
  );
  const minimum = parent?.operator === "NOT" ? 1 : parent ? 2 : 1;
  if (at.nodes.length <= minimum)
    throw Error("删除后组内条件不足；请先解散括号组，或删除整个分支。");
  at.nodes.splice(at.index, 1);
}
export function dissolveCondition(doc: AuthoringDraft, key: string) {
  const at = conditionLocation(doc, key);
  if (!at) return;
  const c = at.nodes[at.index];
  if (authoringDependents(doc, `condition:${key}`).length)
    throw Error("此组仍被引用，不能解散。");
  if (c.operator === "ATOM") return;
  const parent =
    allAuthoringConditions(doc.branches).find((n) => n.children === at.nodes)
      ?.operator ?? doc.branches.find((b) => b.conditions === at.nodes)?.logic;
  if (
    c.negated ||
    c.time ||
    c.validity ||
    c.operator === "NOT" ||
    c.operator === "N_OF_M" ||
    parent !== c.operator
  )
    throw Error(
      "解散会改变逻辑或计时语义；仅同运算符、无独立计时的括号组可直接解散。",
    );
  at.nodes.splice(at.index, 1, ...c.children);
}
export function sourceChoices(doc: AuthoringDraft) {
  return [
    ...doc.branches.flatMap((b) => [
      { id: `branch:${b.key}`, name: b.name },
      ...allAuthoringConditions([b])
        .filter((c) => c.operator === "ATOM")
        .map((c) => ({
          id: `condition:${c.key}`,
          name: `${b.name} / ${c.name}`,
        })),
    ]),
    ...doc.patterns.map((p) => ({
      id: `pattern:${p.key}`,
      name: `编排组 / ${p.name}`,
    })),
    ...(doc.final_decision
      ? [{ id: "final:primary", name: doc.final_decision.name }]
      : []),
  ];
}

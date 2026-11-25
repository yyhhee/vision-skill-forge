import {
  allAuthoringConditions,
  type AuthoringCondition,
  type AuthoringDraft,
} from "./authoringApi";
import { conditionLocation } from "./authoringEditing";

export type AuthoringRemovalTarget = {
  kind: "branch" | "condition" | "pattern" | "final" | "output";
  key: string;
};
export type AuthoringRemovalPreview = {
  title: string;
  details: string[];
  blockers: string[];
};

const descendants = (node: AuthoringCondition): AuthoringCondition[] => [
  node,
  ...node.children.flatMap(descendants),
];
const contains = (value: unknown, refs: ReadonlySet<string>): boolean =>
  typeof value === "string"
    ? refs.has(value)
    : Array.isArray(value)
      ? value.some((item) => contains(item, refs))
      : value !== null && typeof value === "object"
        ? Object.values(value).some((item) => contains(item, refs))
        : false;

function remainingDependents(
  doc: AuthoringDraft,
  refs: ReadonlySet<string>,
  target: AuthoringRemovalTarget,
): string[] {
  const blocked: string[] = [];
  for (const branch of doc.branches) {
    if (contains(branch.time, refs) || contains(branch.validity, refs))
      blocked.push(`分支「${branch.name}」的时间设置仍在使用它。`);
    for (const condition of allAuthoringConditions([branch]))
      if (
        contains(condition.parameters, refs) ||
        contains(condition.time, refs) ||
        contains(condition.validity, refs)
      )
        blocked.push(`条件「${condition.name}」仍在使用它。`);
  }
  for (const pattern of doc.patterns) {
    const isMember =
      (target.kind === "branch" || target.kind === "pattern") &&
      pattern.branch_keys.includes(target.key);
    if (isMember || contains(pattern, refs))
      blocked.push(`编排组「${pattern.name}」仍在使用它。`);
  }
  if (contains(doc.final_decision, refs))
    blocked.push(`最终判定「${doc.final_decision!.name}」仍在使用它。`);
  for (const output of doc.results)
    if (contains(output, refs))
      blocked.push(`业务输出「${output.name}」仍在使用它。`);
  for (const resource of doc.resources)
    if (contains(resource, refs))
      blocked.push(`场景资源「${resource.name}」仍在使用它。`);
  for (const scene of doc.scene_profiles)
    if (contains(scene, refs))
      blocked.push(`标注场景「${scene.display_name}」仍在使用它。`);
  if (contains(doc.trigger_policy, refs)) blocked.push("触发策略仍在使用它。");
  return [...new Set(blocked)];
}

/** Work on a clone so previews and rejected operations cannot change the draft. */
function prepareRemoval(doc: AuthoringDraft, target: AuthoringRemovalTarget) {
  const next = structuredClone(doc);
  const preview: AuthoringRemovalPreview = {
    title: "无法删除此项目",
    details: [],
    blockers: [],
  };
  const refs = new Set<string>();
  const unavailable = () => {
    preview.blockers.push("该项目已不存在，请重新选择。");
    return { next, preview };
  };
  if (target.kind === "branch") {
    const branch = next.branches.find((item) => item.key === target.key);
    if (!branch) return unavailable();
    const nodes = allAuthoringConditions([branch]);
    preview.title = `删除分支「${branch.name}」`;
    preview.details = [
      `将删除此分支及其中的 ${nodes.length} 个条件。`,
      "其它分支、输出和场景配置会保留。",
    ];
    refs.add(`branch:${target.key}`);
    nodes.forEach((node) => refs.add(`condition:${node.key}`));
    next.branches = next.branches.filter((item) => item.key !== target.key);
  } else if (target.kind === "condition") {
    const location = conditionLocation(next, target.key);
    if (!location) return unavailable();
    const node = location.nodes[location.index];
    const nodes = descendants(node);
    preview.title = `删除条件「${node.name}」`;
    preview.details = [
      node.operator === "ATOM"
        ? "将删除此条件。"
        : `将删除此括号组及其中的 ${nodes.length - 1} 个子条件。`,
      "其它条件及其配置会保留。",
    ];
    nodes.forEach((item) => refs.add(`condition:${item.key}`));
    const parent = allAuthoringConditions(next.branches).find(
      (item) => item.children === location.nodes,
    );
    const branch = next.branches.find(
      (item) => item.conditions === location.nodes,
    );
    const minimum = parent?.operator === "NOT" ? 1 : parent ? 2 : 1;
    const remainingCount = location.nodes.length - 1;
    if (remainingCount < minimum)
      preview.blockers.push(
        parent
          ? "删除后组内条件不足；请先解散括号组，或删除整个括号组。"
          : "分支至少需要一个条件；如不需要此分支，请删除整个分支。",
      );
    const required =
      parent?.operator === "N_OF_M"
        ? parent.required_count
        : branch?.logic === "N_OF_M"
          ? branch.required_count
          : null;
    if (required != null && required > remainingCount)
      preview.blockers.push(
        "删除后的条件数少于“至少满足项数”，请先修改组合规则。",
      );
    location.nodes.splice(location.index, 1);
  } else if (target.kind === "pattern") {
    const pattern = next.patterns.find((item) => item.key === target.key);
    if (!pattern) return unavailable();
    preview.title = `删除编排组「${pattern.name}」`;
    preview.details = ["只删除此编排组，成员分支和其它编排组会保留。"];
    refs.add(`pattern:${target.key}`);
    next.patterns = next.patterns.filter((item) => item.key !== target.key);
  } else if (target.kind === "final") {
    if (!next.final_decision) return unavailable();
    preview.title = `删除最终判定「${next.final_decision.name}」`;
    preview.details = ["只删除最终判定，分支和业务输出会保留。"];
    refs.add("final:primary");
    next.final_decision = null;
  } else {
    const output = next.results.find((item) => item.key === target.key);
    if (!output) return unavailable();
    preview.title = `删除业务输出「${output.name}」`;
    preview.details = [
      "只删除这项业务输出，同一来源的其它输出和已有运行记录会保留。",
    ];
    refs.add(`output:${target.key}`);
    next.results = next.results.filter((item) => item.key !== target.key);
  }
  preview.blockers.push(...remainingDependents(next, refs, target));
  return { next, preview };
}

export function previewAuthoringRemoval(
  doc: AuthoringDraft,
  target: AuthoringRemovalTarget,
): AuthoringRemovalPreview {
  return prepareRemoval(doc, target).preview;
}

export function removeAuthoringNode(
  doc: AuthoringDraft,
  target: AuthoringRemovalTarget,
): AuthoringDraft {
  const { next, preview } = prepareRemoval(doc, target);
  if (preview.blockers.length) throw Error(preview.blockers.join("\n"));
  return next;
}

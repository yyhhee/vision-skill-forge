import {
  allAuthoringConditions,
  authoringResultKinds,
  type AuthoringCapability,
  type AuthoringCondition,
  type AuthoringDraft,
} from "./authoringApi";

/** Canonical business references, not React Flow node ids or execution atoms. */
export type ConnectionSource = {
  ref: string;
  name: string;
  valueType: string;
  mediaType: "image" | "video" | null;
  resultKinds: string[];
};
export type ConnectionTarget = {
  id: string;
  ownerRef: string;
  parameterId: string;
  name: string;
  multiple: boolean;
  currentSources: string[];
  required: boolean;
  acceptedValueTypes: string[];
};

const refs = (value: unknown): string[] =>
  typeof value === "string"
    ? value ? [value] : []
    : Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && !!v) : [];

export function connectionSources(document: AuthoringDraft, catalog: AuthoringCapability[]): ConnectionSource[] {
  const sources: ConnectionSource[] = [];
  for (const branch of document.branches) {
    const predicates = branch.conditions.filter((node) => node.role !== "support");
    const nodeType = (node: AuthoringCondition) =>
      node.time?.mode && node.time.mode !== "immediate" ? "event_set" :
      node.operator !== "ATOM" || node.negated ? "condition_set" :
        catalog.find((capability) => capability.capability_id === node.capability_id)?.output_value_type ?? "unknown";
    sources.push({
      ref: `branch:${branch.key}`, name: `分支 / ${branch.name}`,
      valueType: branch.time?.mode && branch.time.mode !== "immediate" ? "event_set" : predicates.length === 1 && branch.logic !== "N_OF_M" ? nodeType(predicates[0]) : "condition_set",
      mediaType: branch.media_type,
      resultKinds: authoringResultKinds(document, `branch:${branch.key}`, catalog),
    });
    for (const node of allAuthoringConditions([branch])) sources.push({
      ref: `condition:${node.key}`, name: `${branch.name} / ${node.name}`, valueType: nodeType(node),
      mediaType: branch.media_type,
      resultKinds: authoringResultKinds(document, `condition:${node.key}`, catalog),
    });
  }
  for (const pattern of document.patterns) sources.push({
    ref: `pattern:${pattern.key}`, name: `编排组 / ${pattern.name}`, valueType: "event_set", mediaType: "video", resultKinds: ["events", "boolean", "decision"],
  });
  if (document.final_decision) sources.push({
    ref: "final:primary", name: `最终判定 / ${document.final_decision.name}`, valueType: document.final_decision.decision_type === "event_decision" ? "event_set" : "condition_set", mediaType: null, resultKinds: authoringResultKinds(document, "final:primary", catalog),
  });
  return sources;
}

/** Only declared source_select parameters are wireable; scene resources and media remain explicit separate concepts. */
export function connectionTargets(document: AuthoringDraft, catalog: AuthoringCapability[]): ConnectionTarget[] {
  const targets: ConnectionTarget[] = [];
  for (const node of allAuthoringConditions(document.branches)) {
    if (node.operator !== "ATOM") continue;
    const capability = catalog.find((entry) => entry.capability_id === node.capability_id);
    for (const parameter of capability?.parameters ?? []) {
      if (parameter.editor !== "source_select") continue;
      const value = node.parameters[parameter.parameter_id] ?? parameter.default;
      targets.push({
        id: `condition:${node.key}:${parameter.parameter_id}`, ownerRef: `condition:${node.key}`,
        parameterId: parameter.parameter_id, name: `${node.name} / ${parameter.label}`,
        multiple: Array.isArray(value), currentSources: refs(value), required: parameter.required,
        acceptedValueTypes: capability?.accepted_source_types ?? [],
      });
    }
  }
  if (document.final_decision) targets.push({
    id: "final:primary:source_refs", ownerRef: "final:primary", parameterId: "source_refs",
    name: `${document.final_decision.name} / 判断来源`, multiple: true,
    currentSources: [...document.final_decision.source_refs], required: true, acceptedValueTypes: [],
  });
  for (const output of document.results) targets.push({
    id: `output:${output.key}:source_ref`, ownerRef: `output:${output.key}`, parameterId: "source_ref",
    name: `${output.name} / 输出来源`, multiple: false, currentSources: refs(output.source_ref), required: true, acceptedValueTypes: [],
  });
  return targets;
}

function dependencyGraph(document: AuthoringDraft, catalog: AuthoringCapability[]): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  const add = (owner: string, dependencies: string[]) => {
    const values = edges.get(owner) ?? new Set<string>();
    dependencies.forEach((value) => values.add(value));
    edges.set(owner, values);
  };
  for (const target of connectionTargets(document, catalog)) add(target.ownerRef, target.currentSources);
  for (const branch of document.branches) {
    add(`branch:${branch.key}`, allAuthoringConditions([branch]).map((node) => `condition:${node.key}`));
    add(`branch:${branch.key}`, refs(branch.time.identity_source_ref));
    for (const node of allAuthoringConditions([branch])) {
      add(`condition:${node.key}`, node.children.map((child) => `condition:${child.key}`));
      add(`condition:${node.key}`, refs(node.time?.identity_source_ref));
    }
  }
  const patternKeys = new Set(document.patterns.map((pattern) => pattern.key));
  for (const pattern of document.patterns) add(`pattern:${pattern.key}`, [
    ...pattern.branch_keys.map((key) => `${patternKeys.has(key) ? "pattern" : "branch"}:${key}`),
    ...refs(pattern.correlation_source_ref),
  ]);
  return edges;
}

function reaches(edges: Map<string, Set<string>>, start: string, end: string, seen = new Set<string>()): boolean {
  if (start === end) return true;
  if (seen.has(start)) return false;
  seen.add(start);
  return [...(edges.get(start) ?? [])].some((dependency) => reaches(edges, dependency, end, seen));
}

export function validateConnection(document: AuthoringDraft, catalog: AuthoringCapability[], targetId: string, sourceRef: string): string | null {
  const target = connectionTargets(document, catalog).find((entry) => entry.id === targetId);
  if (!target) return "这个输入端口不存在或不可连接，请重新选择节点。";
  const source = connectionSources(document, catalog).find((entry) => entry.ref === sourceRef);
  if (!source || source.valueType === "unknown") return "来源不存在或能力尚未注册，请选择已有的有效结果。";
  if (target.ownerRef === sourceRef) return "节点不能引用自己的结果。";
  if (target.ownerRef.startsWith("condition:")) {
    // Backend condition source contracts expose conditions/branches, not final/pattern aliases.
    if (!sourceRef.startsWith("condition:") && !sourceRef.startsWith("branch:")) return "条件只能连接检测条件或分支的结果，不能连接最终判定或视频编排组。";
    const owner = document.branches.find((branch) => allAuthoringConditions([branch]).some((node) => `condition:${node.key}` === target.ownerRef));
    if (!owner || source.mediaType !== owner.media_type) return "来源与条件的媒体不一致，图片和视频不能互相连接。";
    if (!target.acceptedValueTypes.includes("any") && !target.acceptedValueTypes.includes(source.valueType)) return "来源的结果类型与此输入不兼容，请选择类型匹配的来源。";
  } else if (target.ownerRef === "final:primary") {
    if (!sourceRef.startsWith("branch:") && !sourceRef.startsWith("pattern:")) return "最终判定需要分支或编排组结果，请先将条件放入分支。";
  } else if (target.ownerRef.startsWith("output:")) {
    const output = document.results.find((entry) => `output:${entry.key}` === target.ownerRef)!;
    if (!source.resultKinds.includes(output.result_kind)) return "来源与当前业务输出类型不兼容；请先明确修改输出类型，再选择来源。";
  }
  if (reaches(dependencyGraph(document, catalog), sourceRef, target.ownerRef)) return "这条连接会形成循环依赖，请连接上游结果。";
  return null;
}

export function connectionCandidates(document: AuthoringDraft, catalog: AuthoringCapability[], targetId: string): ConnectionSource[] {
  return connectionSources(document, catalog).filter((source) => !validateConnection(document, catalog, targetId, source.ref));
}

function writeTarget(document: AuthoringDraft, target: ConnectionTarget, sources: string[]) {
  if (target.ownerRef.startsWith("condition:")) {
    const node = allAuthoringConditions(document.branches).find((entry) => `condition:${entry.key}` === target.ownerRef)!;
    node.parameters[target.parameterId] = target.multiple ? sources : sources[0] ?? "";
  } else if (target.ownerRef === "final:primary") document.final_decision!.source_refs = sources;
  else document.results.find((output) => `output:${output.key}` === target.ownerRef)!.source_ref = sources[0] ?? "";
}

/** Atomic edit: throws before touching caller state; no result kinds, thresholds or policies are repaired. */
export function connectAuthoring(document: AuthoringDraft, catalog: AuthoringCapability[], targetId: string, sourceRef: string, options: { replaceSource?: string } = {}): AuthoringDraft {
  const error = validateConnection(document, catalog, targetId, sourceRef);
  if (error) throw new Error(error);
  const target = connectionTargets(document, catalog).find((entry) => entry.id === targetId)!;
  let sources = [sourceRef];
  if (target.multiple) {
    sources = [...target.currentSources];
    if (options.replaceSource !== undefined) {
      const index = sources.indexOf(options.replaceSource);
      if (index < 0) throw new Error("原连接已不存在，请重新选择连接。");
      if (sourceRef !== options.replaceSource && sources.includes(sourceRef)) throw new Error("该来源已经连接，不能重复添加。");
      sources[index] = sourceRef;
    } else if (!sources.includes(sourceRef)) sources.push(sourceRef);
  } else if (options.replaceSource !== undefined && target.currentSources[0] !== options.replaceSource) throw new Error("原连接已不存在，请重新选择连接。");
  const next = structuredClone(document);
  writeTarget(next, target, sources);
  return next;
}

/** Required inputs may be disconnected while editing; the normal validator blocks execution until reconnected. */
export function disconnectAuthoring(document: AuthoringDraft, catalog: AuthoringCapability[], targetId: string, sourceRef: string): AuthoringDraft {
  const target = connectionTargets(document, catalog).find((entry) => entry.id === targetId);
  if (!target) throw new Error("这个输入端口不存在或不可编辑。");
  if (!target.currentSources.includes(sourceRef)) throw new Error("原连接已不存在，请重新选择连接。");
  const next = structuredClone(document);
  writeTarget(next, target, target.currentSources.filter((ref) => ref !== sourceRef));
  return next;
}

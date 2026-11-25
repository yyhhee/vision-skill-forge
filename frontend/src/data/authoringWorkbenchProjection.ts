import {
  authoringDependents,
  type AuthoringCondition,
  type AuthoringDraft,
  type AuthoringTime,
  type AuthoringValidity,
} from "./authoringApi";

export type WorkbenchScope = "patterns" | "outputs" | "final" | "scene";
export type WorkbenchReference = {
  ref: string;
  label: string;
  missing: boolean;
  cardId?: string;
  key?: string;
  kind?: "branch" | "condition" | "resource" | "pattern" | "final";
};
export type WorkbenchCondition = {
  role: "predicate" | "support";
  key: string;
  name: string;
  operator: AuthoringCondition["operator"];
  logic: string;
  negated: boolean;
  capability: string | null;
  parameters: string[];
  references: WorkbenchReference[];
  facts: string[];
  children: WorkbenchCondition[];
};
export type WorkbenchCard = {
  id: string;
  key: string;
  kind: "media" | "branch" | "resource" | "pattern" | "final" | "output";
  name: string;
  subtitle: string;
  logic?: string;
  operator?: string;
  conditions: WorkbenchCondition[];
  references: WorkbenchReference[];
  facts: string[];
  tone: number;
  position: { x: number; y: number };
  width: number;
  estimatedHeight: number;
};
export type WorkbenchLink = {
  id: string;
  source: string;
  target: string;
  label: string;
  kind: "source" | "membership" | "sequence" | "decision" | "output";
};
export type WorkbenchProjection = {
  cards: WorkbenchCard[];
  links: WorkbenchLink[];
  sources: WorkbenchReference[];
  issues: { owner: string; reference: string; message: string }[];
  unusedEmptyResourceCount: number;
};

/** Reflow native-size rows after the browser measures long cards, without editing the AST. */
export function layoutWorkbenchRows(
  cards: WorkbenchCard[],
  measuredHeights: Record<string, number> = {},
): Record<string, { x: number; y: number }> {
  const rows = new Map<number, WorkbenchCard[]>();
  cards.forEach((card) => {
    const row = rows.get(card.position.y) ?? [];
    row.push(card);
    rows.set(card.position.y, row);
  });
  const positions: Record<string, { x: number; y: number }> = {};
  let y = 0;
  [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .forEach(([, row]) => {
      row.forEach((card) => {
        positions[card.id] = { x: card.position.x, y };
      });
      y +=
        Math.max(
          ...row.map(
            (card) => measuredHeights[card.id] || card.estimatedHeight,
          ),
        ) + 68;
    });
  return positions;
}

export function workbenchLogic(
  operator: string,
  required: number | null | undefined,
  count: number,
) {
  if (operator === "AND") return "全部满足";
  if (operator === "OR") return "任一满足";
  if (operator === "NOT") return "不满足括号内条件";
  if (operator === "N_OF_M")
    return `${count}项中至少${required ?? "未设置"}项满足`;
  return operator;
}

const parameterLabels: Record<string, string> = {
  targets: "目标",
  phrases: "模型短语",
  business_label: "结果标签",
  color: "颜色",
  part: "判断部位",
  min_fraction: "最小占比",
  threshold: "阈值",
  comparison: "比较方式",
  operator: "比较方式",
  value: "数值",
  source_ref: "来源",
  source: "输入来源",
  scope: "作用区域",
  group_by: "统计方式",
  membership: "区域关系",
  inside: "区域内判定",
  region_ref: "区域",
  region_source_ref: "区域来源",
  evidence_source_ref: "证据来源",
  subject_source_ref: "主体来源",
  evidence_mode: "证据组合",
};
const patternNames: Record<string, string> = {
  all_active: "并行 · 所有成员当前成立",
  all_completed: "所有成员均完成",
  all_completed_within_window: "窗口内所有成员完成",
  any: "任一成员成立",
  n_of_m: "至少指定成员成立",
  exclusive: "仅一个成员成立",
  sequence: "按顺序发生",
  absence: "锚点后未发生",
  repeat: "窗口内重复发生",
};
const resultNames: Record<string, string> = {
  entities: "目标列表",
  count: "数量",
  value: "数值",
  boolean: "是否满足",
  decision: "判断结果",
  tracks: "轨迹列表",
  events: "事件列表",
};
const readable = (value: unknown): string => {
  if (value === null) return "未设置";
  if (typeof value === "string") return value || "未填写";
  if (Array.isArray(value))
    return value.length ? value.map(readable).join("、") : "空列表";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

/** A view of the saved business AST only. No compilation, defaults or semantic repair. */
export function projectAuthoringWorkbench(
  document: AuthoringDraft,
  options: {
    includeMediaInput?: boolean;
    includeUnusedEmptyResources?: boolean;
  } = {},
): WorkbenchProjection {
  const cards: WorkbenchCard[] = [];
  const links: WorkbenchLink[] = [];
  const issues: WorkbenchProjection["issues"] = [];
  const registry = new Map<string, WorkbenchReference>();
  const register = (
    kind: NonNullable<WorkbenchReference["kind"]>,
    key: string,
    label: string,
    cardId: string,
  ) => {
    const ref = `${kind}:${key}`;
    if (registry.has(ref)) {
      issues.push({
        owner: cardId,
        reference: ref,
        message: `重复标识：${ref}`,
      });
      return;
    }
    registry.set(ref, { ref, label, key, kind, cardId, missing: false });
  };
  document.resources.forEach((r) =>
    register("resource", r.key, r.name, `resource:${r.key}`),
  );
  document.branches.forEach((b) => {
    register("branch", b.key, b.name, `branch:${b.key}`);
    const visit = (items: AuthoringCondition[]) =>
      items.forEach((c) => {
        register(
          "condition",
          c.key,
          `${b.name} / ${c.name}`,
          `branch:${b.key}`,
        );
        visit(c.children);
      });
    visit(b.conditions);
  });
  document.patterns.forEach((p) =>
    register("pattern", p.key, p.name, `pattern:${p.key}`),
  );
  if (document.final_decision)
    register("final", "primary", document.final_decision.name, "final:primary");
  const resolve = (ref: string, owner: string): WorkbenchReference => {
    const found = registry.get(ref);
    if (found) return { ...found };
    const message = `缺失来源：${ref || "未选择来源"}`;
    if (!issues.some((i) => i.owner === owner && i.reference === ref))
      issues.push({ owner, reference: ref, message });
    return { ref, label: message, missing: true };
  };
  const references = (value: unknown, owner: string): WorkbenchReference[] => {
    const found = new Set<string>();
    const walk = (v: unknown, field = "") => {
      if (
        typeof v === "string" &&
        (/^(condition|branch|pattern|resource|final):/.test(v) ||
          (/_refs?$/.test(field) && v !== "full_frame"))
      ) {
        if (v) found.add(v);
      } else if (Array.isArray(v)) v.forEach((item) => walk(item, field));
      else if (v && typeof v === "object")
        Object.entries(v).forEach(([key, item]) => walk(item, key));
    };
    walk(value);
    return [...found].map((ref) => resolve(ref, owner));
  };
  const formatValue = (value: unknown): string => {
    if (typeof value === "string" && registry.has(value))
      return registry.get(value)!.label;
    if (value === "full_frame") return "全画面";
    if (Array.isArray(value))
      return value.map(formatValue).join("、") || "空列表";
    return readable(value);
  };
  const temporalFacts = (
    time?: AuthoringTime | null,
    validity?: AuthoringValidity | null,
  ) => {
    const facts: string[] = [];
    if (time) {
      const modes: Record<string, string> = {
        immediate: "即时判断",
        continuous: "连续满足",
        cumulative: "累计满足",
        ratio: "窗口满足比例",
      };
      let text = modes[time.mode] ?? `时间方式：${time.mode}`;
      if (time.duration_seconds != null) text += ` ${time.duration_seconds}秒`;
      if (time.observation_window_seconds != null)
        text += ` · 窗口${time.observation_window_seconds}秒`;
      if (time.mode === "ratio" && time.required_ratio != null)
        text += ` · ${time.required_ratio * 100}%`;
      if (time.allowed_gap_seconds)
        text += ` · 允许中断${time.allowed_gap_seconds}秒`;
      if (time.identity_scope) {
        const scopes: Record<string, string> = {
          global: "当前媒体整体",
          object: "同一目标",
          track: "同一轨迹",
          region: "同一区域",
          pair: "同一目标对",
        };
        text += ` · ${scopes[time.identity_scope] ?? time.identity_scope}`;
      }
      facts.push(text);
    }
    if (validity)
      facts.push(
        validity.mode === "hold"
          ? `成立后保持${validity.seconds ?? "未设置"}秒`
          : validity.mode === "until_end"
            ? "成立后有效至媒体结束"
            : "仅当前画面有效",
      );
    return facts;
  };
  const condition = (
    c: AuthoringCondition,
    owner: string,
  ): WorkbenchCondition => ({
    role: c.role ?? "predicate",
    key: c.key,
    name: c.name,
    operator: c.operator,
    logic:
      c.operator !== "ATOM" &&
      !c.children.some((child) => child.role !== "support")
        ? "尚无参与判断的条件"
        : workbenchLogic(
            c.operator,
            c.required_count,
            c.children.filter((child) => child.role !== "support").length,
          ),
    negated: c.negated,
    capability: c.capability_id,
    parameters: Object.entries(c.parameters).map(
      ([key, value]) => `${parameterLabels[key] ?? key}：${formatValue(value)}`,
    ),
    references: references({ parameters: c.parameters, time: c.time }, owner),
    facts: temporalFacts(c.time, c.validity),
    children: c.children.map((child) => condition(child, owner)),
  });
  const card = (
    value: Omit<
      WorkbenchCard,
      | "position"
      | "width"
      | "estimatedHeight"
      | "conditions"
      | "references"
      | "facts"
      | "tone"
    > &
      Partial<
        Pick<WorkbenchCard, "conditions" | "references" | "facts" | "tone">
      >,
  ) => {
    const next: WorkbenchCard = {
      conditions: [],
      references: [],
      facts: [],
      tone: 0,
      position: { x: 0, y: 0 },
      width: 292,
      estimatedHeight: 120,
      ...value,
    };
    cards.push(next);
    return next;
  };
  const addLink = (
    source: string,
    target: string,
    label: string,
    kind: WorkbenchLink["kind"],
  ) => {
    if (source === target) return;
    const id = JSON.stringify([source, target, label, kind]);
    if (!links.some((l) => l.id === id))
      links.push({ id, source, target, label, kind });
  };
  const linkRefs = (
    refs: WorkbenchReference[],
    target: string,
    kind: WorkbenchLink["kind"],
    label: string,
  ) =>
    refs.forEach((r) => {
      if (!r.cardId) return;
      const resource = document.resources.find(
        (entry) => `resource:${entry.key}` === r.ref,
      );
      const items = activeScene?.collections.find(
        (entry) => entry.requirement_id === resource?.key,
      )?.items.length;
      const resourceLabel =
        resource?.resource_type === "region"
          ? `区域输入（${items ? `${items}块` : "待标注"}）`
          : `参考方向（${items ? `${items}条` : "待标注"}）`;
      addLink(
        r.cardId,
        target,
        label === "来源依赖" && resource ? resourceLabel : label,
        kind,
      );
    });

  const activeScene = document.active_scene_profile_id
    ? document.scene_profiles.find(
        (s) => s.scene_profile_id === document.active_scene_profile_id,
      )
    : document.scene_profiles.length === 1
      ? document.scene_profiles[0]
      : undefined;
  // Only business uses imply execution. Pairing alone keeps a resource visible,
  // but an unused direction must not appear to participate in a judgment.
  const usage = new Map(
    document.resources.map((resource) => [
      resource.key,
      authoringDependents(
        { ...document, resources: [], scene_profiles: [] },
        `resource:${resource.key}`,
      ),
    ]),
  );
  for (let pass = 0; pass < document.resources.length; pass++) {
    let changed = false;
    for (const resource of document.resources) {
      if (!resource.paired_region_key) continue;
      const names = usage.get(resource.key) ?? [];
      const current = usage.get(resource.paired_region_key) ?? [];
      const merged = [...new Set([...current, ...names])];
      if (merged.length !== current.length) {
        usage.set(resource.paired_region_key, merged);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const unusedEmptyKeys = new Set(
    document.resources
      .filter(
        (resource) =>
          !authoringDependents(document, `resource:${resource.key}`).length &&
          !document.resources.some(
            (entry) => entry.paired_region_key === resource.key,
          ) &&
          !document.scene_profiles.some((scene) =>
            scene.collections.some(
              (collection) =>
                collection.requirement_id === resource.key &&
                collection.items.length > 0,
            ),
          ),
      )
      .map((resource) => resource.key),
  );
  if (options.includeMediaInput) {
    const mediaName =
      document.media_requirement === "image"
        ? "图片"
        : document.media_requirement === "video"
          ? "视频"
          : "图片或视频";
    const video = activeScene?.source_video;
    const image = activeScene?.source_image;
    const concise = (value: number) => Number(value.toFixed(2));
    card({
      id: "media:input",
      key: "media:input",
      kind: "media",
      name: "输入画面",
      subtitle: `${mediaName} · ${video ? "已关联场景视频" : image ? "已关联场景图片" : "运行时选择"}`,
      facts: video
        ? [
            `已关联视频场景：${activeScene!.display_name}`,
            `${video.width} × ${video.height} · ${concise(video.duration)}秒 · ${concise(video.fps)}帧/秒`,
            ...(image ? [`标注首帧：${image.name}`] : []),
            "可在视频验证中选用此视频",
          ]
        : image
          ? [`已关联图片：${image.name}`, `${image.width} × ${image.height}`]
          : [`运行时在${mediaName}验证中选择文件`],
    });
  }
  document.resources.forEach((r, i) => {
    if (unusedEmptyKeys.has(r.key) && !options.includeUnusedEmptyResources)
      return;
    const collection = activeScene?.collections.find(
      (c) => c.requirement_id === r.key,
    );
    const items = collection?.items ?? [];
    const names = items.slice(0, 3).map((item) => item.display_name);
    const members = names.length
      ? `包含${r.resource_type === "region" ? "区域" : "方向"}：${names.join("、")}${items.length > 3 ? `，等${items.length}项` : ""}`
      : "";
    const users = usage.get(r.key) ?? [];
    const facts = [
      r.semantic_role || "场景标注",
      collection
        ? `${collection.completed ? "标注已保存" : "标注未完成"} · ${items.length}项`
        : "当前运行场景未提供标注",
      members,
      users.length ? `用于判断：${users.join("、")}` : "未用于判断",
    ].filter(Boolean);
    const next = card({
      id: `resource:${r.key}`,
      key: r.key,
      kind: "resource",
      name: r.name,
      subtitle: `${r.resource_type === "region" ? "区域" : "方向"} · 至少${r.minimum_items}项`,
      tone: i,
      facts,
      references: r.paired_region_key
        ? [resolve(`resource:${r.paired_region_key}`, `resource:${r.key}`)]
        : [],
    });
    next.estimatedHeight =
      100 +
      facts
        .slice(1)
        .reduce(
          (height, fact) =>
            height + 24 * Math.max(1, Math.ceil(fact.length / 20)),
          0,
        );
  });
  const estimateCondition = (c: WorkbenchCondition): number =>
    (c.operator === "ATOM"
      ? 62 + (c.parameters.length ? 38 : 0) + (c.references.length ? 28 : 0)
      : 55) +
    (c.facts.length ? 30 : 0) +
    c.children.reduce((n, child) => n + estimateCondition(child) + 8, 0) +
    (c.role === "support" ? 24 : 0) +
    (c.children.some((child) => child.role === "support") ? 24 : 0);
  document.branches.forEach((b, i) => {
    const id = `branch:${b.key}`;
    const conditions = b.conditions.map((c) => condition(c, id));
    const predicates = b.conditions.filter((c) => c.role !== "support");
    const preparations = b.conditions.filter((c) => c.role === "support");
    const refs = references({ conditions: b.conditions, time: b.time }, id);
    const next = card({
      id,
      key: b.key,
      kind: "branch",
      name: b.name,
      subtitle: `${b.media_type === "image" ? "图片" : "视频"} · ${predicates.length}个判断条件${preparations.length ? ` · ${preparations.length}个准备步骤` : ""}`,
      logic: predicates.length
        ? workbenchLogic(b.logic, b.required_count, predicates.length)
        : "尚无参与判断的条件",
      operator: b.logic,
      conditions,
      references: refs,
      facts: temporalFacts(b.time, b.validity),
      tone: i,
    });
    next.estimatedHeight =
      102 +
      Math.max(
        62,
        conditions.reduce((n, c) => n + estimateCondition(c) + 8, 0),
      ) +
      (next.facts.length ? 45 : 0) +
      (preparations.length ? 30 : 0);
    linkRefs(refs, id, "source", "来源依赖");
    const usesMedia = (items: AuthoringCondition[]): boolean =>
      items.some(
        (c) => c.capability_id === "target.detect" || usesMedia(c.children),
      );
    if (options.includeMediaInput && usesMedia(b.conditions))
      addLink("media:input", id, "画面输入", "source");
  });
  document.patterns.forEach((p, i) => {
    const id = `pattern:${p.key}`;
    const members = p.branch_keys.map((key) => {
      const ref = registry.has(`branch:${key}`)
        ? `branch:${key}`
        : registry.has(`pattern:${key}`)
          ? `pattern:${key}`
          : key;
      return resolve(ref, id);
    });
    const identity = p.correlation_source_ref
      ? [resolve(p.correlation_source_ref, id)]
      : [];
    const facts: string[] = [];
    if (p.required_count != null) facts.push(`至少${p.required_count}项成立`);
    if (p.window_seconds != null) facts.push(`观察窗口${p.window_seconds}秒`);
    if (p.correlation_scope)
      facts.push(
        `成员关联：${({ global: "当前媒体整体", object: "同一目标", track: "同一轨迹", region: "同一区域", pair: "同一目标对" } as Record<string, string>)[p.correlation_scope] ?? p.correlation_scope}`,
      );
    if (p.transition)
      facts.push(
        `间隔锚点：${p.transition.from_anchor} → ${p.transition.to_anchor ?? "未设置"}；${p.transition.minimum_seconds}秒～${p.transition.maximum_seconds ?? "不限"}秒`,
      );
    facts.push(...temporalFacts(null, p.validity));
    const next = card({
      id,
      key: p.key,
      kind: "pattern",
      name: p.name,
      subtitle: patternNames[p.mode] ?? `编排方式：${p.mode}`,
      operator: p.mode,
      references: members,
      facts: [...facts, ...identity.map((r) => `关联来源：${r.label}`)],
      tone: i,
    });
    next.estimatedHeight = 118 + members.length * 42 + facts.length * 28;
    members.forEach((r, index) => {
      if (r.cardId)
        addLink(
          r.cardId,
          id,
          p.mode === "sequence" ? `顺序成员${index + 1}` : "编排成员",
          "membership",
        );
    });
    linkRefs(identity, id, "source", "关联来源");
    if (p.mode === "sequence")
      members.slice(1).forEach((to, index) => {
        const from = members[index];
        if (from.cardId && to.cardId)
          addLink(
            from.cardId,
            to.cardId,
            `${p.name}：步骤${index + 1} → ${index + 2}`,
            "sequence",
          );
      });
  });
  const final = document.final_decision;
  if (final) {
    const refs = final.source_refs.map((r) => resolve(r, "final:primary"));
    const next = card({
      id: "final:primary",
      key: "final:primary",
      kind: "final",
      name: final.name,
      subtitle: "最终判定",
      operator: final.combination,
      logic: workbenchLogic(
        final.combination,
        final.required_count,
        refs.length,
      ),
      references: refs,
      facts: final.decision_type ? [`判断类型：${final.decision_type}`] : [],
    });
    next.estimatedHeight = 115 + refs.length * 35;
    linkRefs(refs, next.id, "decision", "判定输入");
  }
  document.results.forEach((r) => {
    const next = card({
      id: `output:${r.key}`,
      key: r.key,
      kind: "output",
      name: r.name,
      subtitle: resultNames[r.result_kind] ?? r.result_kind,
      references: [resolve(r.source_ref, `output:${r.key}`)],
      facts: [
        r.unit ? `单位：${r.unit}` : "",
        r.evidence_policy ? `证据：${r.evidence_policy}` : "",
        r.save_policy ? `保存：${r.save_policy}` : "",
        r.show_in_overview === undefined
          ? ""
          : r.show_in_overview
            ? "显示在概览"
            : "不显示在概览",
      ].filter(Boolean),
    });
    next.estimatedHeight = 145 + next.facts.length * 25;
    linkRefs(next.references, next.id, "output", "输出来源");
  });
  cards
    .filter((c) => c.kind === "resource")
    .forEach((c) => linkRefs(c.references, c.id, "source", "配对区域"));

  // Two columns at native readable size; additional rows pan instead of shrinking the whole graph.
  let y = 0;
  const place = (group: WorkbenchCard[]) => {
    for (let i = 0; i < group.length; i += 2) {
      const row = group.slice(i, i + 2);
      row.forEach((c, column) => {
        // Keep a lone first card visible at the native viewport origin too.
        // Centering it between two columns wastes a narrow editor's useful area.
        c.position = { x: column * 320, y };
      });
      y += Math.max(...row.map((c) => c.estimatedHeight)) + 68;
    }
  };
  place(cards.filter((c) => c.kind === "media"));
  place(cards.filter((c) => c.kind === "resource"));
  place(cards.filter((c) => c.kind === "branch"));
  const patterns = cards.filter((c) => c.kind === "pattern");
  const placed = new Set<string>();
  let remaining = [...patterns];
  while (remaining.length) {
    const layer = remaining.filter(
      (p) =>
        !p.references.some(
          (r) => r.kind === "pattern" && !placed.has(r.cardId!),
        ),
    );
    if (!layer.length) {
      remaining.forEach((p) =>
        issues.push({
          owner: p.id,
          reference: p.id,
          message: "编排组存在循环引用；按原配置展示，未修复。",
        }),
      );
      place(remaining);
      break;
    }
    place(layer);
    layer.forEach((p) => placed.add(p.id));
    remaining = remaining.filter((p) => !placed.has(p.id));
  }
  place(cards.filter((c) => c.kind === "final"));
  place(cards.filter((c) => c.kind === "output"));
  return {
    cards,
    links,
    sources: [...registry.values()],
    issues,
    unusedEmptyResourceCount: unusedEmptyKeys.size,
  };
}

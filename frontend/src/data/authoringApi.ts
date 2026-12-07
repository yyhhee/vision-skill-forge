export type AuthoringTime = {
  mode: string;
  duration_seconds?: number | null;
  observation_window_seconds?: number | null;
  required_ratio?: number;
  allowed_gap_seconds?: number;
  identity_scope?: string;
  identity_source_ref?: string | null;
};
export type AuthoringValidity = {
  mode: "current_frame" | "hold" | "until_end";
  seconds?: number | null;
};
export type AuthoringCondition = {
  role?: "predicate" | "support";
  key: string;
  name: string;
  operator: "ATOM" | "AND" | "OR" | "NOT" | "N_OF_M";
  capability_id: string | null;
  parameters: Record<string, unknown>;
  negated: boolean;
  children: AuthoringCondition[];
  required_count: number | null;
  time?: AuthoringTime | null;
  validity?: AuthoringValidity | null;
};
export type AuthoringBranch = {
  key: string;
  name: string;
  media_type: "image" | "video";
  logic: "AND" | "OR" | "N_OF_M";
  required_count: number | null;
  conditions: AuthoringCondition[];
  time: {
    mode: string;
    duration_seconds?: number | null;
    observation_window_seconds?: number | null;
    required_ratio?: number;
    allowed_gap_seconds?: number;
    identity_scope?: string;
    identity_source_ref?: string | null;
  };
  validity?: AuthoringValidity | null;
};
export type AuthoringPattern = {
  key: string;
  name: string;
  media_type?: "video";
  mode: string;
  branch_keys: string[];
  window_seconds?: number | null;
  required_count?: number | null;
  correlation_scope?: string;
  correlation_source_ref?: string | null;
  transition?: {
    from_anchor: string;
    to_anchor?: string;
    minimum_seconds: number;
    maximum_seconds: number | null;
  } | null;
  validity?: AuthoringValidity | null;
};
export type AuthoringResource = {
  key: string;
  name: string;
  resource_type: "region" | "direction";
  semantic_role: string;
  media_types: ("image" | "video")[];
  minimum_items: number;
  paired_region_key?: string | null;
};
export type SceneImageReference = {
  media_id: string;
  sha256: string;
  pixel_image_sha256: string;
  width: number;
  height: number;
  name: string;
};
export type SceneVideoReference = {
  video_id: string;
  sha256: string;
  width: number;
  height: number;
  fps: number;
  frame_count: number;
  duration: number;
  bytes: number;
  preview_frame_index: number;
};
export type ExecutionSettings = {
  sample_fps: number;
  max_video_seconds: number;
  max_frames: number;
  max_side: number;
  tile_enabled: boolean;
  tile_width: number;
  tile_height: number;
  overlap_x: number;
  overlap_y: number;
  include_full_frame: boolean;
  dedup_metric: "instance" | "ios" | "iou";
  dedup_threshold: number;
  dedup_keep: "best_localization" | "first";
  prompt_override: string | null;
  repetition_penalty: number;
};
export type AuthoringScene = {
  scene_profile_id: string;
  display_name: string;
  media_fingerprint?: string | null;
  source_image?: SceneImageReference | null;
  source_video?: SceneVideoReference | null;
  collections: {
    requirement_id: string;
    completed: boolean;
    items: {
      resource_id: string;
      resource_type: "region" | "direction";
      display_name: string;
      semantic_role: string;
      geometry: Record<string, unknown>;
      paired_resource_id?: string | null;
      legacy_metadata?: Record<string, unknown>;
    }[];
  }[];
};
export type AuthoringFinal = {
  name: string;
  decision_type?: string;
  source_refs: string[];
  combination: "AND" | "OR" | "N_OF_M";
  required_count?: number | null;
};
export type AuthoringResult = {
  key: string;
  name: string;
  source_ref: string;
  result_kind: string;
  unit?: string | null;
  evidence_policy?: string;
  save_policy?: string;
  show_in_overview?: boolean;
};
export type AuthoringDraft = {
  schema_version: "authoring.1";
  execution_settings?: ExecutionSettings;
  display_name: string;
  description: string;
  active_scene_profile_id?: string | null;
  source_type: "manual" | "natural_language";
  reference_example?: {
    id: string;
    name: string;
    source_sha256: string;
    creation_mode: "regenerate_from_description";
  } | null;
  generation?: {
    generation_id: string;
    original_instruction: string;
    model: string;
    prompt_version: string;
    registry_hash: string;
    response_hash: string;
    generated_document_hash: string;
    generated_at: string;
  } | null;
  reuse_origin?: {
    kind: "bundled_example" | "saved_skill";
    source_id: string;
    source_revision?: number | null;
    version?: string | null;
    document_sha256: string;
  } | null;
  media_requirement: "image" | "video" | "both";
  branches: AuthoringBranch[];
  resources: AuthoringResource[];
  scene_profiles: AuthoringScene[];
  patterns: AuthoringPattern[];
  final_decision: AuthoringFinal | null;
  results: AuthoringResult[];
  trigger_policy: Record<string, unknown>;
  pending_decisions: unknown[];
};
export type AuthoringIssue = {
  code: string;
  target: string;
  path: string;
  message: string;
  action: string;
  scope?: "configuration" | "integration";
};
export type AuthoringValidation = {
  draft_valid: boolean;
  can_compile: boolean;
  can_run: boolean;
  issues: AuthoringIssue[];
  boundary: string;
};
export type SavedAuthoring = {
  skill_id: string;
  revision: number;
  updated_at: string;
  document: AuthoringDraft;
  validation: AuthoringValidation;
};
export type AuthoringCompilation = {
  status: "compiled" | "blocked";
  document_hash: string;
  compiler_version: string;
  supported_features?: string[];
  can_run: false;
  models_called: false;
  boundary: string;
  issues: AuthoringIssue[];
  artifact: null | {
    plan_hash: string;
    registry_hash: string;
    source_nodes: Record<string, string>;
    node_sources: Record<string, string[]>;
    output_bindings: (AuthoringResult & { node_id: string })[];
    spec: {
      nodes: {
        id: string;
        op: string;
        inputs: Record<string, string | string[]>;
        params: Record<string, unknown>;
      }[];
    };
  };
};
export type AuthoringParameter = {
  parameter_id: string;
  label: string;
  editor: string;
  help: string;
  default: unknown;
  choices: (string | number | boolean)[];
  choice_labels?: Record<string, string>;
    active_when?: Record<string, unknown[]>;
    choices_by_parameter?: Record<string, Record<string, unknown[]>>;
  minimum: number | null;
  maximum: number | null;
  required: boolean;
};
export type AuthoringCapability = {
  capability_id: string;
  version: string;
  display_name: string;
  category: string;
  description: string;
  parameters: AuthoringParameter[];
  media_requirements: string[];
  accepted_source_types: string[];
  output_value_type: string;
  authoring_result_kinds: string[];
};

/** Shared credential-free local API transport, including explicit one-call planning. */
export async function request<T>(
  path: string,
  body?: unknown,
  method = "GET",
  signal?: AbortSignal,
  timeoutMs = 15000,
): Promise<T> {
  const response = await fetch(`/api/authoring${path}`, {
    method,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
    cache: "no-store",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      typeof data?.detail === "string" ? data.detail : data?.message;
    throw new Error(
      message || "服务端请求失败，当前输入未覆盖；请检查本机草稿服务。",
    );
  }
  if (!data) throw new Error("服务端响应无法读取，未确认保存成功。");
  return data as T;
}
export const authoringApi = {
  delete: (saved: SavedAuthoring) =>
    request<{ deleted: boolean }>(
      `/skills/${encodeURIComponent(saved.skill_id)}?expected_revision=${saved.revision}`,
      undefined,
      "DELETE",
    ),
  loadExample: (
    id: string,
    request_id: string,
    mode: "reuse" | "copy" = "reuse",
  ) =>
    request<SavedAuthoring>(
      `/examples/${encodeURIComponent(id)}/load`,
      { request_id, mode },
      "POST",
      undefined,
      60000,
    ),
  copy: (saved: SavedAuthoring, request_id: string, display_name: string) =>
    request<SavedAuthoring>(
      `/skills/${encodeURIComponent(saved.skill_id)}/copy`,
      { expected_revision: saved.revision, request_id, display_name },
      "POST",
    ),
  createFromDraft: (document: AuthoringDraft, creation_id: string) =>
    request<SavedAuthoring>(
      "/skills/from-draft",
      { document, creation_id },
      "POST",
    ),
  compile: (document: AuthoringDraft, mediaKind?: "image" | "video") =>
    request<AuthoringCompilation>(
      `/compile${mediaKind ? `?media_kind=${mediaKind}` : ""}`,
      document,
      "POST",
    ),
  preview: (document: unknown) =>
    request<{ document: AuthoringDraft; validation: AuthoringValidation }>(
      "/preview",
      document,
      "POST",
    ),
  list: (signal?: AbortSignal) =>
    request<SavedAuthoring[]>("/skills", undefined, "GET", signal),
  capabilities: (signal?: AbortSignal) =>
    request<{ items: AuthoringCapability[] }>(
      "/capabilities",
      undefined,
      "GET",
      signal,
    ),
  get: (id: string) =>
    request<SavedAuthoring>(`/skills/${encodeURIComponent(id)}`),
  create: (display_name: string) =>
    request<SavedAuthoring>(
      "/skills",
      { display_name, media_requirement: "image" },
      "POST",
    ),
  save: (saved: SavedAuthoring, document: AuthoringDraft) =>
    request<SavedAuthoring>(
      `/skills/${encodeURIComponent(saved.skill_id)}`,
      { expected_revision: saved.revision, document },
      "PUT",
    ),
  validate: (document: AuthoringDraft) =>
    request<AuthoringValidation>("/validate", document, "POST"),
};
export const authoringKey = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
export function allAuthoringConditions(
  branches: AuthoringBranch[],
): AuthoringCondition[] {
  const walk = (nodes: AuthoringCondition[]): AuthoringCondition[] =>
    nodes.flatMap((node) => [node, ...walk(node.children)]);
  return branches.flatMap((b) => walk(b.conditions));
}
export function authoringResultKinds(
  doc: AuthoringDraft,
  source: string,
  catalog: AuthoringCapability[],
): string[] {
  if (
    source.startsWith("pattern:") ||
    (source.startsWith("final:") &&
      doc.final_decision?.decision_type === "event_decision")
  )
    return ["events", "boolean", "decision"];
  if (source.startsWith("final:")) return ["boolean", "decision"];
  const branch = doc.branches.find((b) => `branch:${b.key}` === source);
  const predicates = branch?.conditions.filter((c) => c.role !== "support");
  if (branch?.time?.mode && branch.time.mode !== "immediate")
    return ["events", "boolean", "decision"];
  if (branch && (predicates?.length !== 1 || branch.logic === "N_OF_M"))
    return ["boolean", "decision"];
  const node =
    predicates?.[0] ??
    allAuthoringConditions(doc.branches).find(
      (c) => `condition:${c.key}` === source,
    );
  if (!node) return [];
  if (node.time?.mode && node.time.mode !== "immediate")
    return ["events", "boolean", "decision"];
  if (node.operator !== "ATOM" || node.negated) return ["boolean", "decision"];
  return (
    catalog.find((c) => c.capability_id === node.capability_id)
      ?.authoring_result_kinds ?? []
  );
}
export function authoringDependents(
  doc: AuthoringDraft,
  ref: string,
): string[] {
  const contains = (value: unknown): boolean =>
    value === ref ||
    (Array.isArray(value)
      ? value.some(contains)
      : value !== null && typeof value === "object"
        ? Object.values(value).some(contains)
        : false);
  return [
    ...allAuthoringConditions(doc.branches)
      .filter((c) => contains(c.parameters) || contains(c.time))
      .map((c) => c.name),
    ...doc.results.filter((r) => r.source_ref === ref).map((r) => r.name),
    ...doc.branches.filter((b) => contains(b.time)).map((b) => b.name),
    ...(contains(doc.final_decision) ? ["最终判定"] : []),
    ...(doc.patterns.some(
      (pattern) =>
        contains(pattern) ||
        (ref.startsWith("branch:") &&
          !!pattern &&
          typeof pattern === "object" &&
          Array.isArray((pattern as { branch_keys?: unknown }).branch_keys) &&
          (pattern as { branch_keys: string[] }).branch_keys.includes(
            ref.slice(7),
          )),
    )
      ? ["编排组"]
      : []),
    ...(doc.resources.some(contains) ? ["场景资源"] : []),
    ...(doc.scene_profiles.some(contains) ? ["场景配置"] : []),
  ];
}

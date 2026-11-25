import { request, type AuthoringTime } from "./authoringApi";

export type ProcessRender = {
  status: "ready";
  stage_id: string;
  artifact_kind: "image" | "video";
  artifact_url: string;
  poster_url: string | null;
  artifact_sha256: string;
  artifact_bytes: number;
  process_only: true;
  models_called: false;
  message: string;
};

export type ProcessStage = {
  stage_id: string;
  source_ref: string;
  name: string;
  stage_type: "condition" | "predicate" | "branch" | "pattern" | "final";
  role: "support" | "predicate" | null;
  value_type: string;
  result_kind:
    "entities" | "tracks" | "count" | "decision" | "events" | "value";
  status: "recorded" | "summary_only" | "unavailable";
  record_count: number;
  summary: string;
  items: Record<string, unknown>[];
  items_complete: boolean;
  renderable: boolean;
  message: string | null;
  render: ProcessRender | null;
  time?: AuthoringTime | null;
  branch_time?: AuthoringTime | null;
};

export type ProcessEvidence = {
  schema_version: "process-evidence.1";
  status: "available" | "partial" | "unavailable";
  message: string;
  stages: ProcessStage[];
};

const processPath = (mediaKind: "image" | "video", runId: string) =>
  `/${mediaKind}-runs/${encodeURIComponent(runId)}/process-evidence`;

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function recordedManifest(value: unknown): ProcessEvidence {
  if (
    !object(value) ||
    value.schema_version !== "process-evidence.1" ||
    !["available", "partial", "unavailable"].includes(String(value.status)) ||
    typeof value.message !== "string" ||
    !Array.isArray(value.stages) ||
    value.stages.some(
      (stage) =>
        !object(stage) ||
        typeof stage.stage_id !== "string" ||
        typeof stage.source_ref !== "string" ||
        typeof stage.name !== "string" ||
        typeof stage.summary !== "string" ||
        typeof stage.value_type !== "string" ||
        !["support", "predicate", null].includes(
          stage.role as "support" | "predicate" | null,
        ) ||
        !(stage.message == null || typeof stage.message === "string") ||
        !["condition", "predicate", "branch", "pattern", "final"].includes(
          String(stage.stage_type),
        ) ||
        !["recorded", "summary_only", "unavailable"].includes(
          String(stage.status),
        ) ||
        ![
          "entities",
          "tracks",
          "count",
          "decision",
          "events",
          "value",
        ].includes(String(stage.result_kind)) ||
        !Number.isSafeInteger(stage.record_count) ||
        Number(stage.record_count) < 0 ||
        !Array.isArray(stage.items) ||
        !stage.items.every(object) ||
        typeof stage.items_complete !== "boolean" ||
        typeof stage.renderable !== "boolean",
    )
  ) {
    throw Error("识别过程记录格式无法确认，最终判断仍可查看。");
  }
  return value as ProcessEvidence;
}

export const processEvidence = {
  get: async (
    mediaKind: "image" | "video",
    runId: string,
    signal?: AbortSignal,
  ) =>
    recordedManifest(
      await request<unknown>(
        processPath(mediaKind, runId),
        undefined,
        "GET",
        signal,
      ),
    ),
  render: (
    mediaKind: "image" | "video",
    runId: string,
    stageId: string,
    signal?: AbortSignal,
  ) =>
    request<ProcessRender>(
      `${processPath(mediaKind, runId)}/${encodeURIComponent(stageId)}/render`,
      undefined,
      "POST",
      signal,
      120000,
    ),
};

/** Only the saved stage's local media routes are loadable; never guess a fallback. */
export function recordedProcessMedia(
  mediaKind: "image" | "video",
  runId: string,
  stageId: string,
  render: ProcessRender | null,
): ProcessRender | null {
  const prefix = `/api/authoring${processPath(mediaKind, runId)}/${encodeURIComponent(stageId)}`;
  return render?.status === "ready" &&
    ["image", "video"].includes(render.artifact_kind) &&
    typeof render.artifact_sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(render.artifact_sha256) &&
    Number.isSafeInteger(render.artifact_bytes) &&
    render.artifact_bytes > 0 &&
    typeof render.message === "string" &&
    render.stage_id === stageId &&
    render.process_only === true &&
    render.models_called === false &&
    render.artifact_url === `${prefix}/media` &&
    (render.poster_url === null || render.poster_url === `${prefix}/poster`)
    ? render
    : null;
}

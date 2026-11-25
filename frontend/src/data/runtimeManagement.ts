import { request } from "./authoringApi";
import type { ImageRun, ImageRunSummary, VisionConnection } from "./imageRuns";
import type { VideoRun, VideoRunSummary } from "./videoRuns";

export type RuntimeMediaKind = "image" | "video";
export type RuntimeRunSummary = ImageRunSummary | VideoRunSummary;

export type RuntimeBusiness = {
  capability_id: string;
  version: string;
  display_name: string;
  category: string;
  description: string;
  orchestration_slot: string;
  editor_entry?: string | null;
  editor_note?: string | null;
  media_requirements: string[];
  accepted_source_types: string[];
  output_value_type: string | null;
  supported_image: boolean;
  supported_video: boolean;
  atoms: string[];
};
export type RuntimeAtom = {
  op_id: string;
  display_name: string;
  description: string;
  execution_scope: string;
  input_types: Record<string, string>;
  output_type: string;
  implemented: boolean;
};
export type RuntimeCatalog = {
  schema_version: string;
  compiler_version: string;
  read_only: true;
  models_called: false;
  business: RuntimeBusiness[];
  atoms: RuntimeAtom[];
  boundary: string;
};
export type PlannerStatus = {
  configured: boolean;
  model: string | null;
  connection_checked: false;
  prompt_version: string;
  message: string;
};
export const runtimeManagement = {
  models: async (signal?: AbortSignal) => {
    const [planner, vision] = await Promise.all([
      request<PlannerStatus>("/generation-model", undefined, "GET", signal),
      request<VisionConnection>("/vision", undefined, "GET", signal),
    ]);
    return { planner, vision };
  },
  catalog: (signal?: AbortSignal) =>
    request<RuntimeCatalog>("/runtime-catalog", undefined, "GET", signal),
  runs: (signal?: AbortSignal, mediaKind: RuntimeMediaKind = "image") =>
    request<RuntimeRunSummary[]>(
      mediaKind === "video" ? "/video-runs" : "/image-runs",
      undefined,
      "GET",
      signal,
    ),
  run: (id: string, signal?: AbortSignal) =>
    request<ImageRun>(
      `/image-runs/${encodeURIComponent(id)}`,
      undefined,
      "GET",
      signal,
    ),
  videoRun: (id: string, signal?: AbortSignal) =>
    request<VideoRun>(
      `/video-runs/${encodeURIComponent(id)}`,
      undefined,
      "GET",
      signal,
    ),
  savedSkillExists: async (
    id: string,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    const response = await fetch(
      `/api/authoring/skills/${encodeURIComponent(id)}`,
      {
        cache: "no-store",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
          : AbortSignal.timeout(15000),
      },
    );
    if (response.status === 404) return false;
    if (!response.ok)
      throw Error("当前技能状态暂时无法确认；历史运行结果仍可查看。");
    return true;
  },
};

export const runtimeStates: Record<ImageRunSummary["status"], string> = {
  queued: "等待执行",
  running: "正在执行",
  succeeded: "执行完成",
  failed: "执行失败",
  interrupted: "服务中断",
};
export const beijingTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "时间不可用"
    : date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
};

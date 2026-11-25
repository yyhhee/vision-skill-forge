import { request } from "./authoringApi";

export type UploadedImage = {
  media_id: string;
  sha256: string;
  pixel_image_sha256: string;
  width: number;
  height: number;
  bytes: number;
};
export type VisionConnection = {
  configured: boolean;
  adapter: string;
  model: string | null;
  endpoint: string | null;
  connection_checked: boolean;
  message: string;
};
export type ImageRunSummary = {
  run_id: string;
  skill_id: string;
  display_name: string;
  revision: number;
  created_at: string;
  status: "queued" | "running" | "succeeded" | "failed" | "interrupted";
};
export type ImageRun = ImageRunSummary & {
  media: UploadedImage;
  model: VisionConnection;
  model_calls: number;
  elapsed_ms: number;
  artifact: { document_hash: string; plan_hash: string };
  results: {
    key: string;
    name: string;
    result_kind: string;
    unit?: string;
    show_in_overview: boolean;
    annotation_note?: string | null;
    render_node_id: string | null;
    items: {
      id?: string;
      label?: string;
      phrase?: string;
      bbox?: number[];
      key?: string;
      value?: unknown;
      timestamp?: number;
      frame_index?: number | null;
      entity_id?: string;
      start_time?: number;
      end_time?: number;
      metadata?: Record<string, unknown>;
    }[];
  }[];
  trace: {
    node_id: string;
    operator: string;
    status: string;
    elapsed_ms: number;
    error: string | null;
  }[];
  model_responses: { content: string; finish_reason: string }[];
  error: { code: string; message: string } | null;
};
export const imageRuns = {
  connection: (signal?: AbortSignal) =>
    request<VisionConnection>("/vision", undefined, "GET", signal),
  list: (id: string, signal?: AbortSignal) =>
    request<ImageRunSummary[]>(
      `/image-runs?skill_id=${encodeURIComponent(id)}`,
      undefined,
      "GET",
      signal,
    ),
  get: (id: string, signal?: AbortSignal) =>
    request<ImageRun>(
      `/image-runs/${encodeURIComponent(id)}`,
      undefined,
      "GET",
      signal,
    ),
  start: (payload: {
    skill_id: string;
    expected_revision: number;
    document_hash: string;
    media_id: string;
    request_id: string;
  }) => request<ImageRun>("/image-runs", payload, "POST"),
  upload: async (file: File, signal?: AbortSignal): Promise<UploadedImage> => {
    if (
      file.size > 10 * 1024 * 1024 ||
      !["image/png", "image/jpeg", "image/webp"].includes(file.type)
    )
      throw Error("请选择不超过10MB的PNG、JPEG或WebP图片。");
    const response = await fetch("/api/authoring/media", {
      method: "POST",
      headers: { "Content-Type": file.type },
      body: file,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data)
      throw Error(
        data?.detail ||
          data?.message ||
          "上传未确认成功，请重新选择图片；没有调用模型。",
      );
    return data;
  },
};
export const mediaImageUrl = (id: string) =>
  `/api/authoring/media/${encodeURIComponent(id)}/image`;
export const annotatedImageUrl = (id: string, node: string) =>
  `/api/authoring/image-runs/${encodeURIComponent(id)}/annotations/${encodeURIComponent(node)}`;
export const imageRunActive = (run: ImageRunSummary | null) =>
  !!run && ["queued", "running"].includes(run.status);

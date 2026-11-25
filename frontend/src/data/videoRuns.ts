import {
  request,
  type SceneImageReference,
  type SceneVideoReference,
} from "./authoringApi";
import type { ImageRun, ImageRunSummary, VisionConnection } from "./imageRuns";

export type UploadedVideo = SceneVideoReference & {
  preview_image: SceneImageReference;
};
export type VideoRunSummary = ImageRunSummary & { media_kind: "video" };
export type VideoRun = Omit<ImageRun, "media" | "results"> & {
  media_kind: "video";
  media: UploadedVideo;
  sampling: {
    source_fps: number;
    source_duration: number;
    requested_fps: number;
    effective_sample_fps?: number;
    requested_end_seconds: number;
    maximum_frames: number;
    expected_frames: number;
    estimated_max_model_calls: number;
    limited_by_max_frames: boolean;
    limited_by_duration: boolean;
    expected_frame_indices: number[];
  };
  sampled_timeline: { frame_index: number; timestamp: number }[];
  results: (ImageRun["results"][number] & {
    artifact_kind?: "video" | "image" | null;
  })[];
};

const videoTypes = [
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-msvideo",
];
export const videoRuns = {
  connection: (signal?: AbortSignal) =>
    request<VisionConnection>("/vision", undefined, "GET", signal),
  media: (id: string, signal?: AbortSignal) =>
    request<UploadedVideo>(
      `/video-media/${encodeURIComponent(id)}`,
      undefined,
      "GET",
      signal,
    ),
  list: (id: string, signal?: AbortSignal) =>
    request<VideoRunSummary[]>(
      `/video-runs?skill_id=${encodeURIComponent(id)}`,
      undefined,
      "GET",
      signal,
    ),
  get: (id: string, signal?: AbortSignal) =>
    request<VideoRun>(
      `/video-runs/${encodeURIComponent(id)}`,
      undefined,
      "GET",
      signal,
    ),
  start: (payload: {
    skill_id: string;
    expected_revision: number;
    document_hash: string;
    video_id: string;
    request_id: string;
  }) => request<VideoRun>("/video-runs", payload, "POST"),
  upload: async (file: File, signal?: AbortSignal): Promise<UploadedVideo> => {
    const extensionTypes: Record<string, string> = {
      mp4: "video/mp4",
      webm: "video/webm",
      mov: "video/quicktime",
      avi: "video/x-msvideo",
    };
    const contentType =
      file.type ||
      extensionTypes[file.name.split(".").pop()?.toLowerCase() ?? ""];
    if (
      !videoTypes.includes(contentType) ||
      file.size > 100 * 1024 * 1024 ||
      file.size === 0
    )
      throw Error("请选择不超过100MB的MP4、MOV、AVI或WebM视频文件。");
    const response = await fetch("/api/authoring/video-media", {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: file,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
        : AbortSignal.timeout(120000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result)
      throw Error(
        result?.detail ||
          result?.message ||
          "视频上传未确认成功，请重新选择；没有调用模型。",
      );
    return result;
  },
};
export const videoPreviewUrl = (id: string) =>
  `/api/authoring/video-media/${encodeURIComponent(id)}/preview`;
export const videoArtifactUrl = (id: string, node: string) =>
  `/api/authoring/video-runs/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(node)}`;
export const videoPosterUrl = (id: string, node: string) =>
  `/api/authoring/video-runs/${encodeURIComponent(id)}/posters/${encodeURIComponent(node)}`;
export const videoRunActive = (run: VideoRunSummary | null) =>
  !!run && ["queued", "running"].includes(run.status);

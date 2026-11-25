import { request } from "./authoringApi";

export type AuthoringExample = {
  id: string;
  name: string;
  instruction: string;
  media: ("image" | "video")[];
  source_sha256: string;
  has_editor_document: boolean;
  boundary: string;
  saved_template?: {
    name?: string;
    instruction?: string;
    version: string;
    document_sha256: string;
    media_kind: "image" | "video";
    configuration_status: "compiled" | "blocked";
    known_limits: string[];
    existing_skill_id: string | null;
    existing_revision: number | null;
  } | null;
};
export const loadExamples = (signal?: AbortSignal) =>
  request<{ items: AuthoringExample[] }>("/examples", undefined, "GET", signal);

export type ExampleInput = {
  id: string;
  name: string;
  instruction: string;
  media: "image" | "video" | "both";
  sourceSha256: string;
};

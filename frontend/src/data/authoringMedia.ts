import type { SceneImageReference } from "./authoringApi";
import type { UploadedImage } from "./imageRuns";

/** A selection shared by annotation and verification, without blob URL lifetime. */
export type VerificationImageSelection = {
  source: SceneImageReference;
  origin: "scene" | "upload";
  media?: UploadedImage;
};

export function sceneImageReference(
  media: UploadedImage,
  name: string,
): SceneImageReference {
  return {
    media_id: media.media_id,
    sha256: media.sha256,
    pixel_image_sha256: media.pixel_image_sha256,
    width: media.width,
    height: media.height,
    name:
      name
        .trim()
        .replace(/[\\/:<>"|?*\u0000-\u001f\u007f]/g, "_")
        .slice(0, 255) || "图片.png",
  };
}

export function sameImageReference(
  media: UploadedImage,
  source: SceneImageReference,
): boolean {
  return (
    media.media_id === source.media_id &&
    media.sha256 === source.sha256 &&
    media.pixel_image_sha256 === source.pixel_image_sha256 &&
    media.width === source.width &&
    media.height === source.height
  );
}

export function verificationImageKey(
  selection?: VerificationImageSelection | null,
): string {
  if (!selection) return "";
  const s = selection.source;
  return JSON.stringify([
    s.media_id,
    s.sha256,
    s.pixel_image_sha256,
    s.width,
    s.height,
    s.name,
    selection.origin,
  ]);
}

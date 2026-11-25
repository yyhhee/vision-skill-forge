import { request, type SceneImageReference } from "./authoringApi";
import { imageRuns, mediaImageUrl, type UploadedImage } from "./imageRuns";

export type SceneImagePreview = {
  url: string;
  hash: string;
  width: number;
  height: number;
  name: string;
  source?: SceneImageReference;
};
const hash = async (bytes: ArrayBuffer) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
const validateMedia = (value: UploadedImage): boolean =>
  !!value &&
  /^media_[0-9a-f]{32}$/.test(value.media_id) &&
  /^[0-9a-f]{64}$/.test(value.sha256) &&
  /^[0-9a-f]{64}$/.test(value.pixel_image_sha256) &&
  Number.isInteger(value.width) &&
  Number.isInteger(value.height) &&
  value.width > 0 &&
  value.height > 0 &&
  value.width * value.height <= 8_000_000;

async function decode(
  bytes: Blob,
  name: string,
  originalHash: string,
): Promise<SceneImagePreview> {
  const url = URL.createObjectURL(bytes);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (
      !image.naturalWidth ||
      !image.naturalHeight ||
      image.naturalWidth * image.naturalHeight > 8_000_000
    )
      throw Error("图片尺寸无效或超过800万像素。");
    return {
      url,
      hash: originalHash,
      width: image.naturalWidth,
      height: image.naturalHeight,
      name,
    };
  } catch {
    URL.revokeObjectURL(url);
    throw Error("图片无法解码或尺寸无效，原标注未改变。");
  }
}
export async function prepareSceneImage(
  file: File,
): Promise<SceneImagePreview> {
  if (
    !file.size ||
    file.size > 10 * 1024 * 1024 ||
    !["image/png", "image/jpeg", "image/webp"].includes(file.type)
  )
    throw Error("请选择10MB以内的PNG、JPEG或WebP图片。");
  return decode(file, file.name, await hash(await file.arrayBuffer()));
}
export async function uploadSceneImage(
  file: File,
  preview: SceneImagePreview,
  signal: AbortSignal,
): Promise<SceneImageReference> {
  const media = await imageRuns.upload(file, signal);
  if (
    !validateMedia(media) ||
    media.sha256 !== preview.hash ||
    media.width !== preview.width ||
    media.height !== preview.height
  )
    throw Error("上传后的原图校验或尺寸不一致，未关联到技能。");
  return {
    media_id: media.media_id,
    sha256: media.sha256,
    pixel_image_sha256: media.pixel_image_sha256,
    width: media.width,
    height: media.height,
    name: file.name,
  };
}
export async function restoreSceneImage(
  reference: SceneImageReference,
  signal: AbortSignal,
): Promise<SceneImagePreview> {
  if (!/^media_[0-9a-f]{32}$/.test(reference.media_id))
    throw Error("原图引用无效。");
  const media = await request<UploadedImage>(
    `/media/${encodeURIComponent(reference.media_id)}`,
    undefined,
    "GET",
    signal,
  );
  if (
    !validateMedia(media) ||
    ["media_id", "sha256", "pixel_image_sha256", "width", "height"].some(
      (key) =>
        media[key as keyof UploadedImage] !==
        reference[key as keyof SceneImageReference],
    )
  )
    throw Error("原图记录与技能中的校验信息不一致。");
  const response = await fetch(mediaImageUrl(reference.media_id), {
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw Error("原图文件无法读取。");
  const bytes = await response.arrayBuffer();
  if (
    bytes.byteLength > 32 * 1024 * 1024 ||
    (await hash(bytes)) !== reference.pixel_image_sha256
  )
    throw Error("原图文件校验失败。");
  const result = await decode(
    new Blob([bytes], { type: "image/png" }),
    reference.name,
    reference.sha256,
  );
  if (result.width !== reference.width || result.height !== reference.height) {
    URL.revokeObjectURL(result.url);
    throw Error("原图尺寸与保存信息不一致。");
  }
  return { ...result, source: reference };
}

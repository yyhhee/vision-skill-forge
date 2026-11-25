import { useEffect, useRef, useState } from "react";
import type { AuthoringScene, SceneImageReference } from "../data/authoringApi";
import {
  prepareSceneImage,
  restoreSceneImage,
  uploadSceneImage,
  type SceneImagePreview,
} from "../data/sceneImages";

type Options = {
  scene?: AuthoringScene;
  attach: (source: SceneImageReference, sceneId?: string) => boolean;
  onBusy?: (busy: boolean) => void;
  onPending?: (pending: boolean) => void;
};
/** Only explicit file selection uploads; reading a saved reference never edits the draft. */
export function useSceneImage(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const [preview, setPreview] = useState<SceneImagePreview | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [uploading, setUploading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [failedFile, setFailedFile] = useState<File | null>(null);
  const [unassigned, setUnassigned] = useState(false);
  const [revision, setRevision] = useState(0);
  const epoch = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const savedReference = options.scene?.source_image;
  const referenceKey = JSON.stringify(savedReference ?? null);
  useEffect(() => {
    options.onBusy?.(uploading);
  }, [uploading, options.onBusy]);
  useEffect(
    () => () => {
      epoch.current++;
      controller.current?.abort();
      latest.current.onBusy?.(false);
      latest.current.onPending?.(false);
    },
    [],
  );
  useEffect(
    () => () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    },
    [preview?.url],
  );
  useEffect(() => {
    const reference = latest.current.scene?.source_image;
    // A scene change must invalidate an old prepare/upload even when both
    // scenes share the same saved image. Only then may a verified URL be reused.
    const sequence = ++epoch.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setUploading(false);
    setFailedFile(null);
    setUnassigned(false);
    setError("");
    latest.current.onPending?.(false);
    if (
      reference &&
      previewRef.current?.source &&
      (Object.keys(reference) as (keyof SceneImageReference)[]).every(
        (key) => previewRef.current?.source?.[key] === reference[key],
      ) &&
      revision === 0
    ) {
      setRestoring(false);
      if (unassigned)
        setNotice("原图已关联到新场景；请保存草稿以保留本次选择。");
      return;
    }
    setNotice("");
    setPreview(null);
    if (!reference) {
      setRestoring(false);
      return;
    }
    setRestoring(true);
    restoreSceneImage(reference, abort.signal)
      .then((image) => {
        if (sequence !== epoch.current) {
          URL.revokeObjectURL(image.url);
          return;
        }
        setPreview(image);
        setNotice("已读取技能保存的原图；查看不会重新推理。");
      })
      .catch(() => {
        if (sequence === epoch.current && !abort.signal.aborted)
          setError(
            "已保存原图无法读取或校验失败。标注和配置仍保留，请重新读取，或选择原图重新关联。",
          );
      })
      .finally(() => {
        if (sequence === epoch.current) setRestoring(false);
      });
    return () => abort.abort();
  }, [options.scene?.scene_profile_id, referenceKey, revision]);
  const load = async (file: File | undefined) => {
    if (!file) return;
    const sequence = ++epoch.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const sceneId = latest.current.scene?.scene_profile_id;
    setError("");
    setNotice("");
    setUploading(true);
    setRestoring(false);
    setFailedFile(file);
    setUnassigned(false);
    latest.current.onPending?.(true);
    let local: SceneImagePreview | undefined;
    try {
      local = await prepareSceneImage(file);
      if (sequence !== epoch.current) {
        URL.revokeObjectURL(local.url);
        return;
      }
      setPreview(local);
      const source = await uploadSceneImage(file, local, abort.signal);
      if (sequence !== epoch.current) return;
      const image = { ...local, source };
      previewRef.current = image;
      setPreview(image);
      const attached = latest.current.attach(source, sceneId);
      latest.current.onPending?.(!attached);
      setUnassigned(!attached);
      setFailedFile(null);
      setNotice(
        attached
          ? "原图已关联到草稿；保存草稿后，重新打开可自动显示。"
          : "新图片已上传，但没有覆盖原场景；请新建标注场景后再保存。",
      );
    } catch (failure) {
      if (sequence === epoch.current && !abort.signal.aborted)
        setError(
          failure instanceof Error
            ? `${failure.message} 原图尚未关联成功；请重试或放弃本次选择。`
            : "上传原图失败，原标注未改变。",
        );
    } finally {
      if (sequence === epoch.current) setUploading(false);
    }
  };
  const reload = () => {
    epoch.current++;
    controller.current?.abort();
    latest.current.onPending?.(false);
    setRevision((value) => value + 1);
  };
  return {
    preview,
    error,
    notice,
    uploading,
    restoring,
    failedFile,
    unassigned,
    load,
    retry: () => load(failedFile ?? undefined),
    reload,
  };
}

import { useEffect, useRef, useState } from "react";
import { ImageIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { request } from "../../data/authoringApi";
import type {
  AuthoringCompilation,
  SavedAuthoring,
} from "../../data/authoringApi";
import {
  imageRunActive,
  imageRuns,
  mediaImageUrl,
  type ImageRun,
  type ImageRunSummary,
  type UploadedImage,
  type VisionConnection,
} from "../../data/imageRuns";
import { Button } from "../ui";
import { ImageFailureDetails } from "./ImageFailureDetails";
import { ImageRunOutputs } from "./ImageRunOutputs";
import { RunConfigurationBlockers } from "./RunConfigurationBlockers";
import {
  sameImageReference,
  verificationImageKey,
  type VerificationImageSelection,
} from "../../data/authoringMedia";
import "./authoring-image-run.css";

const states: Record<string, string> = {
  queued: "已接受，等待执行",
  running: "正在真实推理",
  succeeded: "执行完成（效果仍需人工确认）",
  failed: "执行失败",
  interrupted: "服务中断，未自动重跑",
};
export function AuthoringImageRun({
  saved,
  dirty,
  compilation,
  busy,
  onBusy,
  onPrepare,
  onResolveIssue,
  onAnnotate,
  selection,
  onSelectImage,
  onClearImage,
}: {
  saved: SavedAuthoring;
  dirty: boolean;
  compilation: AuthoringCompilation | null;
  busy: boolean;
  onBusy: (value: boolean) => void;
  onPrepare?: () => void;
  onResolveIssue?: (target: string) => void;
  onAnnotate?: (image: UploadedImage, name: string) => void;
  selection?: VerificationImageSelection | null;
  onSelectImage?: (
    image: UploadedImage,
    name: string,
    origin: "scene" | "upload",
  ) => void;
  onClearImage?: () => void;
}) {
  const [connection, setConnection] = useState<VisionConnection | null>(null);
  const [media, setMedia] = useState<UploadedImage | null>(null);
  const [rows, setRows] = useState<ImageRunSummary[]>([]);
  const [current, setCurrent] = useState<ImageRun | null>(null);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const [mediaName, setMediaName] = useState("");
  const [usingScene, setUsingScene] = useState(false);
  const mounted = useRef(true),
    requestId = useRef<string | null>(null);
  const mediaSequence = useRef(0);
  const mediaController = useRef<AbortController | null>(null);
  const selectionKey = verificationImageKey(selection);
  const profiles = saved.document.scene_profiles ?? [];
  const sourceScene = saved.document.active_scene_profile_id
    ? profiles.find(
        (scene) =>
          scene.scene_profile_id === saved.document.active_scene_profile_id,
      )
    : profiles.length === 1
      ? profiles[0]
      : undefined;
  const sourceImage = sourceScene?.source_image;
  const configurationReady = !dirty && compilation?.status === "compiled";
  const binding = compilation?.artifact?.spec.nodes.find(
    (n) => n.op === "media.image_bound@1.0",
  )?.params;
  const wrongSceneImage =
    !!media &&
    !!binding &&
    (media.sha256 !== binding.sha256 ||
      media.width !== binding.width ||
      media.height !== binding.height);
  const ready =
    !dirty &&
    compilation?.status === "compiled" &&
    !!media &&
    connection?.configured &&
    consent &&
    !wrongSceneImage &&
    !imageRunActive(current);
  useEffect(() => {
    mounted.current = true;
    setMedia(null);
    setMediaName("");
    setUsingScene(false);
    setCurrent(null);
    setRows([]);
    setConsent(false);
    setError("");
    requestId.current = null;
    const controller = new AbortController();
    Promise.all([
      imageRuns.connection(controller.signal),
      imageRuns.list(saved.skill_id, controller.signal),
    ])
      .then(([model, list]) => {
        if (mounted.current) {
          setConnection(model);
          setRows(list);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => {
      mounted.current = false;
      controller.abort();
      mediaSequence.current++;
      mediaController.current?.abort();
    };
  }, [saved.skill_id]);
  useEffect(() => {
    if (!selection) return;
    const { source, origin } = selection;
    const sequence = ++mediaSequence.current;
    mediaController.current?.abort();
    const controller = new AbortController();
    mediaController.current = controller;
    setMedia(null);
    setConsent(false);
    setError("");
    requestId.current = null;
    onBusy(true);
    const restore = async () => {
      try {
        const row =
          selection.media ??
          (await request<UploadedImage>(
            `/media/${encodeURIComponent(source.media_id)}`,
            undefined,
            "GET",
            controller.signal,
          ));
        if (!sameImageReference(row, source))
          throw Error("图片引用与实际文件不一致，请重新选择图片。");
        if (
          mounted.current &&
          sequence === mediaSequence.current &&
          !controller.signal.aborted
        ) {
          setMedia(row);
          setMediaName(source.name);
          setUsingScene(origin === "scene");
        }
      } catch (failure) {
        if (
          mounted.current &&
          sequence === mediaSequence.current &&
          !controller.signal.aborted
        )
          setError(
            (failure as Error).message || "无法读取当前图片，请重新选择。",
          );
      } finally {
        if (
          mounted.current &&
          sequence === mediaSequence.current &&
          !controller.signal.aborted
        )
          onBusy(false);
      }
    };
    void restore();
    return () => controller.abort();
  }, [selectionKey, saved.skill_id]);
  useEffect(() => {
    if (!current || !imageRunActive(current)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const row = await imageRuns.get(current.run_id, controller.signal);
        if (controller.signal.aborted) return;
        setCurrent(row);
        if (imageRunActive(row)) timer = setTimeout(poll, 800);
        else {
          requestId.current = null;
        }
      } catch (e) {
        if (!controller.signal.aborted)
          setError(
            `读取运行状态失败：${(e as Error).message} 请点击刷新记录，不要重复提交推理。`,
          );
      }
    };
    timer = setTimeout(poll, 800);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [current?.run_id, current?.status, saved.skill_id]);
  useEffect(() => {
    if (!current || imageRunActive(current)) return;
    const controller = new AbortController();
    imageRuns
      .list(saved.skill_id, controller.signal)
      .then(setRows)
      .catch((e) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      });
    return () => controller.abort();
  }, [current?.run_id, current?.status, saved.skill_id]);
  const upload = async (file: File) => {
    onClearImage?.();
    const sequence = ++mediaSequence.current;
    mediaController.current?.abort();
    const controller = new AbortController();
    mediaController.current = controller;
    onBusy(true);
    setError("");
    setConsent(false);
    setMedia(null);
    requestId.current = null;
    try {
      const row = await imageRuns.upload(file, controller.signal);
      if (mounted.current && sequence === mediaSequence.current) {
        setMedia(row);
        setMediaName(file.name);
        setUsingScene(false);
        onSelectImage?.(row, file.name, "upload");
      }
    } catch (e) {
      if (mounted.current && sequence === mediaSequence.current)
        setError((e as Error).message);
    } finally {
      if (mounted.current && sequence === mediaSequence.current) onBusy(false);
    }
  };
  const useSavedImage = async () => {
    if (!sourceImage || dirty || busy || imageRunActive(current)) return;
    const sequence = ++mediaSequence.current;
    mediaController.current?.abort();
    const controller = new AbortController();
    mediaController.current = controller;
    onBusy(true);
    setError("");
    setMedia(null);
    setConsent(false);
    requestId.current = null;
    try {
      if (!/^media_[0-9a-f]{32}$/.test(sourceImage.media_id))
        throw Error("已保存场景的图片引用无效，请重新关联原图并保存。");
      const row = await request<UploadedImage>(
        `/media/${encodeURIComponent(sourceImage.media_id)}`,
        undefined,
        "GET",
        controller.signal,
      );
      if (
        row.media_id !== sourceImage.media_id ||
        row.sha256 !== sourceImage.sha256 ||
        row.pixel_image_sha256 !== sourceImage.pixel_image_sha256 ||
        row.width !== sourceImage.width ||
        row.height !== sourceImage.height
      )
        throw Error(
          "已保存场景的原图校验不一致，未选为测试图片。请重新关联原图并保存。",
        );
      if (mounted.current && sequence === mediaSequence.current) {
        setMedia(row);
        setMediaName(sourceImage.name);
        setUsingScene(true);
        onSelectImage?.(row, sourceImage.name, "scene");
      }
    } catch {
      if (mounted.current && sequence === mediaSequence.current)
        setError(
          "已保存场景的原图无法读取或校验不一致。请重新关联原图并保存，或另选测试图片；没有调用模型。",
        );
    } finally {
      if (mounted.current && sequence === mediaSequence.current) onBusy(false);
    }
  };
  const start = async () => {
    if (!ready || !media || !compilation) return;
    onBusy(true);
    setError("");
    requestId.current ??= crypto.randomUUID().replaceAll("-", "");
    try {
      const row = await imageRuns.start({
        skill_id: saved.skill_id,
        expected_revision: saved.revision,
        document_hash: compilation.document_hash,
        media_id: media.media_id,
        request_id: requestId.current,
      });
      if (mounted.current) setCurrent(row);
    } catch (e) {
      if (mounted.current)
        setError(
          `未确认启动成功：${(e as Error).message} 可刷新记录确认；同一请求重试不会重复调用模型。`,
        );
    } finally {
      onBusy(false);
    }
  };
  const open = async (id: string) => {
    setError("");
    try {
      setCurrent(await imageRuns.get(id));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const refresh = async () => {
    setError("");
    try {
      setConnection(await imageRuns.connection());
      setRows(await imageRuns.list(saved.skill_id));
      if (current) setCurrent(await imageRuns.get(current.run_id));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section aria-label="真实图片验证" className="authoring-image-run">
      <header className="image-validation-heading">
        <div>
          <h2>图片验证</h2>
          <p>检查配置、选一张图片，再确认开始检测。</p>
        </div>
        <span className="image-validation-version">
          已保存 R{saved.revision}
        </span>
      </header>
      <ol className="image-validation-steps" aria-label="图片验证步骤">
        <li data-complete={configurationReady}>
          <span>1</span>配置准备
        </li>
        <li data-complete={!!media}>
          <span>2</span>测试图片
        </li>
        <li data-complete={!!current && !imageRunActive(current)}>
          <span>3</span>检测结果
        </li>
      </ol>
      <div className="image-validation-grid">
        <section className="image-validation-card" aria-label="验证配置准备">
          <header>
            <h3>1. 配置准备</h3>
            <span
              className={`image-validation-badge${configurationReady ? " is-ready" : ""}`}
            >
              {configurationReady
                ? "可测试"
                : dirty
                  ? "有未保存修改"
                  : "待检查"}
            </span>
          </header>
          <p>
            {configurationReady
              ? `将使用已保存的 R${saved.revision} 配置。`
              : dirty
                ? "先保存当前修改，再检查是否可以运行。"
                : compilation?.status === "blocked"
                  ? "当前配置还不能运行，请处理检查发现的问题。"
                  : "检查目标、来源与输出是否具备运行条件。"}
          </p>
          {dirty && (
            <p role="alert">有未保存修改，请先保存草稿，再重新编译检查。</p>
          )}
          {onPrepare ? (
            <Button
              disabled={busy || imageRunActive(current)}
              onClick={onPrepare}
            >
              {dirty
                ? "保存并检查配置"
                : configurationReady
                  ? "重新检查配置"
                  : "检查配置"}
            </Button>
          ) : !configurationReady ? (
            <p className="image-validation-hint">
              请使用上方“编译检查（不运行）”检查当前配置。
            </p>
          ) : null}
          {compilation?.status === "blocked" &&
            !!compilation.issues?.length && (
              <ul className="image-validation-problems">
                {compilation.issues.map((issue, index) => (
                  <li key={`${issue.code}-${index}`}>{issue.message}</li>
                ))}
              </ul>
            )}
          <div className="image-validation-model">
            <span>检测模型</span>
            <strong>
              {connection?.configured
                ? connection.model
                : connection
                  ? "尚未配置"
                  : "正在读取…"}
            </strong>
          </div>
          {connection && !connection.configured && (
            <p role="alert">{connection.message}</p>
          )}
          <details className="image-validation-technical">
            <summary>模型连接与保存说明</summary>
            <p>{connection?.message ?? "正在读取服务端模型配置…"}</p>
            {connection?.endpoint && <p>服务地址：{connection.endpoint}</p>}
            <p>
              使用服务端视觉模型配置。仅选择图片或检查配置不会调用视觉模型；开始检测后会保存输入、计划、原始响应和结果。不会发布、部署或启动视频任务。
            </p>
          </details>
        </section>
        <section
          className="image-validation-card image-validation-picture"
          aria-label="选择测试图片"
        >
          <header>
            <h3>2. 测试图片</h3>
            <span className="image-validation-badge">
              {media ? "已选择" : "待选择"}
            </span>
          </header>
          <p>
            {sourceImage
              ? "可直接使用已保存场景的图片，也可以另选测试图片。"
              : "选择一张图片，验证当前技能的实际识别结果。"}
          </p>
          <div className="image-validation-image-actions">
            {sourceImage && (
              <Button
                disabled={busy || dirty || imageRunActive(current)}
                onClick={() => void useSavedImage()}
              >
                使用已保存场景图片
              </Button>
            )}
            <label className="image-validation-upload">
              <UploadSimpleIcon size={17} aria-hidden="true" />
              <span>{media ? "更换测试图片" : "选择测试图片"}</span>
              <input
                type="file"
                aria-label="上传验证图片（PNG/JPEG/WebP，≤10MB、800万像素）"
                accept="image/png,image/jpeg,image/webp"
                disabled={busy || imageRunActive(current)}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void upload(file);
                }}
              />
            </label>
          </div>
          {profiles.length > 1 && !sourceScene && (
            <p className="image-validation-hint">
              有多个场景，请先明确选择运行场景，才能复用对应原图。
            </p>
          )}
          {media ? (
            <figure>
              <img
                src={mediaImageUrl(media.media_id)}
                alt={
                  usingScene
                    ? "本次选用的已保存场景图片"
                    : "本次上传并完成方向归一化的真实图片"
                }
              />
              <figcaption>
                <strong>{mediaName}</strong>
                <span>
                  {media.width}×{media.height} ·{" "}
                  {usingScene
                    ? dirty
                      ? "使用当前标注图片，无需再次上传"
                      : "沿用已保存原图，未重复上传"
                    : "图片已上传，尚未检测"}
                </span>
              </figcaption>
            </figure>
          ) : (
            <div className="image-validation-empty">
              <ImageIcon size={30} aria-hidden="true" />
              <span>尚未选择测试图片</span>
              <small>PNG、JPEG、WebP · 10MB以内 · 最大800万像素</small>
            </div>
          )}
          {binding && (
            <p className="image-validation-hint">
              区域标注绑定原图（{String(binding.width)}×{String(binding.height)}
              ），验证须使用同一原文件；换图需重新标注。
            </p>
          )}
          {wrongSceneImage && (
            <p role="alert">
              验证图片与标注原图不一致，不能开始推理。请上传标注时的同一原文件，或为新图片重新标注、保存并编译。
            </p>
          )}
          {media && onAnnotate && (
            <Button
              disabled={busy || imageRunActive(current)}
              onClick={() => onAnnotate(media, mediaName)}
            >
              {saved.document.resources.some((r) =>
                r.media_types.includes("image"),
              )
                ? "为这张图片标注场景"
                : "在这张图片上添加区域"}
            </Button>
          )}
        </section>
      </div>
      <section
        className="image-validation-card image-validation-start"
        aria-label="确认开始检测"
      >
        <div>
          <h3>3. 开始检测</h3>
          <label className="authoring-consent">
            <input
              type="checkbox"
              checked={consent}
              disabled={busy || imageRunActive(current)}
              onChange={(e) => setConsent(e.target.checked)}
            />
            确认将所选图片发送给上述模型，并在本机保存输入、计划、原始响应及结果用于验证。
          </label>
          {!ready && !imageRunActive(current) && (
            <div
              className="image-validation-prerequisites"
              role="group"
              aria-label="开始检测前置条件"
              aria-live="polite"
            >
              <p>开始检测前还需完成：</p>
              <ul>
                <RunConfigurationBlockers
                  dirty={dirty}
                  compilation={compilation}
                  disabled={busy}
                  onPrepare={onPrepare}
                  onResolveIssue={onResolveIssue}
                />
                {!media && <li>选择一张测试图片。</li>}
                {wrongSceneImage && <li>选择与区域标注一致的原图。</li>}
                {!connection?.configured && (
                  <li>
                    {connection ? "配置检测模型。" : "等待模型配置读取完成。"}
                  </li>
                )}
                {!consent && <li>勾选上方确认。</li>}
                {busy && <li>等待当前操作完成。</li>}
              </ul>
            </div>
          )}
        </div>
        <Button
          variant="primary"
          disabled={busy || !ready}
          onClick={() => void start()}
        >
          开始真实图片检测
        </Button>
      </section>
      {error && (
        <p role="alert" className="image-validation-error">
          {error}
        </p>
      )}
      {current && (
        <section
          aria-label="本次真实运行结果"
          className="image-validation-card image-validation-results"
        >
          <h3>{states[current.status]}</h3>
          {media && media.media_id !== current.media.media_id && (
            <p role="alert">
              下方是另一次运行保存的图片结果，不是当前新上传图片的结果。
            </p>
          )}
          <p>
            运行版本：草稿修订{current.revision} · {current.display_name}
            ；不随当前编辑改变。
            {current.revision !== saved.revision &&
              "这是历史修订的结果，不是当前草稿的结果。"}
          </p>
          <p>
            实际模型请求：{current.model_calls}次；已记录耗时：
            {(current.elapsed_ms / 1000).toFixed(2)}秒。运行标识：
            {current.run_id}
          </p>
          {imageRunActive(current) && (
            <p role="status">
              后台正在处理，请勿重复启动；离开页面不会自动重跑或取消模型请求。
            </p>
          )}
          {current.error && (
            <>
              <p role="alert">
                {current.error.message}（{current.error.code}）
              </p>
              <ImageFailureDetails error={current.error} />
            </>
          )}
          {current.status === "succeeded" && (
            <ImageRunOutputs record={current} />
          )}
          <details>
            <summary>查看本次快照与原始证据</summary>
            <p>
              输入图片指纹：{current.media.sha256}
              <br />
              计划指纹：{current.artifact.plan_hash}
            </p>
            <img
              src={mediaImageUrl(current.media.media_id)}
              alt="历史运行保存的实际输入图片"
            />
            <ol>
              {current.trace.map((t) => (
                <li key={t.node_id}>
                  {t.node_id} · {t.operator} · {t.status} ·{" "}
                  {t.elapsed_ms.toFixed(1)}ms
                </li>
              ))}
            </ol>
            {current.model_responses.map((response, index) => (
              <pre key={index}>{response.content}</pre>
            ))}
          </details>
        </section>
      )}
      <details className="image-validation-card image-validation-history">
        <summary>本技能真实运行记录（{rows.length}）</summary>
        <p>记录保存于服务端；查看和刷新不会重新推理。</p>
        <Button disabled={busy} onClick={() => void refresh()}>
          刷新真实运行记录
        </Button>
        <ul>
          {rows.map((row) => (
            <li key={row.run_id}>
              <Button disabled={busy} onClick={() => void open(row.run_id)}>
                {new Date(row.created_at).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                })}{" "}
                · 修订{row.revision} · {states[row.status]}
              </Button>
            </li>
          ))}
        </ul>
        {!rows.length && <p>尚无服务端真实运行记录。</p>}
      </details>
    </section>
  );
}

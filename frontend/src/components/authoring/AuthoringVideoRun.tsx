import { useEffect, useRef, useState } from "react";
import { FilmStripIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import type {
  AuthoringCompilation,
  SavedAuthoring,
} from "../../data/authoringApi";
import type { VisionConnection } from "../../data/imageRuns";
import {
  videoPreviewUrl,
  videoRunActive,
  videoRuns,
  type UploadedVideo,
  type VideoRun,
  type VideoRunSummary,
} from "../../data/videoRuns";
import { Button } from "../ui";
import { ImageFailureDetails } from "./ImageFailureDetails";
import { defaultExecutionSettings } from "./AuthoringExecutionSettings";
import { VideoRunOutputs } from "./VideoRunOutputs";
import { RunConfigurationBlockers } from "./RunConfigurationBlockers";
import "./authoring-image-run.css";
import "./authoring-video-run.css";

const states: Record<VideoRunSummary["status"], string> = {
  queued: "已接受，等待执行",
  running: "正在分析视频",
  succeeded: "视频分析完成（效果仍需人工确认）",
  failed: "执行失败",
  interrupted: "服务中断，未自动重跑",
};

function plannedSamplingTimes(sampling: VideoRun["sampling"]): string {
  const fps = sampling.source_fps;
  const indices = sampling.expected_frame_indices;
  if (
    typeof fps !== "number" ||
    !Number.isFinite(fps) ||
    fps <= 0 ||
    !Array.isArray(indices) ||
    !indices.length ||
    indices.some(
      (index) =>
        !Number.isSafeInteger(index) ||
        index < 0 ||
        !Number.isFinite(index / fps),
    )
  )
    return "历史记录未提供";
  const visible = indices
    .slice(0, 8)
    .map((index) => Number((index / fps).toFixed(3)))
    .join("、");
  const remaining = indices.length - 8;
  return `${visible}秒${remaining > 0 ? `（另${remaining}帧，详见执行证据）` : ""}`;
}

export function AuthoringVideoRun({
  saved,
  dirty,
  compilation,
  busy,
  onBusy,
  onPrepare,
  onResolveIssue,
  onAnnotate,
  initialSelection,
  onSelectionChange,
}: {
  saved: SavedAuthoring;
  dirty: boolean;
  compilation: AuthoringCompilation | null;
  busy: boolean;
  onBusy: (value: boolean) => void;
  onPrepare?: () => void;
  onResolveIssue?: (target: string) => void;
  onAnnotate?: (video: UploadedVideo, name: string) => void;
  initialSelection?: { video: UploadedVideo; name: string } | null;
  onSelectionChange?: (selection: { video: UploadedVideo; name: string } | null) => void;
}) {
  const [connection, setConnection] = useState<VisionConnection | null>(null);
  const [media, setMedia] = useState<UploadedVideo | null>(initialSelection?.video ?? null);
  const [mediaName, setMediaName] = useState(initialSelection?.name ?? "");
  const [usingScene, setUsingScene] = useState(false);
  const [consent, setConsent] = useState(false);
  const [rows, setRows] = useState<VideoRunSummary[]>([]);
  const [current, setCurrent] = useState<VideoRun | null>(null);
  const [showTest, setShowTest] = useState(true);
  const [readingResult, setReadingResult] = useState(false);
  const resultSequence = useRef(0);
  const choseTest = useRef(false);
  const [error, setError] = useState("");
  const mounted = useRef(true),
    requestId = useRef<string | null>(null);
  const mediaSequence = useRef(0),
    mediaController = useRef<AbortController | null>(null);
  const ownsBusy = useRef(false);
  const markBusy = (value: boolean) => {
    if (ownsBusy.current === value) return;
    ownsBusy.current = value;
    onBusy(value);
  };
  const profiles = saved.document.scene_profiles ?? [];
  const sourceScene = saved.document.active_scene_profile_id
    ? profiles.find(
        (entry) =>
          entry.scene_profile_id === saved.document.active_scene_profile_id,
      )
    : profiles.length === 1
      ? profiles[0]
      : undefined;
  const sourceVideo = sourceScene?.source_video;
  const settings = {
    ...defaultExecutionSettings,
    ...saved.document.execution_settings,
  };
  const configurationReady = !dirty && compilation?.status === "compiled";
  const binding = compilation?.artifact?.spec.nodes.find(
    (node) => node.op === "media.video_bound@1.0",
  )?.params;
  const wrongSceneVideo =
    !!media &&
    (binding
      ? media.sha256 !== binding.sha256 ||
        media.width !== binding.width ||
        media.height !== binding.height
      : false);
  const active = videoRunActive(current);
  const ready =
    configurationReady &&
    !!media &&
    !!connection?.configured &&
    consent &&
    !wrongSceneVideo &&
    !active;
  useEffect(() => {
    mounted.current = true;
    setMedia(initialSelection?.video ?? null);
    setMediaName(initialSelection?.name ?? "");
    setUsingScene(false);
    setConsent(false);
    setRows([]);
    setCurrent(null);
    setConnection(null);
    setError("");
    requestId.current = null;
    const controller = new AbortController();
    const sequence = ++resultSequence.current;
    choseTest.current = false;
    setShowTest(true);
    setReadingResult(true);
    Promise.allSettled([
      videoRuns.connection(controller.signal),
      videoRuns.list(saved.skill_id, controller.signal),
    ]).then(async ([model, history]) => {
      if (controller.signal.aborted) return;
      if (model.status === "fulfilled") setConnection(model.value);
      else setError("模型配置暂时无法读取，已保存的运行结果仍可查看。");
      if (history.status === "fulfilled") {
        setRows(history.value);
        const latest = history.value[0];
        if (latest && sequence === resultSequence.current) {
          try {
            const record = await videoRuns.get(
              latest.run_id,
              controller.signal,
            );
            if (
              !controller.signal.aborted &&
              sequence === resultSequence.current
            ) {
              setCurrent(record);
              if (!choseTest.current) setShowTest(false);
            }
          } catch (failure) {
            if (
              !controller.signal.aborted &&
              sequence === resultSequence.current
            )
              setError(
                `最近一次结果暂时无法读取：${(failure as Error).message} 请刷新记录；不会重新推理。`,
              );
          }
        }
      } else setError("视频运行记录暂时无法读取，请刷新记录；不会重新推理。");
      if (!controller.signal.aborted && sequence === resultSequence.current)
        setReadingResult(false);
    });
    return () => {
      mounted.current = false;
      resultSequence.current++;
      controller.abort();
      mediaSequence.current++;
      mediaController.current?.abort();
      if (ownsBusy.current) {
        ownsBusy.current = false;
        onBusy(false);
      }
    };
  }, [saved.skill_id]);
  useEffect(() => {
    requestId.current = null;
    setConsent(false);
  }, [saved.revision, compilation?.document_hash]);
  useEffect(() => {
    if (!current || !videoRunActive(current)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const row = await videoRuns.get(current.run_id, controller.signal);
        if (controller.signal.aborted) return;
        setCurrent(row);
        if (videoRunActive(row)) timer = setTimeout(poll, 1000);
        else requestId.current = null;
      } catch (failure) {
        if (!controller.signal.aborted)
          setError(
            `读取视频状态失败：${(failure as Error).message} 请刷新记录，不要重复提交推理。`,
          );
      }
    };
    timer = setTimeout(poll, 1000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [current?.run_id, current?.status, saved.skill_id]);
  useEffect(() => {
    if (!current || videoRunActive(current)) return;
    const controller = new AbortController();
    videoRuns
      .list(saved.skill_id, controller.signal)
      .then((history) => {
        if (!controller.signal.aborted) setRows(history);
      })
      .catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [current?.run_id, current?.status, saved.skill_id]);
  const upload = async (file: File) => {
    const sequence = ++mediaSequence.current;
    mediaController.current?.abort();
    const controller = new AbortController();
    mediaController.current = controller;
    markBusy(true);
    setError("");
    setConsent(false);
    setMedia(null);
    onSelectionChange?.(null);
    requestId.current = null;
    try {
      const video = await videoRuns.upload(file, controller.signal);
      if (mounted.current && sequence === mediaSequence.current) {
        setMedia(video);
        setMediaName(file.name);
        onSelectionChange?.({ video, name: file.name });
        setUsingScene(false);
      }
    } catch (failure) {
      if (mounted.current && sequence === mediaSequence.current)
        setError((failure as Error).message);
    } finally {
      if (mounted.current && sequence === mediaSequence.current)
        markBusy(false);
    }
  };
  const reuse = async () => {
    if (!sourceVideo || dirty || busy || active) return;
    const sequence = ++mediaSequence.current;
    mediaController.current?.abort();
    const controller = new AbortController();
    mediaController.current = controller;
    markBusy(true);
    setError("");
    setMedia(null);
    onSelectionChange?.(null);
    setConsent(false);
    requestId.current = null;
    try {
      if (!/^video_[a-f0-9]{32}$/.test(sourceVideo.video_id))
        throw Error("原视频引用无效。");
      const video = await videoRuns.media(
        sourceVideo.video_id,
        controller.signal,
      );
      const fields = [
        "video_id",
        "sha256",
        "width",
        "height",
        "fps",
        "frame_count",
        "duration",
        "bytes",
        "preview_frame_index",
      ] as const;
      if (fields.some((field) => video[field] !== sourceVideo[field]))
        throw Error("原视频校验不一致。");
      if (
        sourceScene?.source_image &&
        ["sha256", "pixel_image_sha256", "width", "height"].some(
          (field) =>
            video.preview_image[field as keyof typeof video.preview_image] !==
            sourceScene.source_image![
              field as keyof typeof sourceScene.source_image
            ],
        )
      )
        throw Error("视频首帧与标注原图不一致。");
      if (mounted.current && sequence === mediaSequence.current) {
        setMedia(video);
        setMediaName(sourceScene?.display_name ?? "已保存场景原视频");
        onSelectionChange?.({ video, name: sourceScene?.display_name ?? "已保存场景原视频" });
        setUsingScene(true);
      }
    } catch {
      if (mounted.current && sequence === mediaSequence.current)
        setError(
          "已保存场景的原视频无法读取或校验不一致。请重新上传并关联场景；没有调用模型。",
        );
    } finally {
      if (mounted.current && sequence === mediaSequence.current)
        markBusy(false);
    }
  };
  const start = async () => {
    if (!ready || !media || !compilation) return;
    markBusy(true);
    setError("");
    requestId.current ??= crypto.randomUUID().replaceAll("-", "");
    try {
      const run = await videoRuns.start({
        skill_id: saved.skill_id,
        expected_revision: saved.revision,
        document_hash: compilation.document_hash,
        video_id: media.video_id,
        request_id: requestId.current,
      });
      if (mounted.current) {
        resultSequence.current++;
        setReadingResult(false);
        setCurrent(run);
        setShowTest(false);
      }
    } catch (failure) {
      if (mounted.current)
        setError(
          `未确认视频启动成功：${(failure as Error).message} 请刷新记录确认；同一请求重试不会重复推理。`,
        );
    } finally {
      markBusy(false);
    }
  };
  const refresh = async () => {
    setError("");
    const sequence = ++resultSequence.current;
    setReadingResult(true);
    try {
      const [model, history] = await Promise.allSettled([
        videoRuns.connection(),
        videoRuns.list(saved.skill_id),
      ]);
      if (!mounted.current || sequence !== resultSequence.current) return;
      if (model.status === "fulfilled") setConnection(model.value);
      if (history.status === "rejected")
        throw Error("视频运行记录暂时无法读取，请稍后重试。");
      setRows(history.value);
      const id =
        current?.run_id ??
        (requestId.current
          ? `run_${requestId.current}`
          : history.value[0]?.run_id);
      if (id) {
        const record = await videoRuns.get(id);
        if (mounted.current && sequence === resultSequence.current) {
          setCurrent(record);
          if (!choseTest.current) setShowTest(false);
        }
      }
      if (model.status === "rejected")
        setError("模型配置暂时无法读取，已保存的运行结果仍可查看。");
    } catch (failure) {
      if (mounted.current && sequence === resultSequence.current)
        setError((failure as Error).message);
    } finally {
      if (mounted.current && sequence === resultSequence.current)
        setReadingResult(false);
    }
  };
  const open = async (id: string) => {
    if (active) return;
    const sequence = ++resultSequence.current;
    setReadingResult(true);
    setError("");
    try {
      const run = await videoRuns.get(id);
      if (mounted.current && sequence === resultSequence.current) {
        setCurrent(run);
        setShowTest(false);
      }
    } catch (failure) {
      if (mounted.current && sequence === resultSequence.current)
        setError((failure as Error).message);
    } finally {
      if (mounted.current && sequence === resultSequence.current)
        setReadingResult(false);
    }
  };
  return (
    <section
      className="authoring-image-run authoring-video-run"
      aria-label="真实视频验证"
    >
      <header className="image-validation-heading">
        <div>
          <h2>视频验证</h2>
          <p>上传视频，按保存的采样设置分析，查看真实结果。</p>
        </div>
        <span className="image-validation-version">
          已保存 R{saved.revision}
        </span>
      </header>
      <div className="video-validation-navigation" aria-label="视频验证操作">
        <div className="video-validation-view-buttons">
          <Button
            aria-pressed={showTest}
            disabled={busy || active}
            onClick={() => {
              choseTest.current = true;
              setShowTest(true);
            }}
          >
            新验证
          </Button>
          <Button
            aria-pressed={!showTest}
            disabled={!current && !rows.length}
            onClick={() => {
              choseTest.current = false;
              setShowTest(false);
              if (!current && rows[0]) void open(rows[0].run_id);
            }}
          >
            查看结果（{rows.length}）
          </Button>
        </div>
        <Button disabled={busy || readingResult} onClick={() => void refresh()}>
          刷新视频运行记录
        </Button>
      </div>
      {readingResult && <p role="status">正在读取已保存结果，不会重新检测…</p>}
      {error && (
        <p role="alert" className="image-validation-error">
          {error}
        </p>
      )}
      <div hidden={showTest}>
        {!!rows.length && (
          <label className="video-run-picker">
            选择视频运行记录
            <select
              aria-label="选择视频运行记录"
              disabled={active || readingResult}
              value={current?.run_id ?? ""}
              onChange={(event) =>
                event.target.value && void open(event.target.value)
              }
            >
              {!current && <option value="">选择一次已保存运行</option>}
              {current &&
                !rows.some((row) => row.run_id === current.run_id) && (
                  <option value={current.run_id}>
                    本次运行 · 修订{current.revision} · {states[current.status]}
                  </option>
                )}
              {rows.map((row) => (
                <option key={row.run_id} value={row.run_id}>
                  {new Date(row.created_at).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })}{" "}
                  · 修订{row.revision} · {states[row.status]}
                </option>
              ))}
            </select>
          </label>
        )}
        <p className="video-result-note">
          这里显示已保存的运行结果。切换记录和重新打开技能不会再次检测。
        </p>
        {current && (
          <section
            aria-label="本次真实视频运行结果"
            className="image-validation-card image-validation-results"
          >
            <h3>{states[current.status]}</h3>
            {media && current.media.video_id !== media.video_id && (
              <p role="alert">
                下方是另一次运行的视频结果，不是当前新上传视频的结果。
              </p>
            )}
            <p>
              运行版本：草稿修订{current.revision} · {current.display_name}。
              {current.revision !== saved.revision &&
                "这是历史修订的结果，不是当前草稿的结果。"}
            </p>
            <p>
              实际模型请求：{current.model_calls}次 · 已采样
              {current.sampled_timeline?.length ?? 0}帧 · 已记录耗时
              {(current.elapsed_ms / 1000).toFixed(2)}秒。
            </p>
            <details>
              <summary>采样设置</summary>
              <dl
                className="video-validation-sampling"
                aria-label="本次实际采样设置"
              >
                <div>
                  <dt>请求采样帧率</dt>
                  <dd>{current.sampling.requested_fps}帧/秒</dd>
                </div>
                <div>
                  <dt>实际采样帧率</dt>
                  <dd>
                    {typeof current.sampling.effective_sample_fps ===
                      "number" &&
                    Number.isFinite(current.sampling.effective_sample_fps)
                      ? `${Number(current.sampling.effective_sample_fps.toFixed(3))}帧/秒`
                      : "历史记录未提供"}
                  </dd>
                </div>
                <div>
                  <dt>原视频时长</dt>
                  <dd>
                    {typeof current.sampling.source_duration === "number" &&
                    Number.isFinite(current.sampling.source_duration) &&
                    current.sampling.source_duration > 0
                      ? `${Number(current.sampling.source_duration.toFixed(3))}秒`
                      : "历史记录未提供"}
                  </dd>
                </div>
                <div>
                  <dt>原视频帧率</dt>
                  <dd>
                    {typeof current.sampling.source_fps === "number" &&
                    Number.isFinite(current.sampling.source_fps) &&
                    current.sampling.source_fps > 0
                      ? `${Number(current.sampling.source_fps.toFixed(3))}帧/秒`
                      : "历史记录未提供"}
                  </dd>
                </div>
                <div>
                  <dt>本次计划采样</dt>
                  <dd>{current.sampling.expected_frames}帧</dd>
                </div>
                <div>
                  <dt>计划采样时刻</dt>
                  <dd>{plannedSamplingTimes(current.sampling)}</dd>
                </div>
              </dl>
              <p>
                时长和帧数限制都是上限，不会补帧；区域数量不影响采样帧数。
              </p>
              <p>
                采样间隔按原视频帧数取整，实际频率可能与请求值略有不同；逐帧时间以原视频时间戳为准。
              </p>
            </details>
            {active && (
              <p role="status">
                后台正在按真实视频帧执行；请勿重复启动。没有估算进度或模拟结果。
              </p>
            )}
            {current.error && (
              <>
                <p role="alert">{current.error.message}</p>
                <ImageFailureDetails error={current.error} />
                {current.status === "failed" && (
                  <p>
                    本次分析未完成，没有生成可播放的标注视频。请先处理上方失败原因，再开始新的验证。
                  </p>
                )}
              </>
            )}
            {current.status === "succeeded" && (
              <VideoRunOutputs record={current} />
            )}
            <details>
              <summary>查看采样时间与执行证据</summary>
              <p>采样时间来自原视频；推理完成不等于误检、漏检已经验收。</p>
              <ol>
                {current.sampled_timeline?.map((frame) => (
                  <li key={frame.frame_index}>
                    第{frame.frame_index}帧 · {frame.timestamp.toFixed(3)}秒
                  </li>
                ))}
              </ol>
              <ol>
                {current.trace.map((entry) => (
                  <li key={entry.node_id}>
                    {entry.operator} · {entry.status} ·{" "}
                    {entry.elapsed_ms.toFixed(1)}ms
                  </li>
                ))}
              </ol>
              <a
                href={`/api/authoring/video-runs/${encodeURIComponent(current.run_id)}`}
                download="video-run.json"
              >
                下载完整运行记录
              </a>
            </details>
          </section>
        )}
        {!current && !readingResult && (
          <p>尚无视频运行结果，请先选择视频并开始验证。</p>
        )}
      </div>
      <div hidden={!showTest}>
        <div className="image-validation-grid">
          <section
            className="image-validation-card"
            aria-label="视频验证配置准备"
          >
            <header>
              <h3>配置准备</h3>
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
                ? `将使用已保存的R${saved.revision}配置。`
                : "可以先上传视频并标注场景，再保存、检查配置。"}
            </p>
            {onPrepare && (
              <Button disabled={busy || active} onClick={onPrepare}>
                {dirty
                  ? "保存并检查配置"
                  : configurationReady
                    ? "重新检查配置"
                    : "检查配置"}
              </Button>
            )}
            {compilation?.status === "blocked" && (
              <ul className="image-validation-problems">
                {compilation.issues.map((issue, index) => (
                  <li key={`${issue.code}:${index}`}>{issue.message}</li>
                ))}
              </ul>
            )}
            <dl className="video-validation-sampling">
              <div>
                <dt>请求每秒分析</dt>
                <dd>{settings.sample_fps}帧</dd>
              </div>
              <div>
                <dt>处理时长上限</dt>
                <dd>{settings.max_video_seconds}秒</dd>
              </div>
              <div>
                <dt>采样帧数上限</dt>
                <dd>{settings.max_frames}帧</dd>
              </div>
              <div>
                <dt>推理长边</dt>
                <dd>{settings.max_side}像素</dd>
              </div>
            </dl>
            <p>需要调整时，请到运行设置修改；采样上限不会被默默忽略。</p>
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
              <summary>模型与保存说明</summary>
              <p>{connection?.message ?? "正在读取模型配置…"}</p>
              {connection?.endpoint && <p>服务地址：{connection.endpoint}</p>}
              <p>
                上传和检查不会调用视觉模型。开始分析后，后台保存视频输入、采样时间、计划、原始响应和结果；离开页面不会重新推理。
              </p>
            </details>
          </section>
          <section
            className="image-validation-card image-validation-picture"
            aria-label="选择测试视频"
          >
            <header>
              <h3>测试视频</h3>
              <span className="image-validation-badge">
                {media ? "已选择" : "待选择"}
              </span>
            </header>
            <div className="image-validation-image-actions">
              {sourceVideo && (
                <Button
                  disabled={busy || dirty || active}
                  onClick={() => void reuse()}
                >
                  使用已保存场景视频
                </Button>
              )}
              <label className="image-validation-upload">
                <UploadSimpleIcon size={17} aria-hidden="true" />
                <span>{media ? "更换测试视频" : "选择测试视频"}</span>
                <input
                  type="file"
                  aria-label="上传验证视频（MP4/MOV/AVI/WebM，≤100MB）"
                  accept="video/mp4,video/quicktime,video/x-msvideo,video/webm,.mp4,.mov,.avi,.webm"
                  disabled={busy || active}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void upload(file);
                    event.target.value = "";
                  }}
                />
              </label>
            </div>
            {profiles.length > 1 && !sourceScene && (
              <p className="image-validation-hint">
                有多个标注场景，请先明确选择运行场景，再复用对应原视频。
              </p>
            )}
            {media ? (
              <figure>
                <img
                  src={videoPreviewUrl(media.video_id)}
                  alt="本次上传视频的真实首帧预览（尚未检测）"
                />
                <figcaption>
                  <strong>{mediaName}</strong>
                  <span>
                    {media.width}×{media.height} · {media.duration.toFixed(2)}秒
                    · 原帧率{media.fps.toFixed(2)}帧/秒
                  </span>
                  <span>
                    {usingScene
                      ? "沿用已保存原视频，未重复上传"
                      : "首帧预览，尚未调用模型"}
                  </span>
                </figcaption>
              </figure>
            ) : (
              <div className="image-validation-empty">
                <FilmStripIcon size={32} aria-hidden="true" />
                <span>尚未选择测试视频</span>
                <small>MP4、MOV、AVI、WebM · 最大100MB</small>
              </div>
            )}
            {onAnnotate && (
              <div className="video-validation-annotation">
                <p>
                  {binding
                    ? "检测规则使用了区域或方向，须在同一视频首帧完成标注。"
                    : "需要限定区域或方向时，可在视频首帧绘制，并关联检测条件；未被规则使用的标注不影响检测。"}
                  当前标注适用于固定视角；镜头移动或切换后需重新确认区域，不会自动跟随镜头。
                </p>
                {onAnnotate && (
                  <Button
                    disabled={!media || busy || active}
                    onClick={() => media && onAnnotate(media, mediaName)}
                  >
                    为此视频标注场景
                  </Button>
                )}
              </div>
            )}
            {wrongSceneVideo && (
              <p role="alert">
                测试视频与标注原视频不一致，不能开始推理。请选择原视频，或为新视频重新标注、保存并检查。
              </p>
            )}
          </section>
        </div>
        <section
          className="image-validation-card image-validation-start"
          aria-label="确认开始视频分析"
        >
          <div>
            <h3>开始视频分析</h3>
            <label className="authoring-consent">
              <input
                type="checkbox"
                checked={consent}
                disabled={busy || active}
                onChange={(event) => setConsent(event.target.checked)}
              />
              确认将所选视频的采样画面发送给上述模型，并在本机保存输入、计划、原始响应及结果用于验证。
            </label>
            {!ready && !active && (
              <div
                className="image-validation-prerequisites"
                role="group"
                aria-label="开始检测前置条件"
                aria-live="polite"
              >
                <p>开始前还需完成：</p>
                <ul>
                  <RunConfigurationBlockers
                    dirty={dirty}
                    compilation={compilation}
                    disabled={busy}
                    onPrepare={onPrepare}
                    onResolveIssue={onResolveIssue}
                  />
                  {!media && <li>选择测试视频。</li>}
                  {wrongSceneVideo && (
                    <li>选择与标注一致的原视频，或重新标注。</li>
                  )}
                  {!connection?.configured && (
                    <li>
                      {connection ? "配置视觉模型。" : "等待模型配置读取完成。"}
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
            开始真实视频分析
          </Button>
        </section>
      </div>
    </section>
  );
}

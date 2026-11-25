import { useEffect, useState } from "react";
import { Button } from "../ui";
import { ImageFailureDetails } from "./ImageFailureDetails";
import { VideoRunOutputs } from "./VideoRunOutputs";
import { videoPreviewUrl, type VideoRun } from "../../data/videoRuns";
import {
  beijingTime,
  runtimeManagement,
  runtimeStates,
} from "../../data/runtimeManagement";
import "./authoring-video-run.css";

/** Read immutable video journals; visiting this page never starts inference. */
export function RuntimeVideoRunDetail({
  runId,
  navigate,
}: {
  runId: string;
  navigate: (url: string) => void;
}) {
  const [record, setRecord] = useState<VideoRun | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [skill, setSkill] = useState<
    "checking" | "available" | "missing" | "unknown"
  >("checking");
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError("");
    setRecord(null);
    setSkill("checking");
    runtimeManagement
      .videoRun(runId, abort.signal)
      .then(async (row) => {
        if (abort.signal.aborted) return;
        setRecord(row);
        try {
          const exists = await runtimeManagement.savedSkillExists(
            row.skill_id,
            abort.signal,
          );
          if (!abort.signal.aborted) setSkill(exists ? "available" : "missing");
        } catch {
          if (!abort.signal.aborted) setSkill("unknown");
        }
      })
      .catch((e: Error) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [runId, retry]);
  return (
    <section
      aria-label="真实视频运行详情"
      className="authoring-image-run authoring-video-run"
    >
      <div className="authoring-actions">
        <Button onClick={() => navigate("/runs?media=video")}>
          返回运行记录
        </Button>
        <Button disabled={loading} onClick={() => setRetry((n) => n + 1)}>
          刷新运行详情
        </Button>
        {record && skill === "available" && (
          <Button onClick={() => navigate(`/skills/${record.skill_id}/editor`)}>
            打开当前技能
          </Button>
        )}
      </div>
      {loading && <p role="status">正在读取已保存视频运行…</p>}
      {error && <p role="alert">{error} 不会替换为图片记录或重新推理。</p>}
      {record && (
        <>
          <h2>{record.display_name}</h2>
          <p>
            视频 · {runtimeStates[record.status]} · 草稿修订{record.revision} ·{" "}
            {beijingTime(record.created_at)}
          </p>
          <p>
            运行标识：{record.run_id}
            。这是本次运行保存的快照，不随当前技能修改而改变。
          </p>
          <p>
            实际模型请求：{record.model_calls}次；已采样
            {record.sampled_timeline.length}帧；执行耗时：
            {(record.elapsed_ms / 1000).toFixed(2)}秒；模型：
            {record.model.model ?? "未记录"}。
          </p>
          <p>
            原视频：{record.media.duration.toFixed(3)}秒 · {record.media.width}×
            {record.media.height} · {record.media.fps.toFixed(3)}
            帧/秒；请求采样：{record.sampling.requested_fps}帧/秒；实际采样：
            {record.sampling.effective_sample_fps?.toFixed(3) ??
              "历史记录未提供"}
            帧/秒。
          </p>
          {skill === "missing" && (
            <p>对应技能当前不存在；已保存的视频运行、输入和证据仍保留。</p>
          )}
          {skill === "unknown" && (
            <p>当前技能状态暂时无法确认；已保存的历史结果不受影响。</p>
          )}
          {["running", "queued"].includes(record.status) && (
            <p role="status">
              后台任务尚未结束。点击刷新查看状态；此页面不会启动、恢复或重复推理。
            </p>
          )}
          {record.error && (
            <>
              <p role="alert">
                {record.error.message}（{record.error.code}）
              </p>
              <ImageFailureDetails error={record.error} />
              {record.status === "failed" && (
                <p>
                  本次分析未完成，没有生成可播放的标注视频。请先处理上方失败原因，再开始新的验证。
                </p>
              )}
            </>
          )}
          {record.status === "succeeded" && (
            <section
              aria-label="保存的视频业务结果"
              className="image-validation-results"
            >
              <p>
                标注视频展示实际采样帧，帧间情况未检测；各帧目标记录不能相加为去除跨帧重复后的数量。执行完成不等于效果已验收。
              </p>
              <VideoRunOutputs record={record} />
            </section>
          )}
          <details>
            <summary>查看视频输入、采样时间与原始响应</summary>
            <p>
              输入指纹：{record.media.sha256}；计划指纹：
              {record.artifact.plan_hash}。时间来自原视频，不是请求完成时间。
            </p>
            <img
              src={videoPreviewUrl(record.media.video_id)}
              alt="历史运行保存的实际视频首帧"
            />
            <a
              href={`/api/authoring/video-media/${encodeURIComponent(record.media.video_id)}/video`}
              download="input-video"
            >
              下载原始视频（播放能力取决于原始编码）
            </a>
            <ol>
              {record.sampled_timeline.map((frame) => (
                <li key={frame.frame_index}>
                  第{frame.frame_index}帧 · {frame.timestamp.toFixed(3)}秒
                </li>
              ))}
            </ol>
            <ol>
              {record.trace.map((step) => (
                <li key={step.node_id}>
                  {step.node_id} · {step.operator} · {step.status} ·{" "}
                  {step.elapsed_ms.toFixed(1)}ms
                  {step.error ? ` · ${step.error}` : ""}
                </li>
              ))}
            </ol>
            {record.model_responses.map((response, i) => (
              <pre key={i}>{response.content}</pre>
            ))}
            <a
              href={`/api/authoring/video-runs/${encodeURIComponent(record.run_id)}`}
              download="video-run.json"
            >
              下载完整运行记录
            </a>
          </details>
        </>
      )}
    </section>
  );
}

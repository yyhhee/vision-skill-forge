import { useEffect, useState } from "react";
import { Button } from "../ui";
import { ImageFailureDetails } from "./ImageFailureDetails";
import {
  mediaImageUrl,
  type ImageRun,
} from "../../data/imageRuns";
import {
  beijingTime,
  runtimeManagement,
  runtimeStates,
} from "../../data/runtimeManagement";
import { ImageRunOutputs } from "./ImageRunOutputs";

export function RuntimeRunDetail({
  runId,
  navigate,
}: {
  runId: string;
  navigate: (url: string) => void;
}) {
  const [record, setRecord] = useState<ImageRun | null>(null);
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
      .run(runId, abort.signal)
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
    <section aria-label="真实运行详情" className="authoring-image-run">
      <div className="authoring-actions">
        <Button onClick={() => navigate("/runs")}>返回运行记录</Button>
        <Button disabled={loading} onClick={() => setRetry((n) => n + 1)}>
          刷新运行详情
        </Button>
        {record && skill === "available" && (
          <Button onClick={() => navigate(`/skills/${record.skill_id}/editor`)}>
            打开当前技能
          </Button>
        )}
      </div>
      {loading && <p role="status">正在读取已保存运行…</p>}
      {error && <p role="alert">{error} 不会替换为其它记录或重新推理。</p>}
      {record && (
        <>
          <h2>{record.display_name}</h2>
          <p>
            {runtimeStates[record.status]} · 草稿修订{record.revision} ·{" "}
            {beijingTime(record.created_at)}
          </p>
          <p>
            运行标识：{record.run_id}
            。这是本次运行保存的快照，不随当前技能修改而改变。
          </p>
          <p>
            实际模型请求：{record.model_calls}次；执行耗时：
            {(record.elapsed_ms / 1000).toFixed(2)}秒；模型：
            {record.model.model ?? "未记录"}。
          </p>
          {skill === "missing" && (
            <p>对应技能当前不存在；已保存的运行、输入和证据仍保留。</p>
          )}
          {skill === "unknown" && (
            <p>当前技能状态暂时无法确认；已保存的历史结果不受影响。</p>
          )}
          {(record.status === "running" || record.status === "queued") && (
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
            </>
          )}
          {record.status === "succeeded" && (
            <ImageRunOutputs record={record} />
          )}
          <details>
            <summary>查看运行输入、执行步骤与原始响应</summary>
            <p>
              输入指纹：{record.media.sha256}；计划指纹：
              {record.artifact.plan_hash}
            </p>
            <img
              src={mediaImageUrl(record.media.media_id)}
              alt="历史运行保存的实际输入图片"
            />
            <ol>
              {record.trace.map((t) => (
                <li key={t.node_id}>
                  {t.node_id} · {t.operator} · {t.status} ·{" "}
                  {t.elapsed_ms.toFixed(1)}ms{t.error ? ` · ${t.error}` : ""}
                </li>
              ))}
            </ol>
            {record.model_responses.map((r, i) => (
              <pre key={i}>{r.content}</pre>
            ))}
          </details>
        </>
      )}
    </section>
  );
}

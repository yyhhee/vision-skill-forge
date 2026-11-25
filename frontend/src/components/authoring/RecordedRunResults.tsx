import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  processEvidence,
  recordedProcessMedia,
  type ProcessEvidence,
  type ProcessStage,
} from "../../data/processEvidence";
import { Button } from "../ui";
import { RuntimeResultTable } from "./RuntimeResultTable";
import type { AuthoringTime } from "../../data/authoringApi";
import "./recorded-process-evidence.css";

const stageKinds: Record<ProcessStage["stage_type"], string> = {
  condition: "条件步骤",
  predicate: "条件判断",
  branch: "分支判断",
  pattern: "分支编排",
  final: "最终判定",
};

function timeRequirement(
  time: AuthoringTime | null | undefined,
): string | null {
  if (!time || time.mode === "immediate") return null;
  const identities: Record<string, string> = {
    global: "当前画面整体",
    object: "同一个目标",
    track: "同一条轨迹",
    region: "同一块区域",
    pair: "同一对目标",
    source: "同一来源",
  };
  const scope = identities[time.identity_scope ?? ""] ?? "按保存的对象范围";
  const numeric = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? value
      : null;
  const duration = numeric(time.duration_seconds),
    window = numeric(time.observation_window_seconds);
  const ratio = numeric(time.required_ratio);
  let requirement: string;
  if (time.mode === "continuous" && duration !== null)
    requirement = `${scope}连续满足${duration}秒`;
  else if (time.mode === "cumulative" && duration !== null && window !== null)
    requirement = `${scope}在${window}秒内累计满足${duration}秒`;
  else if (
    time.mode === "ratio" &&
    window !== null &&
    ratio !== null &&
    ratio <= 1
  )
    requirement = `${scope}在${window}秒内至少${Number((ratio * 100).toFixed(3))}%的时间满足`;
  else return "该步骤的时间要求未完整记录";
  const gap = numeric(time.allowed_gap_seconds);
  return requirement + (gap ? `，允许短暂中断${gap}秒` : "");
}

function ProcessEvidenceViewer({
  runId,
  mediaKind,
  selectedStageId,
  onSelect,
}: {
  runId: string;
  mediaKind: "image" | "video";
  selectedStageId: string;
  onSelect: (value: string) => void;
}) {
  const [manifest, setManifest] = useState<ProcessEvidence | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [renderError, setRenderError] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [rendering, setRendering] = useState(false);
  const [retry, setRetry] = useState(0);
  const alive = useRef(false);
  const renderController = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    alive.current = true;
    setLoading(true);
    setManifest(null);
    setError("");
    setRenderError("");
    setMediaError("");
    setRendering(false);
    processEvidence
      .get(mediaKind, runId, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setManifest(value);
      })
      .catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      alive.current = false;
      controller.abort();
      renderController.current?.abort();
    };
  }, [runId, mediaKind, retry]);
  const selected =
    manifest?.stages.find((stage) => stage.stage_id === selectedStageId) ??
    manifest?.stages[0];
  const render = selected
    ? recordedProcessMedia(mediaKind, runId, selected.stage_id, selected.render)
    : null;
  const generate = async () => {
    if (!selected || rendering || !selected.renderable) return;
    const stageId = selected.stage_id;
    const controller = new AbortController();
    renderController.current = controller;
    setRendering(true);
    setRenderError("");
    setMediaError("");
    try {
      const value = await processEvidence.render(
        mediaKind,
        runId,
        stageId,
        controller.signal,
      );
      if (!recordedProcessMedia(mediaKind, runId, stageId, value))
        throw Error("步骤标注响应无法确认，未采用；请重新读取识别过程。");
      if (alive.current && !controller.signal.aborted)
        setManifest(
          (current) =>
            current && {
              ...current,
              stages: current.stages.map((stage) =>
                stage.stage_id === stageId
                  ? { ...stage, render: value }
                  : stage,
              ),
            },
        );
    } catch (failure) {
      if (alive.current && !controller.signal.aborted)
        setRenderError((failure as Error).message);
    } finally {
      if (alive.current && !controller.signal.aborted) setRendering(false);
    }
  };
  return (
    <section
      className="recorded-process-evidence"
      aria-label="已保存的识别过程"
    >
      <p className="recorded-process-note">
        这里显示本次运行保存的步骤证据，不代表最终事件或告警。查看不会重新检测。
      </p>
      {loading && <p role="status">正在读取识别过程…</p>}
      {error && (
        <div role="alert">
          <p>识别过程暂时无法读取：{error}</p>
          <Button onClick={() => setRetry((value) => value + 1)}>
            重新读取识别过程
          </Button>
        </div>
      )}
      {!loading && !error && manifest && (
        <>
          {manifest.status === "partial" && manifest.message && (
            <p>{manifest.message}</p>
          )}
          {manifest.status === "unavailable" && (
            <p>
              此记录未保存识别过程；可查看最终判断，需要过程证据时重新验证。
            </p>
          )}
          {!!manifest.stages.length && selected && (
            <>
              <label className="recorded-process-picker">
                选择识别步骤
                <select
                  aria-label="选择识别步骤"
                  value={selected.stage_id}
                  disabled={rendering}
                  onChange={(event) => {
                    onSelect(event.target.value);
                    setRenderError("");
                    setMediaError("");
                  }}
                >
                  {manifest.stages.map((stage) => (
                    <option key={stage.stage_id} value={stage.stage_id}>
                      {stage.name} · {stageKinds[stage.stage_type]}
                    </option>
                  ))}
                </select>
              </label>
              <article aria-label={`${selected.name}的过程证据`}>
                <h3>{selected.name}</h3>
                {selected.role === "support" && (
                  <p className="recorded-process-note">
                    准备步骤：为后续判断提供输入。
                  </p>
                )}
                <p>{selected.summary}</p>
                {timeRequirement(selected.time) && (
                  <p>本步骤要求：{timeRequirement(selected.time)}。</p>
                )}
                {timeRequirement(selected.branch_time) &&
                  selected.stage_type !== "branch" && (
                    <p>
                      所在分支要求：{timeRequirement(selected.branch_time)}
                      。单帧满足不等于已经产生事件。
                    </p>
                  )}
                {selected.message && <p>{selected.message}</p>}
                {!selected.items_complete && selected.items.length > 0 && (
                  <p className="recorded-process-note">
                    当前展示{selected.items.length}条预览记录，本步骤共
                    {selected.record_count}条；预览可能省略部分记录或轨迹历史。
                  </p>
                )}
                {render ? (
                  <div className="recorded-process-media">
                    {render.artifact_kind === "video" ? (
                      <video
                        key={`${runId}:${selected.stage_id}:${render.artifact_sha256}`}
                        aria-label={`${selected.name}的过程标注视频`}
                        controls
                        playsInline
                        preload="metadata"
                        poster={render.poster_url ?? undefined}
                        onError={() =>
                          setMediaError(
                            "步骤标注暂时无法播放，可下载查看或重新读取；无需重新检测。",
                          )
                        }
                      >
                        <source src={render.artifact_url} type="video/mp4" />
                        浏览器不能播放此步骤标注。
                      </video>
                    ) : (
                      <img
                        src={render.artifact_url}
                        alt={`${selected.name}的过程标注图片`}
                        onError={() =>
                          setMediaError(
                            "步骤标注图片暂时无法读取，请重新读取识别过程。",
                          )
                        }
                      />
                    )}
                    <a href={render.artifact_url} download>
                      下载本步骤标注
                    </a>
                    {render.artifact_kind === "video" && (
                      <p className="recorded-process-note">
                        仅播放本次实际采样帧。
                      </p>
                    )}
                  </div>
                ) : selected.renderable && selected.status === "recorded" ? (
                  <Button disabled={rendering} onClick={() => void generate()}>
                    {rendering
                      ? "正在生成本步骤标注…"
                      : "生成本步骤标注（不重新检测）"}
                  </Button>
                ) : null}
                {renderError && (
                  <p role="alert">{renderError} 不会自动重试。</p>
                )}
                {mediaError && <p role="alert">{mediaError}</p>}
                {(renderError || mediaError) && (
                  <Button onClick={() => setRetry((value) => value + 1)}>
                    重新读取识别过程
                  </Button>
                )}
                {selected.status === "recorded" &&
                  selected.items_complete &&
                  selected.items.length === 0 && (
                    <p>
                      本步骤没有
                      {selected.result_kind === "events" ? "事件" : "可列出的"}
                      记录（0条）；其它步骤的结果独立显示。
                    </p>
                  )}
                {selected.items.length > 0 &&
                  (render &&
                  ["entities", "tracks"].includes(selected.result_kind) ? (
                    <details>
                      <summary>
                        查看本步骤记录（{selected.items.length}条预览）
                      </summary>
                      <RuntimeResultTable
                        result={{
                          name: selected.items_complete
                            ? selected.name
                            : `${selected.name}（预览）`,
                          result_kind: selected.result_kind,
                          items: selected.items,
                        }}
                        mediaKind={mediaKind}
                      />
                    </details>
                  ) : (
                    <RuntimeResultTable
                      result={{
                        name: selected.items_complete
                          ? selected.name
                          : `${selected.name}（预览）`,
                        result_kind: selected.result_kind,
                        items: selected.items,
                      }}
                      mediaKind={mediaKind}
                    />
                  ))}
                <details>
                  <summary>高级步骤信息与已保存预览</summary>
                  <p>
                    来源：{selected.source_ref}；内容类型：{selected.value_type}
                    。
                  </p>
                  <pre>{JSON.stringify(selected.items, null, 2)}</pre>
                </details>
              </article>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** Switching views unmounts its media; opening process evidence only issues GET. */
function RecordedRunResultViews({
  runId,
  mediaKind,
  children,
}: {
  runId: string;
  mediaKind: "image" | "video";
  children: ReactNode;
}) {
  const [view, setView] = useState<"final" | "process">("final");
  const [selectedStageId, setSelectedStageId] = useState("");
  return (
    <section className="recorded-run-results" aria-label="最终判断与识别过程">
      <div
        className="recorded-result-views"
        role="group"
        aria-label="查看最终判断或识别过程"
      >
        <Button
          aria-pressed={view === "final"}
          onClick={() => setView("final")}
        >
          最终判断
        </Button>
        <Button
          aria-pressed={view === "process"}
          onClick={() => setView("process")}
        >
          识别过程
        </Button>
      </div>
      {view === "final" ? (
        children
      ) : (
        <ProcessEvidenceViewer
          runId={runId}
          mediaKind={mediaKind}
          selectedStageId={selectedStageId}
          onSelect={setSelectedStageId}
        />
      )}
    </section>
  );
}

export function RecordedRunResults(props: {
  runId: string;
  mediaKind: "image" | "video";
  children: ReactNode;
}) {
  return (
    <RecordedRunResultViews
      key={`${props.mediaKind}:${props.runId}`}
      {...props}
    />
  );
}

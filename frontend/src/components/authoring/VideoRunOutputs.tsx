import { useState } from "react";
import {
  videoArtifactUrl,
  videoPosterUrl,
  type VideoRun,
} from "../../data/videoRuns";
import { RuntimeResultTable } from "./RuntimeResultTable";
import { RecordedRunResults } from "./RecordedRunResults";

/** Only displays recorded artifacts. Hidden overview outputs remain inspectable. */
export function VideoRunOutputs({ record }: { record: VideoRun }) {
  const [failedMedia, setFailedMedia] = useState<string[]>([]);
  const main = record.results.filter((output) => output.show_in_overview);
  const other = record.results.filter((output) => !output.show_in_overview);
  const outputCard = (output: VideoRun["results"][number]) => (
    <article key={output.key}>
      <h3>{output.name}</h3>
      {output.annotation_note && (
        <p className="video-result-note">{output.annotation_note}</p>
      )}
      {output.result_kind === "entities" && (
        <p>
          各采样帧共有{output.items.length}
          条目标记录，不代表去除跨帧重复后的目标数量。
          {!output.items.length &&
            "当前业务输出没有目标记录，可切换识别过程查看检测和筛选。"}
        </p>
      )}
      {output.render_node_id && output.artifact_kind === "video" ? (
        <>
          <video
            key={`${record.run_id}:${output.render_node_id}`}
            aria-label={`${output.name}的真实采样标注视频`}
            controls
            playsInline
            preload="metadata"
            poster={videoPosterUrl(record.run_id, output.render_node_id)}
            onError={() =>
              setFailedMedia((keys) => [
                ...new Set([...keys, `${record.run_id}:${output.key}`]),
              ])
            }
          >
            <source
              src={videoArtifactUrl(record.run_id, output.render_node_id)}
              type="video/mp4"
            />
            浏览器不能播放此结果，请下载后查看。
          </video>
          {failedMedia.includes(`${record.run_id}:${output.key}`) && (
            <p role="alert">
              标注视频暂时无法播放。请下载查看，或刷新结果；无需重新检测。
            </p>
          )}
          <a
            href={videoArtifactUrl(record.run_id, output.render_node_id)}
            download={`${output.name}.mp4`}
          >
            下载标注视频
          </a>
          <p className="video-result-note">
            视频由实际分析的采样帧组成；未检测的帧不在结果中播放。
          </p>
        </>
      ) : output.render_node_id && output.artifact_kind === "image" ? (
        <img
          src={videoArtifactUrl(record.run_id, output.render_node_id)}
          alt={`${output.name}的真实业务标注`}
          onError={() =>
            setFailedMedia((keys) => [
              ...new Set([...keys, `${record.run_id}:${output.key}`]),
            ])
          }
        />
      ) : (
        <p className="video-result-note">
          此输出保存了结果记录，没有可播放的标注视频。
        </p>
      )}
      {output.artifact_kind === "image" &&
        failedMedia.includes(`${record.run_id}:${output.key}`) && (
          <p role="alert">
            标注图片暂时无法读取，已保存的结果记录仍可查看；无需重新检测。
          </p>
        )}
      {output.result_kind === "entities" && output.render_node_id ? (
        <details
          open={
            failedMedia.includes(`${record.run_id}:${output.key}`) || undefined
          }
        >
          <summary>查看目标明细</summary>
          <RuntimeResultTable
            result={output}
            completed={record.status === "succeeded"}
          />
        </details>
      ) : (
        <RuntimeResultTable
          result={output}
          completed={record.status === "succeeded"}
        />
      )}
      <details>
        <summary>高级证据（原始结果JSON）</summary>
        <pre>{JSON.stringify(output.items, null, 2)}</pre>
      </details>
    </article>
  );
  return (
    <RecordedRunResults
      key={record.run_id}
      runId={record.run_id}
      mediaKind="video"
    >
      <div className="video-recorded-outputs">
        {!record.results.length && (
          <p>本次未保存业务结果或标注视频；不会补造检测框。</p>
        )}
        {main.map(outputCard)}
        {!!other.length && (
          <details className="video-other-outputs" open={!main.length}>
            <summary>其他已保存输出（{other.length}）</summary>
            <p>这些输出未设为概览展示，仍可在这里查看原始保存结果。</p>
            {other.map(outputCard)}
          </details>
        )}
      </div>
    </RecordedRunResults>
  );
}

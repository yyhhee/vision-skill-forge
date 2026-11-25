import { annotatedImageUrl, type ImageRun } from "../../data/imageRuns";
import { RecordedRunResults } from "./RecordedRunResults";
import { RuntimeResultTable } from "./RuntimeResultTable";
import { useState } from "react";

/** Editor and history use the same immutable final-output cards and process view. */
export function ImageRunOutputs({ record }: { record: ImageRun }) {
  const [failedMedia, setFailedMedia] = useState<string[]>([]);
  const main = record.results.filter((output) => output.show_in_overview);
  const other = record.results.filter((output) => !output.show_in_overview);
  const outputCard = (output: ImageRun["results"][number]) => (
    <article key={output.key}>
      <h3>{output.name}</h3>
      {output.annotation_note && <p>{output.annotation_note}</p>}
      {output.result_kind === "entities" && (
        <p>
          本次输出{output.items.length}条目标记录。
          {!output.items.length &&
            "当前业务输出没有目标记录，可切换识别过程查看检测和筛选。"}
        </p>
      )}
      {output.render_node_id ? (
        <img
          src={annotatedImageUrl(record.run_id, output.render_node_id)}
          alt={`${output.name}的真实业务输出标注`}
          onError={() =>
            setFailedMedia((keys) => [
              ...new Set([...keys, `${record.run_id}:${output.key}`]),
            ])
          }
        />
      ) : (
        <p>此输出没有保存标注图片，以下为已保存的结果记录。</p>
      )}
      {failedMedia.includes(`${record.run_id}:${output.key}`) && (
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
            mediaKind="image"
            completed={record.status === "succeeded"}
          />
        </details>
      ) : (
        <RuntimeResultTable
          result={output}
          mediaKind="image"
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
      mediaKind="image"
    >
      <section aria-label="保存的业务结果">
        <p>
          执行完成不等于效果已验收。不同类别可能对应同一实物，不应将各类数量相加为唯一目标总数。
        </p>
        {!record.results.length && <p>本次未保存业务结果；不会补造检测框。</p>}
        {main.map(outputCard)}
        {!!other.length && (
          <details className="video-other-outputs" open={!main.length}>
            <summary>其他已保存输出（{other.length}）</summary>
            <p>这些输出未设为概览展示，仍可在这里查看已保存结果。</p>
            {other.map(outputCard)}
          </details>
        )}
      </section>
    </RecordedRunResults>
  );
}

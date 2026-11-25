import type { AuthoringCompilation } from "../../data/authoringApi";

export function AuthoringCompileReport({
  report,
  stale,
}: {
  report: AuthoringCompilation;
  stale: boolean;
}) {
  return (
    <section aria-label="原子编译检查结果" className="authoring-compile">
      <h3>
        {stale
          ? "配置已改变，请重新编译检查"
          : report.status === "compiled"
            ? "原子计划编译通过 · 尚未运行"
            : "编译已阻断 · 草稿仍保留"}
      </h3>
      <p>检查不会运行检测；修改后先保存，再验证实际效果。</p>
      {!stale &&
        report.issues.map((issue, index) => (
          <p key={`${issue.code}:${index}`} role="alert">
            {issue.message}
            <br />
            <small>{issue.action}</small>
          </p>
        ))}
      {!stale && report.artifact && (
        <>
          <p>实际模型调用：0 次。</p>
        </>
      )}
      <details>
        <summary>检查说明与执行计划</summary>
        <p>{report.boundary}</p>
        <p>
          {report.supported_features?.length
            ? `本次编译器接入：${report.supported_features.join("、")}，以及画面级逻辑组合。`
            : "请以本次编译检查的具体问题为准。"}
          具体能力、参数、时间和媒体以本次检查为准。区域或方向须绑定本次使用的原始图片或视频。
        </p>
        {!stale && report.artifact && (
          <>
            <p>
              计划内检测节点：
              {
                report.artifact.spec.nodes.filter((n) =>
                  n.op.startsWith("rex.ground@"),
                ).length
              }{" "}
              个；每帧合并多类别请求，实例去重后再筛选。启用切片时，每张切片会分别请求模型。
            </p>
            <p>
              AND／OR
              只组合参与判断的条件；准备步骤仅提供输入。主体归属、计时对象和发生顺序均须显式配置，不由连线位置或名称猜测。
            </p>
            <details>
              <summary>查看原子步骤与输出映射</summary>
              <ol>
                {report.artifact.spec.nodes.map((n) => (
                  <li key={n.id}>
                    <code>
                      {n.id} · {n.op}
                    </code>
                    <pre>
                      {JSON.stringify(
                        { inputs: n.inputs, params: n.params },
                        null,
                        2,
                      )}
                    </pre>
                  </li>
                ))}
              </ol>
              <ul>
                {report.artifact.output_bindings.map((r) => (
                  <li key={r.key}>
                    {r.name} → {r.node_id}（{r.result_kind}）
                  </li>
                ))}
              </ul>
              <p>
                编译器：{report.compiler_version}
                <br />
                当前输入指纹：<code>{report.document_hash}</code>
                <br />
                计划指纹：<code>{report.artifact.plan_hash}</code>
              </p>
            </details>
          </>
        )}
      </details>
    </section>
  );
}

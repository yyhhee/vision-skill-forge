import { useEffect, useState } from "react";
import { AppShell } from "../AppShell";
import { Button } from "../ui";
import {
  runtimeManagement,
  runtimeStates,
  beijingTime,
  type RuntimeCatalog,
  type RuntimeMediaKind,
  type RuntimeRunSummary,
} from "../../data/runtimeManagement";
import { RuntimeRunDetail } from "./RuntimeRunDetail";
import { RuntimeVideoRunDetail } from "./RuntimeVideoRunDetail";
import "../../styles/authoring.css";
import "./runtime-management.css";

type Kind = "models" | "capabilities" | "runs";
const titles: Record<Kind, string> = {
  models: "模型服务",
  capabilities: "可用能力",
  runs: "运行记录",
};
export function RuntimeManagement({
  kind,
  navigate,
  runId,
}: {
  kind: Kind;
  navigate: (url: string) => void;
  runId?: string;
}) {
  const [models, setModels] = useState<Awaited<
    ReturnType<typeof runtimeManagement.models>
  > | null>(null);
  const [catalog, setCatalog] = useState<RuntimeCatalog | null>(null);
  const [runs, setRuns] = useState<RuntimeRunSummary[]>([]);
  const query = location.search;
  const routeMedia: RuntimeMediaKind =
    new URLSearchParams(query).get("media") === "video" ? "video" : "image";
  const [mediaKind, setMediaKind] = useState<RuntimeMediaKind>(routeMedia);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [scope, setScope] = useState("business");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => setMediaKind(routeMedia), [routeMedia]);
  useEffect(() => {
    if (runId) {
      setLoading(false);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    setError("");
    setModels(null);
    setCatalog(null);
    setRuns([]);
    const load = async () => {
      if (kind === "models") {
        const value = await runtimeManagement.models(abort.signal);
        if (!abort.signal.aborted) setModels(value);
      } else if (kind === "capabilities") {
        const value = await runtimeManagement.catalog(abort.signal);
        if (!abort.signal.aborted) setCatalog(value);
      } else {
        const value = await runtimeManagement.runs(abort.signal, mediaKind);
        if (!abort.signal.aborted) setRuns(value);
      }
    };
    void load()
      .catch((e: Error) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [kind, retry, runId, mediaKind]);
  const matches = (...values: string[]) =>
    values.join(" ").toLowerCase().includes(search.trim().toLowerCase());
  const filteredRuns = runs.filter(
    (row) =>
      (status === "all" || row.status === status) &&
      matches(row.display_name, row.run_id, `修订${row.revision}`),
  );
  const filteredBusiness =
    catalog?.business.filter((capability) =>
      matches(
        capability.display_name,
        capability.description,
        capability.category,
        capability.capability_id,
        capability.editor_entry ?? "",
      ),
    ) ?? [];
  const filteredAtoms =
    catalog?.atoms.filter((atom) =>
      matches(atom.op_id, atom.display_name, atom.description),
    ) ?? [];
  return (
    <AppShell
      className="authoring-shell runtime-management-shell"
      dirty={false}
      revision={0}
      showRevision={false}
      title={runId ? "运行详情" : titles[kind]}
      activeNavigation={
        kind === "models"
          ? "模型接入"
          : kind === "capabilities"
            ? "能力管理"
            : "运行记录"
      }
      onApply={() => {}}
      onRun={() => {}}
      onMenu={() => {}}
      onNavigate={(label) =>
        navigate(
          label === "技能库"
            ? "/skills"
            : label === "模型接入"
              ? "/settings/models"
              : label === "能力管理"
                ? "/settings/capabilities"
                : "/runs",
        )
      }
      actions={<Button onClick={() => navigate("/skills")}>返回技能库</Button>}
      footerLabel="查看服务与历史记录 · 查看不会开始检测"
    >
      <main className="authoring-workspace authoring-home runtime-management">
        <header className="runtime-management-header">
          <div>
            <h1>{runId ? "运行详情" : titles[kind]}</h1>
            <p>
              {kind === "models"
                ? "查看当前生成与视觉检测实际使用的模型。"
                : kind === "capabilities"
                  ? "查看服务已注册的能力，以及当前可执行范围。"
                  : "查看图片和视频的检测结果，或打开原技能继续调整。"}
            </p>
          </div>
          {!runId && (
            <Button disabled={loading} onClick={() => setRetry((n) => n + 1)}>
              重新读取
            </Button>
          )}
        </header>
        {runId ? (
          routeMedia === "video" ? (
            <RuntimeVideoRunDetail
              key={`video:${runId}`}
              runId={runId}
              navigate={navigate}
            />
          ) : (
            <RuntimeRunDetail
              key={`image:${runId}`}
              runId={runId}
              navigate={navigate}
            />
          )
        ) : (
          <>
            {kind === "runs" && (
              <div
                className="runtime-management-filters"
                aria-label="筛选运行记录"
              >
                <label>
                  运行媒体
                  <select
                    aria-label="运行媒体"
                    value={mediaKind}
                    onChange={(e) => {
                      const media = e.target.value as RuntimeMediaKind;
                      setMediaKind(media);
                      navigate(
                        media === "video" ? "/runs?media=video" : "/runs",
                      );
                    }}
                  >
                    <option value="image">图片运行</option>
                    <option value="video">视频运行</option>
                  </select>
                </label>
                <label>
                  搜索运行
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="技能名称或修订"
                  />
                </label>
                <label>
                  运行状态
                  <select
                    aria-label="运行状态"
                    value={status}
                    onChange={(event) => setStatus(event.target.value)}
                  >
                    <option value="all">全部状态</option>
                    {Object.entries(runtimeStates).map(([value, name]) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {loading && <p role="status">正在读取服务数据…</p>}
            {error && <p role="alert">{error} 未加载替代数据，请重新读取。</p>}
            {kind === "models" && models && (
              <section aria-label="当前模型配置">
                <p className="runtime-management-note">
                  本页显示当前服务配置，只读。更换模型和测试连接暂未接通；已配置不代表连接成功或效果通过。
                </p>
                <div className="authoring-case-grid">
                  <article aria-label="编排模型">
                    <h2>技能生成模型</h2>
                    <p>将任务描述生成可编辑的技能草稿。</p>
                    <strong>{models.planner.model ?? "尚未选择模型"}</strong>
                    <span
                      className={`runtime-management-badge${models.planner.configured ? "" : " is-warning"}`}
                    >
                      {models.planner.configured
                        ? "已配置 · 连接未检查"
                        : "未配置"}
                    </span>
                    <details>
                      <summary>服务配置详情</summary>
                      <p>提示词版本：{models.planner.prompt_version}</p>
                      <p>{models.planner.message}</p>
                    </details>
                  </article>
                  <article aria-label="视觉模型">
                    <h2>视觉模型</h2>
                    <p>在点击开始检测后，识别图片或视频内容。</p>
                    <strong>{models.vision.model ?? "尚未选择模型"}</strong>
                    <span
                      className={`runtime-management-badge${models.vision.configured ? "" : " is-warning"}`}
                    >
                      {!models.vision.configured
                        ? "未配置"
                        : models.vision.connection_checked
                          ? "已配置 · 连接已检查"
                          : "已配置 · 连接未检查"}
                    </span>
                    <details>
                      <summary>服务配置详情</summary>
                      <p>服务地址：{models.vision.endpoint ?? "未配置"}</p>
                      <p>适配器：{models.vision.adapter}</p>
                      <p>{models.vision.message}</p>
                    </details>
                  </article>
                </div>
              </section>
            )}
            {kind === "capabilities" && catalog && (
              <section
                aria-label="实际能力目录"
                className="runtime-capabilities"
              >
                <p>
                  业务能力 {catalog.business.length} 项 · 执行能力{" "}
                  {catalog.atoms.length} 项
                </p>
                <p>
                  业务能力可在技能编辑器中组合使用。已接入不代表所有参数和组合都支持，以具体配置检查为准。目录只读，不在此安装或启停能力。
                </p>
                <div className="authoring-actions">
                  <Button
                    aria-pressed={scope === "business"}
                    onClick={() => setScope("business")}
                  >
                    业务能力
                  </Button>
                  <Button
                    aria-label="执行能力"
                    aria-pressed={scope === "atoms"}
                    onClick={() => setScope("atoms")}
                  >
                    执行能力（高级）
                  </Button>
                </div>
                <label>
                  搜索能力
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
                <details className="runtime-management-catalog-details">
                  <summary>目录说明</summary>
                  <p>编译器 {catalog.compiler_version}</p>
                  <p>
                    业务能力是编辑技能时使用的条件和组合；执行能力是底层运算实现，由系统按配置组合。两者数量不等于所有组合都能运行，完整技能仍需检查。
                  </p>
                </details>
                {scope === "business" ? (
                  <div className="authoring-case-grid">
                    {filteredBusiness.map((c) => (
                      <article
                        key={c.capability_id}
                        aria-label={`能力：${c.display_name}`}
                      >
                        <small>{c.category}</small>
                        <h2>{c.display_name}</h2>
                        <p>{c.description}</p>
                        {c.editor_entry ? (
                          <div className="runtime-management-editor-entry">
                            <strong>在技能编辑器中配置</strong>
                            <p>{c.editor_entry}</p>
                            {c.editor_note && (
                              <p>
                                {c.editor_note.replace(
                                  "具体组合以配置检查为准。",
                                  "",
                                )}
                              </p>
                            )}
                          </div>
                        ) : c.orchestration_slot !== "condition" ? (
                          <p>
                            请在技能编辑器对应的逻辑、时间、编排或输出区配置。
                          </p>
                        ) : (
                          <p>
                            图片：
                            {!c.media_requirements.includes("image")
                              ? "不适用"
                              : c.supported_image
                                ? "已接入编译"
                                : "已注册，尚未接入编译"}
                            ；视频：
                            {!c.media_requirements.includes("video")
                              ? "不适用"
                              : c.supported_video
                                ? "已接入编译"
                                : "已注册，尚未接入编译"}
                          </p>
                        )}
                        <details>
                          <summary>查看能力契约</summary>
                          <p>
                            {c.capability_id} · 版本 {c.version} · 编排位置{" "}
                            {c.orchestration_slot}
                          </p>
                          <p>
                            媒体：{c.media_requirements.join(" / ")}；输入：
                            {c.accepted_source_types.join(" / ")}；输出：
                            {c.output_value_type ?? "未声明"}
                          </p>
                          <p>依赖执行能力：{c.atoms.join("、") || "无"}</p>
                        </details>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="authoring-case-grid">
                    {filteredAtoms.map((a) => (
                      <article key={a.op_id}>
                        <h2>{a.display_name}</h2>
                        <p>{a.description}</p>
                        <p>
                          {a.implemented ? "已提供执行实现" : "尚无执行实现"}
                        </p>
                        <details>
                          <summary>查看执行契约</summary>
                          <p>
                            {a.op_id} · 范围 {a.execution_scope}
                          </p>
                          <pre>
                            {JSON.stringify(
                              {
                                inputs: a.input_types,
                                output: a.output_type,
                              },
                              null,
                              2,
                            )}
                          </pre>
                        </details>
                      </article>
                    ))}
                  </div>
                )}
                {scope === "business" && !filteredBusiness.length && (
                  <p role="status">
                    {search.trim()
                      ? "没有匹配的业务能力，请调整关键词。"
                      : "当前服务尚未提供业务能力。"}
                  </p>
                )}
                {scope === "atoms" && !filteredAtoms.length && (
                  <p role="status">
                    {search.trim()
                      ? "没有匹配的执行能力，请调整关键词。"
                      : "当前服务尚未提供执行能力。"}
                  </p>
                )}
              </section>
            )}
            {kind === "runs" && !loading && !error && (
              <section aria-label="真实运行列表">
                <p>
                  显示当前服务最近100条{mediaKind === "video" ? "视频" : "图片"}
                  运行。查看使用当时的配置与结果，不会重新检测。
                </p>
                {!runs.length && (
                  <div className="panel authoring-empty">
                    <h2>尚无真实运行记录</h2>
                    <p>
                      打开技能，保存配置并完成
                      {mediaKind === "video" ? "视频" : "图片"}
                      验证后，记录将显示在这里。
                    </p>
                    <Button onClick={() => navigate("/skills")}>
                      选择技能开始验证
                    </Button>
                  </div>
                )}
                {runs.length > 0 && !filteredRuns.length && (
                  <p>没有匹配的运行记录。</p>
                )}
                <div className="authoring-case-grid">
                  {filteredRuns.map((row) => (
                    <article
                      key={row.run_id}
                      aria-label={`运行：${row.run_id}`}
                    >
                      <small>
                        {mediaKind === "video" ? "视频" : "图片"} ·{" "}
                        {runtimeStates[row.status]} ·{" "}
                        {beijingTime(row.created_at)}
                      </small>
                      <h2>{row.display_name}</h2>
                      <p>草稿修订{row.revision}</p>
                      <details>
                        <summary>记录信息</summary>
                        <p>运行标识：{row.run_id}</p>
                      </details>
                      <Button
                        onClick={() =>
                          navigate(
                            `/runs/${row.run_id}${mediaKind === "video" ? "?media=video" : ""}`,
                          )
                        }
                      >
                        查看结果与证据
                      </Button>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </AppShell>
  );
}

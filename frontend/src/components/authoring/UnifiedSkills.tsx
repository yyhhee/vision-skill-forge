import { useEffect, useState } from "react";
import { AppShell } from "../AppShell";
import { Button } from "../ui";
import { authoringApi, type SavedAuthoring } from "../../data/authoringApi";
import { AuthoringExamples } from "./AuthoringExamples";
import { SavedSkillCopyDialog } from "./SavedSkillCopyDialog";
import "../../styles/authoring.css";

export function UnifiedSkills({
  navigate,
}: {
  navigate: (url: string) => void;
}) {
  const [rows, setRows] = useState<SavedAuthoring[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState("skills");
  const [search, setSearch] = useState("");
  const [copying, setCopying] = useState<SavedAuthoring | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const deleteSkill = async (row: SavedAuthoring) => {
    if (!window.confirm(`确定删除技能“${row.document.display_name}”吗？\n删除后无法恢复，已有运行记录会保留。`)) return;
    setDeleting(row.skill_id);
    setError("");
    try {
      await authoringApi.delete(row);
      setRows((current) => current.filter((item) => item.skill_id !== row.skill_id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败，请刷新后重试。");
    } finally {
      setDeleting(null);
    }
  };
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError("");
    authoringApi
      .list(abort.signal)
      .then(setRows)
      .catch((e: Error) => {
        if (e.name !== "AbortError")
          setError(
            "技能库暂时无法读取。请检查本机服务后重试；不会回退为演示技能。",
          );
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [retry]);
  return (
    <AppShell
      className="authoring-shell"
      dirty={false}
      revision={0}
      showRevision={false}
      title="我的视觉技能"
      onApply={() => {}}
      onRun={() => {}}
      onMenu={() => {}}
      onNavigate={(label) =>
        navigate(
          label === "技能库"
            ? "/skills"
            : label === "运行记录"
              ? "/runs"
              : label === "模型接入"
                ? "/settings/models"
                : "/settings/capabilities",
        )
      }
      actions={
        <Button variant="primary" onClick={() => navigate("/skills/new")}>
          新建技能
        </Button>
      }
      footerLabel="保存完整配置 · 图片与视频验证 · 随时打开复用"
    >
      <main className="authoring-workspace authoring-home">
        <header>
          <div>
            <h1>我的视觉技能</h1>
            <p>
              打开已保存技能继续使用，或加载示例后修改。也可以从一句话或空白画布开始。
            </p>
          </div>
        </header>
        <div className="authoring-tabs" aria-label="技能库分类">
          <Button
            aria-pressed={tab === "skills"}
            onClick={() => setTab("skills")}
          >
            我的技能
          </Button>
          <Button
            aria-pressed={tab === "examples"}
            onClick={() => setTab("examples")}
          >
            示例技能
          </Button>
        </div>
        {tab === "examples" ? (
          <AuthoringExamples onOpen={navigate} />
        ) : (
          <section aria-label="已保存技能">
            <p className="authoring-library-note">
              保存会保留条件、编排、区域和检测设置。打开不会重新生成或运行；识别效果以实际验证为准。
            </p>
            <label>
              搜索技能
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            {loading && <p role="status">正在读取已保存技能…</p>}
            {error && (
              <div role="alert">
                <p>{error}</p>
                <Button onClick={() => setRetry((n) => n + 1)}>
                  重新读取技能
                </Button>
              </div>
            )}
            {!loading && !error && !rows.length && (
              <div className="panel authoring-empty">
                <h2>还没有创建技能</h2>
                <p>新建一个技能，或在“示例技能”中直接加载完整配置。</p>
                <Button
                  variant="primary"
                  onClick={() => navigate("/skills/new")}
                >
                  创建第一个技能
                </Button>
              </div>
            )}
            <div className="authoring-case-grid">
              {rows
                .filter((row) =>
                  row.document.display_name
                    .toLowerCase()
                    .includes(search.trim().toLowerCase()),
                )
                .map((row) => (
                  <article
                    key={row.skill_id}
                    aria-label={`技能：${row.document.display_name}`}
                  >
                    <small>
                      {row.document.media_requirement === "image"
                        ? "图片"
                        : row.document.media_requirement === "video"
                          ? "视频"
                          : "图片和视频"}{" "}
                      · 修订 {row.revision}
                    </small>
                    <h2>{row.document.display_name}</h2>
                    <p>
                      {row.document.description ||
                        row.document.generation?.original_instruction ||
                        "空白创建，可在画布中添加条件。"}
                    </p>
                    <div className="authoring-library-meta">
                      <small>
                        {row.document.branches.length} 个分支 ·{" "}
                        {row.document.results.length} 个输出
                      </small>
                      {!!row.validation.issues.length && (
                        <span className="authoring-library-badge is-warning">
                          {row.validation.issues.length} 项待完善
                        </span>
                      )}
                    </div>
                    <small>
                      更新于{" "}
                      {new Date(row.updated_at).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </small>
                    <div className="authoring-actions">
                      <Button
                        variant="primary"
                        onClick={() =>
                          navigate(`/skills/${row.skill_id}/editor`)
                        }
                      >
                        打开编辑
                      </Button>
                      <Button onClick={() => setCopying(row)}>另存副本</Button>
                      <Button
                        variant="danger"
                        disabled={deleting !== null}
                        onClick={() => void deleteSkill(row)}
                      >
                        {deleting === row.skill_id ? "删除中…" : "删除"}
                      </Button>
                    </div>
                  </article>
                ))}
            </div>
            {!loading &&
              !error &&
              rows.length > 0 &&
              !rows.some((row) =>
                row.document.display_name
                  .toLowerCase()
                  .includes(search.trim().toLowerCase()),
              ) && <p>没有匹配的技能。</p>}
          </section>
        )}
      </main>
      {copying && (
        <SavedSkillCopyDialog
          source={copying}
          onClose={() => setCopying(null)}
          onSaved={(saved) => {
            setCopying(null);
            navigate(`/skills/${saved.skill_id}/editor`);
          }}
        />
      )}
    </AppShell>
  );
}

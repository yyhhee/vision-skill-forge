import { useEffect, useRef, useState } from "react";
import { Button } from "../ui";
import { authoringApi } from "../../data/authoringApi";
import {
  loadExamples,
  type AuthoringExample,
} from "../../data/authoringExamples";

function ExampleInstruction({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 70;
  return (
    <div className="authoring-example-instruction">
      <p className={long && !expanded ? "is-collapsed" : ""}>{text}</p>
      {long && (
        <button
          type="button"
          className="authoring-description-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起完整描述" : "展开完整描述"}
        </button>
      )}
    </div>
  );
}

export function AuthoringExamples({
  onOpen,
}: {
  onOpen: (url: string) => void;
}) {
  const [items, setItems] = useState<AuthoringExample[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState("");
  const [opening, setOpening] = useState("");
  const active = useRef(false),
    requests = useRef(new Map<string, string>());
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    setLoading(true);
    loadExamples(abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) setItems(result.items);
      })
      .catch((failure: Error) => {
        if (!abort.signal.aborted)
          setError(failure.message || "示例技能暂时无法读取，请重试。");
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [retry]);
  const open = async (row: AuthoringExample, mode: "reuse" | "copy") => {
    if (active.current) return;
    if (mode === "reuse" && row.saved_template?.existing_skill_id) {
      onOpen(`/skills/${row.saved_template.existing_skill_id}/editor`);
      return;
    }
    active.current = true;
    setOpening(`${row.id}:${mode}`);
    setError("");
    const key = `${row.id}:${mode}`;
    if (!requests.current.has(key))
      requests.current.set(key, crypto.randomUUID().replaceAll("-", ""));
    try {
      const saved = await authoringApi.loadExample(
        row.id,
        requests.current.get(key)!,
        mode,
      );
      requests.current.delete(key);
      setItems((current) =>
        current.map((item) =>
          item.id === row.id && mode === "reuse" && item.saved_template
            ? {
                ...item,
                saved_template: {
                  ...item.saved_template,
                  existing_skill_id: saved.skill_id,
                  existing_revision: saved.revision,
                },
              }
            : item,
        ),
      );
      onOpen(`/skills/${saved.skill_id}/editor`);
    } catch (failure) {
      setError(
        (failure as Error).message ||
          "加载未确认成功，请重试；不会重新生成技能。",
      );
    } finally {
      active.current = false;
      setOpening("");
    }
  };
  const filtered = items.filter((row) =>
    `${row.id} ${row.saved_template?.name ?? row.name} ${row.saved_template?.instruction ?? row.instruction}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  return (
    <section aria-label="示例技能" className="authoring-examples">
      <h2>示例技能</h2>
      <p>
        直接加载已保存的完整配置，含条件、区域和检测设置。加载后可修改并保存，再次打开继续使用；不需要重新生成。
      </p>
      <p className="authoring-library-note">
        示例使用的模型仍可能误检或漏检。换用自己的图片或视频后，请重新确认区域并验证结果。
      </p>
      <label>
        搜索示例技能
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="名称、P编号或任务描述"
        />
      </label>
      {loading && <p role="status">正在读取示例技能…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <Button
            disabled={!!opening}
            onClick={() => setRetry((value) => value + 1)}
          >
            重试读取示例技能
          </Button>
        </div>
      )}
      {!loading && !error && !filtered.length && (
        <p>
          {search.trim()
            ? "没有匹配的示例技能。"
            : "暂时没有可加载的示例技能。"}
        </p>
      )}
      {!loading && (
        <div className="authoring-case-grid">
          {filtered.map((row) => {
            const template = row.saved_template;
            return (
              <article key={row.id} aria-label={`案例：${row.id}`}>
                <small>
                  {row.id.split("_")[0]} ·{" "}
                  {(template ? [template.media_kind] : row.media)
                    .map((media) => (media === "image" ? "图片" : "视频"))
                    .join(" / ")}
                </small>
                <h3>{template?.name ?? row.name}</h3>
                <ExampleInstruction
                  text={template?.instruction ?? row.instruction}
                />
                <div className="authoring-library-meta">
                  <span
                    className={`authoring-library-badge${template?.configuration_status === "blocked" ? " is-warning" : ""}`}
                  >
                    {!template
                      ? "保存配置暂不可用"
                      : template.configuration_status === "blocked"
                        ? "配置待完善"
                        : "已保存配置"}
                  </span>
                  {template && (
                    <span className="authoring-library-badge is-warning">
                      效果待确认
                    </span>
                  )}
                  {template?.existing_revision && (
                    <small>我的副本 R{template.existing_revision}</small>
                  )}
                </div>
                {!!template?.known_limits.length && (
                  <p className="authoring-example-limit">
                    {template.known_limits[0]}
                  </p>
                )}
                {!!template && template.known_limits.length > 1 && (
                  <details className="authoring-library-limits">
                    <summary>
                      更多使用提示（{template.known_limits.length - 1}）
                    </summary>
                    <ul>
                      {template.known_limits.slice(1).map((limit) => (
                        <li key={limit}>{limit}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="authoring-actions">
                  <Button
                    variant="primary"
                    disabled={!template || !!opening}
                    onClick={() => void open(row, "reuse")}
                  >
                    {opening === `${row.id}:reuse`
                      ? "正在加载…"
                      : template?.existing_skill_id
                        ? "继续编辑"
                        : "加载技能"}
                  </Button>
                  {template && (
                    <Button
                      disabled={!!opening}
                      onClick={() => void open(row, "copy")}
                    >
                      {opening === `${row.id}:copy` ? "正在创建…" : "新建副本"}
                    </Button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

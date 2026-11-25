import { useEffect, useRef, useState } from "react";
import { AppShell } from "../AppShell";
import { Button, Modal } from "../ui";
import {
  authoringApi,
  request,
  type SavedAuthoring,
} from "../../data/authoringApi";
import {
  type AuthoringExample,
  type ExampleInput,
} from "../../data/authoringExamples";
import {
  descriptionTemplate,
  descriptionTemplates,
} from "../../data/descriptionTemplates";
import { useHistoryLeaveGuard } from "../../data/navigation";
import { AuthoringGeneration } from "./AuthoringGeneration";
import { AuthoringExamples } from "./AuthoringExamples";
import "../../styles/authoring.css";

export function UnifiedCreate({
  navigate,
  exampleId = "",
}: {
  navigate: (url: string) => void;
  exampleId?: string;
}) {
  const [tab, setTab] = useState("sentence");
  const [initial, setInitial] = useState<ExampleInput>();
  const [loading, setLoading] = useState(!!exampleId);
  const [busy, setBusy] = useState(false);
  const [generatedPending, setGeneratedPending] = useState(false);
  const [name, setName] = useState("");
  const [media, setMedia] = useState("image");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<(() => void) | null>(null);
  const creationId = useRef(crypto.randomUUID().replaceAll("-", ""));
  const active = useRef(false);
  useEffect(() => {
    setInitial(undefined);
    setError("");
    setLoading(!!exampleId);
    if (!exampleId) return;
    let live = true;
    const load = exampleId.startsWith("template:")
      ? descriptionTemplate(exampleId)
      : request<AuthoringExample>(
          `/examples/${encodeURIComponent(exampleId)}`,
        ).then((row) => ({
          id: row.id,
          name: row.name,
          instruction: row.instruction,
          sourceSha256: row.source_sha256,
          media: (row.media.length === 2
            ? "both"
            : row.media[0]) as ExampleInput["media"],
        }));
    load
      .then((row) => {
        if (live) setInitial(row);
      })
      .catch((e: Error) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [exampleId]);
  const unsaved = generatedPending || !!name.trim();
  const guard = (go: () => void) => {
    if (busy) return true;
    if (unsaved) {
      setPending(() => go);
      return true;
    }
    return false;
  };
  useHistoryLeaveGuard(guard);
  useEffect(() => {
    const listener = (e: BeforeUnloadEvent) => {
      if (unsaved || busy) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", listener);
    return () => window.removeEventListener("beforeunload", listener);
  }, [unsaved, busy]);
  const leave = (url: string) => {
    const go = () => navigate(url);
    if (!guard(go)) go();
  };
  const switchTab = (next: string) => {
    if (next === tab) return;
    const go = () => {
      setGeneratedPending(false);
      setName("");
      setTab(next);
    };
    if (!guard(go)) go();
  };
  const blank = async () => {
    if (active.current || !name.trim()) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      const row = await request<SavedAuthoring>(
        "/skills/from-draft",
        {
          document: { display_name: name.trim(), media_requirement: media },
          creation_id: creationId.current,
        },
        "POST",
      );
      navigate(`/skills/${row.skill_id}/editor`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  return (
    <AppShell
      className="authoring-shell"
      dirty={unsaved}
      revision={0}
      showRevision={false}
      title="新建技能"
      onApply={() => {}}
      onRun={() => {}}
      onMenu={() => {}}
      onNavigate={(label) =>
        leave(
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
        <Button disabled={busy} onClick={() => leave("/skills")}>
          返回技能库
        </Button>
      }
      footerLabel="生成的是待审核草稿；保存后进入同一个编辑器，不自动应用或运行"
    >
      <main className="authoring-workspace authoring-home">
        <header>
          <div>
            <h1>新建视觉技能</h1>
            <p>
              选择创建方式。模型与手工创建使用同一种配置，之后都可以在画布修改。
            </p>
          </div>
        </header>
        <div className="authoring-tabs" aria-label="创建方式">
          {[
            ["sentence", "一句话创建"],
            ["blank", "空白创建"],
            ["examples", "加载示例"],
          ].map(([key, label]) => (
            <Button
              key={key}
              disabled={busy}
              aria-pressed={tab === key}
              onClick={() => switchTab(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
        {loading ? (
          <p role="status">正在读取案例原描述…</p>
        ) : tab === "sentence" ? (
          (!exampleId || initial) && (
            <>
              <details className="authoring-description-references">
                <summary>任务描述参考</summary>
                <p>
                  仅填入任务描述，仍需生成并审核。加载现成配置请选“加载示例”。
                </p>
                <div className="authoring-actions">
                  {descriptionTemplates.map((template) => (
                    <Button
                      key={template.id}
                      disabled={busy}
                      onClick={() =>
                        leave(
                          `/skills/new?example=${encodeURIComponent(template.id)}`,
                        )
                      }
                    >
                      {template.name}
                    </Button>
                  ))}
                </div>
              </details>
              <AuthoringGeneration
                key={initial?.id ?? "new"}
                initial={initial}
                busy={busy}
                canAdopt={true}
                onBusy={setBusy}
                onPending={setGeneratedPending}
                onAdopt={async (document, id) => {
                  const row = await authoringApi.createFromDraft(document, id);
                  navigate(`/skills/${row.skill_id}/editor`);
                }}
              />
            </>
          )
        ) : tab === "blank" ? (
          <section className="panel authoring-blank" aria-label="空白创建">
            <h2>从空白画布开始</h2>
            <p>
              先保存一份空白草稿，再添加目标、条件、区域和业务输出；不调用编排模型。
            </p>
            <fieldset disabled={busy}>
              <label>
                技能名称
                <input
                  maxLength={120}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    creationId.current = crypto
                      .randomUUID()
                      .replaceAll("-", "");
                  }}
                />
              </label>
              <label>
                任务媒体
                <select
                  value={media}
                  onChange={(e) => {
                    setMedia(e.target.value);
                    creationId.current = crypto
                      .randomUUID()
                      .replaceAll("-", "");
                  }}
                >
                  <option value="image">图片</option>
                  <option value="video">视频</option>
                  <option value="both">图片和视频</option>
                </select>
              </label>
              <Button
                disabled={!name.trim() || busy}
                variant="primary"
                onClick={() => void blank()}
              >
                新建并进入编辑器
              </Button>
            </fieldset>
          </section>
        ) : (
          <AuthoringExamples onOpen={navigate} />
        )}
      </main>
      {pending && (
        <Modal
          title="有未保存的创建输入"
          onClose={() => setPending(null)}
          footer={
            <>
              <Button onClick={() => setPending(null)}>继续填写</Button>
              <Button
                variant="danger"
                onClick={() => {
                  const next = pending;
                  setPending(null);
                  next();
                }}
              >
                放弃输入并继续
              </Button>
            </>
          }
        >
          <p>
            当前描述或生成预览尚未保存。继续离开不会创建技能，也不会覆盖已保存技能。
          </p>
        </Modal>
      )}
    </AppShell>
  );
}

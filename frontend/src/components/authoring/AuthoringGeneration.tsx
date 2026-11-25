import { useEffect, useRef, useState } from "react";
import { Button } from "../ui";
import {
  request,
  type AuthoringDraft,
  type AuthoringCompilation,
  type AuthoringValidation,
} from "../../data/authoringApi";
import { AuthoringCompileReport } from "./AuthoringCompileReport";
import type { ExampleInput } from "../../data/authoringExamples";

export type GeneratedPreview = {
  document: AuthoringDraft;
  validation: AuthoringValidation;
  compilation: AuthoringCompilation;
  model_calls: 1;
  elapsed_ms: number;
  boundary: string;
};
type PlannerStatus = {
  configured: boolean;
  model: string | null;
  message: string;
  connection_checked: false;
};

export function AuthoringGeneration({
  busy,
  canAdopt,
  onBusy,
  onPending,
  onAdopt,
  initial,
}: {
  busy: boolean;
  canAdopt: boolean;
  onBusy: (value: boolean) => void;
  onPending: (value: boolean) => void;
  onAdopt: (doc: AuthoringDraft, creationId: string) => Promise<void>;
  initial?: ExampleInput;
}) {
  const [status, setStatus] = useState<PlannerStatus | null>(null);
  const [name, setName] = useState(initial?.name ?? ""),
    [instruction, setInstruction] = useState(initial?.instruction ?? "");
  const [media, setMedia] = useState<AuthoringDraft["media_requirement"]>(
    initial?.media ?? "image",
  );
  const [consent, setConsent] = useState(false);
  const [preview, setPreview] = useState<GeneratedPreview | null>(null);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const active = useRef(false),
    mounted = useRef(true),
    creationId = useRef("");
  useEffect(() => {
    mounted.current = true;
    const abort = new AbortController();
    request<PlannerStatus>("/generation-model", undefined, "GET", abort.signal)
      .then((value) => {
        if (mounted.current) setStatus(value);
      })
      .catch((e: Error) => {
        if (mounted.current && e.name !== "AbortError")
          setError(
            "无法读取编排模型配置。请重新进入工作区，当前输入不会被演示数据替代。",
          );
      });
    return () => {
      mounted.current = false;
      abort.abort();
    };
  }, []);
  useEffect(() => {
    onPending(!!name || !!instruction || !!preview);
  }, [name, instruction, preview, onPending]);
  const invalidate = () => {
    setPreview(null);
    setError("");
    creationId.current = "";
  };
  const generate = async () => {
    if (active.current) return;
    active.current = true;
    onBusy(true);
    setGenerating(true);
    invalidate();
    try {
      const value = await request<GeneratedPreview>(
        "/generate",
        {
          display_name: name.trim(),
          instruction: instruction.trim(),
          media_requirement: media,
          consent,
        },
        "POST",
        undefined,
        140000,
      );
      if (mounted.current) {
        creationId.current = crypto.randomUUID().replaceAll("-", "");
        setPreview(value);
      }
    } catch (e) {
      if (mounted.current)
        setError(
          (e as Error).name === "TimeoutError"
            ? "等待生成响应超时，未采用任何草稿。服务器可能仍在处理，没有自动重试；请先检查服务端记录，避免重复调用。"
            : (e as Error).message ||
                "生成请求失败，输入保留；未采用演示模板。",
        );
    } finally {
      active.current = false;
      if (mounted.current) {
        onBusy(false);
        setGenerating(false);
      }
    }
  };
  const adopt = async () => {
    if (!preview || !canAdopt || active.current) return;
    active.current = true;
    onBusy(true);
    setError("");
    try {
      await onAdopt(
        initial
          ? {
              ...preview.document,
              reference_example: {
                id: initial.id,
                name: initial.name,
                source_sha256: initial.sourceSha256,
                creation_mode: "regenerate_from_description",
              },
            }
          : preview.document,
        creationId.current,
      );
      if (mounted.current) {
        setPreview(null);
        setName("");
        setInstruction("");
        setConsent(false);
      }
    } catch (e) {
      if (mounted.current)
        setError(
          (e as Error).message ||
            "未确认新建成功。输入保留；可用同一请求重试或检查服务器列表。",
        );
    } finally {
      active.current = false;
      if (mounted.current) onBusy(false);
    }
  };
  return (
    <section
      className="panel authoring-generation"
      aria-label="一句话生成真实草稿"
    >
      <h2>一句话生成技能</h2>
      {initial && <p>参考：{initial.name}。可修改下方描述。</p>}
      {generating && (
        <p aria-live="polite">正在生成，请稍候（最长约两分钟）。</p>
      )}
      <p>描述任务，生成可编辑草稿；确认后保存。</p>
      {!status && <p role="status">正在读取生成模型…</p>}
      {status && !status.configured && (
        <p role="alert">
          尚未配置生成模型，暂时无法生成。仍可空白创建或加载示例技能。
        </p>
      )}
      <details className="authoring-generation-details">
        <summary>模型与生成说明</summary>
        <p>
          {status
            ? `${status.model ?? "未配置编排模型"} · ${status.message}`
            : "正在读取服务端编排模型配置…"}
        </p>
        <p>
          生成的是待审核草稿，不代表识别效果通过。确认后另存新技能，不覆盖已有技能，也不自动检测。
        </p>
        <p>
          每次点击只发送一次请求，不自动重试；任务描述、请求与生成记录保存在本机。
        </p>
      </details>
      <fieldset disabled={busy}>
        <label>
          生成技能名称
          <input
            maxLength={120}
            value={name}
            onChange={(e) => {
              invalidate();
              setName(e.target.value);
            }}
          />
        </label>
        <label>
          一句话任务描述
          <textarea
            aria-label="一句话任务描述"
            maxLength={4000}
            rows={3}
            value={instruction}
            onChange={(e) => {
              invalidate();
              setInstruction(e.target.value);
            }}
            placeholder="描述要识别的目标、条件、逻辑或事件，不要填写密钥。"
          />
        </label>
        <label>
          生成媒体类型
          <select
            aria-label="生成媒体类型"
            value={media}
            onChange={(e) => {
              invalidate();
              setMedia(e.target.value as typeof media);
            }}
          >
            <option value="image">图片</option>
            <option value="video">视频</option>
            <option value="both">图片和视频</option>
          </select>
        </label>
        <label className="authoring-choice">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          同意将任务描述发送给编排模型，并在本机保存生成记录。
        </label>
        <div className="authoring-actions">
          <Button
            variant="primary"
            disabled={
              !status?.configured ||
              !name.trim() ||
              !instruction.trim() ||
              !consent
            }
            onClick={() => void generate()}
          >
            生成待审核草稿
          </Button>
          <Button
            onClick={() => {
              invalidate();
              setName("");
              setInstruction("");
              setConsent(false);
            }}
          >
            清空生成输入
          </Button>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {preview && (
        <div aria-label="生成草稿预览">
          <h3>生成完成 · 请审核业务含义</h3>
          <p>
            {preview.document.branches.length} 个分支 ·{" "}
            {preview.document.results.length} 个输出 ·{" "}
            {preview.compilation.status === "compiled"
              ? "配置检查通过，效果待验证"
              : "配置仍有待完善项"}
          </p>
          <ul>
            {preview.document.branches.map((b) => (
              <li key={b.key}>
                {b.name} · {b.media_type === "image" ? "图片" : "视频"} ·{" "}
                {b.logic} · {b.conditions.map((c) => c.name).join("、")}
              </li>
            ))}
          </ul>
          <p>
            业务输出：
            {preview.document.results.map((r) => r.name).join("、") ||
              "尚未确定"}
            。待确认项：{preview.document.pending_decisions.length}。
          </p>
          {preview.validation.issues.length > 0 && (
            <ul>
              {preview.validation.issues.map((issue, i) => (
                <li key={`${issue.path}-${i}`}>{issue.message}</li>
              ))}
            </ul>
          )}
          <details>
            <summary>配置检查详情</summary>
            <p>
              {preview.model_calls} 次模型调用 ·{" "}
              {(preview.elapsed_ms / 1000).toFixed(1)} 秒 · {preview.boundary}
            </p>
            <AuthoringCompileReport
              report={preview.compilation}
              stale={false}
            />
          </details>
          <details>
            <summary>查看完整生成配置（可在采用后编辑）</summary>
            <pre>{JSON.stringify(preview.document, null, 2)}</pre>
          </details>
          {!canAdopt && (
            <p>
              当前技能有未保存修改，请先保存或重新加载；生成预览不会覆盖它。
            </p>
          )}
          <Button
            disabled={busy || !canAdopt}
            variant="primary"
            onClick={() => void adopt()}
          >
            用此草稿新建技能并编辑
          </Button>
        </div>
      )}
    </section>
  );
}

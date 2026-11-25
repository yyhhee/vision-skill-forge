const reasons = {
  unmapped_phrase: "模型返回的类别与本次请求不一致。",
  truncated_response: "模型响应因长度限制而中断，内容未完整返回。",
  missing_content: "模型没有返回可检查的响应正文。",
  oversized_content: "响应超过当前适配器可检查的长度。",
  unrecognized_protocol: "模型响应不符合当前检测格式。",
  contradictory_category: "同一类别被同时报告为有目标和无目标。",
  invalid_box: "响应中存在格式错误或不完整的目标框。",
  degenerate_box: "响应中存在面积为零或坐标顺序错误的目标框。",
} as const;

type Reason = keyof typeof reasons;
type Diagnostic = {
  reason: Reason;
  finish_reason: "stop" | "length" | "content_filter" | "other" | null;
  response_characters: number | null;
  requested_phrase_count: number;
  requested_phrases: string[];
  unexpected_phrase_count: number;
  unexpected_phrases: string[];
  complete_box_count: number;
  distinct_box_count: number;
  max_identical_box_repetitions: number;
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function labels(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 8 &&
    value.every((label) => typeof label === "string" && label.length <= 120)
  );
}
function finish(value: unknown): value is Diagnostic["finish_reason"] {
  return (
    value === null ||
    value === "stop" ||
    value === "length" ||
    value === "content_filter" ||
    value === "other"
  );
}
function publicLabel(label: string): string {
  if (
    !label ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(label) ||
    /https?:\/\/|file:|[\\/]|\b[A-Za-z]:|\b(?:api[ _-]?key|access[ _-]?token|secret|password|authorization|bearer|sk[-_])|eyJ[A-Za-z0-9_-]{10,}\.|[A-Za-z0-9_-]{40,}/i.test(
      label,
    )
  )
    return "[类别名已隐藏]";
  return label;
}

function diagnostic(error: unknown): Diagnostic | null {
  if (
    !object(error) ||
    error.code !== "model_protocol" ||
    !object(error.diagnostics)
  )
    return null;
  const d = error.diagnostics;
  if (
    d.version !== "rex-protocol.1" ||
    typeof d.reason !== "string" ||
    !Object.hasOwn(reasons, d.reason) ||
    !finish(d.finish_reason) ||
    !(d.response_characters === null || count(d.response_characters)) ||
    !count(d.requested_phrase_count) ||
    !labels(d.requested_phrases) ||
    d.requested_phrases.length > d.requested_phrase_count ||
    !count(d.unexpected_phrase_count) ||
    !labels(d.unexpected_phrases) ||
    d.unexpected_phrases.length > d.unexpected_phrase_count ||
    !count(d.complete_box_count) ||
    d.complete_box_count > 100_000 ||
    !count(d.distinct_box_count) ||
    d.distinct_box_count > d.complete_box_count ||
    !count(d.max_identical_box_repetitions) ||
    d.max_identical_box_repetitions > d.complete_box_count ||
    (d.complete_box_count > 0 &&
      (!d.distinct_box_count || !d.max_identical_box_repetitions))
  )
    return null;
  return {
    reason: d.reason as Reason,
    finish_reason: d.finish_reason,
    response_characters: d.response_characters,
    requested_phrase_count: d.requested_phrase_count,
    requested_phrases: d.requested_phrases.map(publicLabel),
    unexpected_phrase_count: d.unexpected_phrase_count,
    unexpected_phrases: d.unexpected_phrases.map(publicLabel),
    complete_box_count: d.complete_box_count,
    distinct_box_count: d.distinct_box_count,
    max_identical_box_repetitions: d.max_identical_box_repetitions,
  };
}

function PhraseList({
  title,
  total,
  values,
}: {
  title: string;
  total: number;
  values: string[];
}) {
  return (
    <section aria-label={title}>
      <h4>
        {title}（{total}类）
      </h4>
      {values.length ? (
        <ul>
          {values.map((value, index) => (
            <li key={index}>{value}</li>
          ))}
        </ul>
      ) : (
        <p>未记录类别名称。</p>
      )}
      {total > values.length && <p>这里只显示前{values.length}类。</p>}
    </section>
  );
}

/** Optional, bounded facts from failed snapshots; never infer success or dump provider data. */
export function ImageFailureDetails({ error }: { error: unknown }) {
  const d = diagnostic(error);
  if (!d) return null;
  const end = {
    stop: "正常结束",
    length: "达到长度上限",
    content_filter: "内容过滤",
    other: "其他方式",
  };
  return (
    <details aria-label="模型响应失败详情">
      <summary>为何未采用这次结果</summary>
      <p>{reasons[d.reason]}</p>
      <p>
        本次未采用任何检测框，也没有生成业务结果；系统不会自动重试。不能将此次失败当作未检出目标。
      </p>
      <p>
        响应结束方式：{d.finish_reason ? end[d.finish_reason] : "未记录"}；
        响应长度：{d.response_characters ?? "未记录"}
        {d.response_characters !== null && "字符"}。
      </p>
      {d.reason === "unmapped_phrase" ? (
        <div className="authoring-actions">
          <PhraseList
            title="本次请求类别"
            total={d.requested_phrase_count}
            values={d.requested_phrases}
          />
          <PhraseList
            title="模型返回的未请求类别"
            total={d.unexpected_phrase_count}
            values={d.unexpected_phrases}
          />
        </div>
      ) : null}
      {d.reason === "truncated_response" && (
        <>
          <p>
            响应中完整坐标组：{d.complete_box_count}；不同坐标组：
            {d.distinct_box_count}。这些仅是响应统计，不能作为检测结果。
          </p>
          {d.max_identical_box_repetitions > 1 && (
            <p>
              同一坐标组最多重复{d.max_identical_box_repetitions}
              次；这不代表检测到了相同数量的实例。
            </p>
          )}
        </>
      )}
    </details>
  );
}

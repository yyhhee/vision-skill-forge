import { useEffect, useState } from "react";
import { Button } from "../ui";
import "./runtime-result-table.css";

type RuntimeResult = {
  name: string;
  result_kind: string;
  unit?: string | null;
  items: readonly Readonly<Record<string, unknown>>[];
};
type Item = RuntimeResult["items"][number];
const pageSize = 20;
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : undefined;
const metadata = (item: Item): Readonly<Record<string, unknown>> =>
  item.metadata &&
  typeof item.metadata === "object" &&
  !Array.isArray(item.metadata)
    ? (item.metadata as Readonly<Record<string, unknown>>)
    : {};
const seconds = (value: unknown) => number(value)?.toFixed(3) ?? "—";
const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const frameIndex = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : "—";
const box = (value: unknown) => {
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    value.some((coordinate) => number(coordinate) === undefined)
  )
    return "—";
  return `[${value.map((coordinate: number) => Number(coordinate.toFixed(4))).join(", ")}]`;
};
const trackHistory = (
  item: Item,
): { observations?: number; start?: number; end?: number } => {
  const history = item.history;
  if (!Array.isArray(history) || !history.every(record)) return {};
  const declaredCount = item.history_record_count;
  const observations =
    declaredCount === undefined
      ? history.length
      : typeof declaredCount === "number" &&
          Number.isSafeInteger(declaredCount) &&
          declaredCount >= history.length
        ? declaredCount
        : undefined;
  const completeHistory = observations === history.length;
  const times = history.map((observation) => number(observation.timestamp));
  const completeTimes =
    completeHistory &&
    times.length > 0 &&
    times.every((timestamp) => timestamp !== undefined);
  return {
    observations,
    start: completeTimes ? Math.min(...(times as number[])) : undefined,
    end: completeTimes ? Math.max(...(times as number[])) : undefined,
  };
};
const group = (item: Item) => {
  const meta = metadata(item);
  return (
    text(item.region_name) ??
    text(meta.region_name) ??
    text(item.label) ??
    text(meta.label) ??
    text(item.phrase) ??
    (item.key === "global" ? "当前画面" : text(item.key)) ??
    "—"
  );
};
const scalar = (item: Item, allowStructured = false) => {
  if (typeof item.value === "boolean") return item.value ? "满足" : "不满足";
  const value = number(item.value) ?? number(item.count);
  if (value !== undefined) return String(value);
  if (!allowStructured || item.value === null || item.value === undefined)
    return "—";
  try {
    const saved =
      typeof item.value === "string"
        ? item.value
        : JSON.stringify(item.value, (_key, part) => {
            if (
              (typeof part === "number" && !Number.isFinite(part)) ||
              ["undefined", "function", "symbol", "bigint"].includes(
                typeof part,
              )
            )
              throw new Error("unreadable recorded value");
            return part;
          });
    if (!saved) return "—";
    return saved.length > 160
      ? saved.slice(0, 160) + "…（查看高级证据）"
      : saved;
  } catch {
    return "—";
  }
};

/** Render recorded fields only; pagination never aggregates or alters evidence. */
export function RuntimeResultTable({
  result,
  mediaKind = "video",
  completed = false,
}: {
  result: RuntimeResult;
  mediaKind?: "image" | "video";
  completed?: boolean;
}) {
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [result.items]);
  const event = result.result_kind === "events";
  const tracks = result.result_kind === "tracks";
  const entities = result.result_kind === "entities";
  const title = event
    ? "事件记录"
    : tracks
      ? "轨迹"
      : entities
        ? "目标记录"
        : result.result_kind === "count"
          ? "数量记录"
          : ["scalar", "value"].includes(result.result_kind)
            ? "数值记录"
            : ["boolean", "decision"].includes(result.result_kind)
              ? "判断记录"
              : "结果记录";
  const pages = Math.max(1, Math.ceil(result.items.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const offset = currentPage * pageSize;
  const rows = result.items.slice(offset, offset + pageSize);
  return (
    <section
      className="runtime-result-table"
      aria-label={`${result.name}的${title}`}
    >
      <header>
        <h4>{title}</h4>
        <span>共{result.items.length}条</span>
      </header>
      {!rows.length ? (
        <p>
          {completed && event
            ? "本次分析已完成，未产生事件（0条）。可查看过程证据了解检测和判断过程。"
            : completed && entities
              ? "当前输出没有目标记录（0条）。"
              : completed && tracks
                ? "当前输出没有轨迹记录（0条）。"
                : "暂无记录。没有记录不等于条件不满足。"}
        </p>
      ) : (
        <>
          <div className="runtime-result-table-scroll">
            <table>
              <caption className="runtime-result-table-caption">
                {result.name} · {title}
              </caption>
              <thead>
                <tr>
                  {event ? (
                    <>
                      <th scope="col">事件名称</th>
                      <th scope="col">开始观察（秒）</th>
                      <th scope="col">条件成立（秒）</th>
                      <th scope="col">结束（秒）</th>
                    </>
                  ) : tracks ? (
                    <>
                      <th scope="col">轨迹标识</th>
                      <th scope="col">分组 / 目标</th>
                      <th scope="col">开始观察（秒）</th>
                      <th scope="col">末次观察（秒）</th>
                      <th scope="col">观察记录（条）</th>
                    </>
                  ) : entities ? (
                    <>
                      {mediaKind === "video" && (
                        <>
                          <th scope="col">视频时间（秒）</th>
                          <th scope="col">原始帧号</th>
                        </>
                      )}
                      <th scope="col">目标名称</th>
                      <th scope="col">目标框（左、上、右、下）</th>
                    </>
                  ) : (
                    <>
                      {mediaKind === "video" && (
                        <th scope="col">视频时间（秒）</th>
                      )}
                      <th scope="col">分组 / 目标</th>
                      <th scope="col">
                        {["boolean", "decision"].includes(result.result_kind)
                          ? "判断"
                          : `数值 / 判断${result.unit ? `（${result.unit}）` : ""}`}
                      </th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((rawItem, index) => {
                  const item = record(rawItem) ? rawItem : {};
                  const meta = metadata(item);
                  const history = trackHistory(tracks ? item : {});
                  return (
                    <tr key={`${offset + index}:${text(item.id) ?? ""}`}>
                      {event ? (
                        <>
                          <td>
                            {text(item.label) ??
                              text(meta.event_name) ??
                              text(item.name) ??
                              text(result.name) ??
                              text(item.event_type) ??
                              "—"}
                          </td>
                          <td>{seconds(meta.qualification_start_time)}</td>
                          <td>
                            {seconds(
                              number(meta.trigger_time) ??
                                number(item.start_time),
                            )}
                          </td>
                          <td>{seconds(item.end_time)}</td>
                        </>
                      ) : tracks ? (
                        <>
                          <td>
                            {text(item.track_id) ??
                              text(meta.track_id) ??
                              text(item.id) ??
                              "—"}
                          </td>
                          <td>{group(item)}</td>
                          <td>
                            {seconds(number(item.start_time) ?? history.start)}
                          </td>
                          <td>
                            {seconds(number(item.end_time) ?? history.end)}
                          </td>
                          <td>{history.observations ?? "—"}</td>
                        </>
                      ) : entities ? (
                        <>
                          {mediaKind === "video" && (
                            <>
                              <td>{seconds(item.timestamp)}</td>
                              <td>{frameIndex(item.frame_index)}</td>
                            </>
                          )}
                          <td>{group(item)}</td>
                          <td>{box(item.bbox)}</td>
                        </>
                      ) : (
                        <>
                          {mediaKind === "video" && (
                            <td>{seconds(item.timestamp)}</td>
                          )}
                          <td>{group(item)}</td>
                          <td>
                            {scalar(item, result.result_kind === "value")}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <nav
            className="runtime-result-pagination"
            aria-label={`${result.name}结果分页`}
          >
            <span>
              第{offset + 1}–{Math.min(offset + pageSize, result.items.length)}
              条 · 第{currentPage + 1}/{pages}页
            </span>
            <Button
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              上一页
            </Button>
            <Button
              disabled={currentPage === pages - 1}
              onClick={() => setPage(currentPage + 1)}
            >
              下一页
            </Button>
          </nav>
        </>
      )}
      <small>
        {mediaKind === "video" && "时间来自原视频记录；"}
        “—”表示未记录或无法读取，不推定缺失值。
        {entities &&
          "框坐标按保存值显示，不做转换；目标记录数不是跨帧去重后的实物数。"}
        {tracks && "轨迹预览不完整时，不推定首末观察时间。"}
        {result.result_kind === "value" &&
          "数组、对象和文字按保存值显示；长内容可在高级证据中查看。"}
      </small>
    </section>
  );
}

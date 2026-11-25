import {
  allAuthoringConditions,
  type AuthoringDraft,
  type AuthoringCompilation,
  type ExecutionSettings,
} from "../../data/authoringApi";
import { Button } from "../ui";
import "./authoring-execution-settings.css";

export const defaultExecutionSettings: ExecutionSettings = {
  sample_fps: 1,
  max_video_seconds: 30,
  max_frames: 60,
  max_side: 1280,
  tile_enabled: false,
  tile_width: 640,
  tile_height: 640,
  overlap_x: 0.2,
  overlap_y: 0.2,
  include_full_frame: true,
  dedup_metric: "instance",
  dedup_threshold: 0.45,
  dedup_keep: "best_localization",
  prompt_override: null,
  repetition_penalty: 1.05,
};

export function AuthoringExecutionSettings({
  document,
  edit,
  compilation,
  onCheck,
}: {
  document: AuthoringDraft;
  edit: (change: (draft: AuthoringDraft) => void) => void;
  compilation?: AuthoringCompilation | null;
  onCheck?: () => void;
}) {
  const settings = {
    ...defaultExecutionSettings,
    ...document.execution_settings,
  };
  const patch = (values: Partial<ExecutionSettings>) =>
    edit((draft) => {
      draft.execution_settings = {
        ...defaultExecutionSettings,
        ...draft.execution_settings,
        ...values,
      };
    });
  const phrases = [
    ...new Set(
      allAuthoringConditions(document.branches)
        .filter(
          (condition) =>
            condition.operator === "ATOM" &&
            condition.capability_id === "target.detect",
        )
        .flatMap((condition) => {
          const custom = condition.parameters.phrases;
          return typeof custom === "string" && custom
            ? [custom]
            : Array.isArray(condition.parameters.targets)
              ? condition.parameters.targets.filter(
                  (value): value is string => typeof value === "string",
                )
              : [];
        }),
    ),
  ];
  const defaultPrompt = phrases.length
    ? `Detect ${phrases.join(", ")}`
    : "先在检测条件中设置目标类别";
  const actualPrompts =
    compilation?.status === "compiled"
      ? (compilation.artifact?.spec.nodes
          .filter((node) => node.op.startsWith("rex.ground@"))
          .map((node) => {
            const targets = Array.isArray(node.params.targets)
              ? node.params.targets
              : [];
            const compiledPhrases = targets.flatMap((target) =>
              target &&
              typeof target === "object" &&
              Array.isArray((target as { phrases?: unknown }).phrases)
                ? (target as { phrases: unknown[] }).phrases.filter(
                    (phrase): phrase is string => typeof phrase === "string",
                  )
                : [],
            );
            const query =
              typeof node.params.query_prompt === "string"
                ? node.params.query_prompt
                : `Detect ${compiledPhrases.join(", ")}`;
            return `${query.trim().replace(/\.$/, "")}. Output the bounding box coordinates in [x0, y0, x1, y1] format.`;
          }) ?? [])
      : null;
  const number = (key: keyof ExecutionSettings, value: string, scale = 1) => {
    if (value === "" || !Number.isFinite(Number(value))) return;
    patch({ [key]: Number(value) / scale });
  };
  const video = document.media_requirement !== "image";
  const advancedSummary = [
    settings.tile_enabled ? "已开启小目标增强" : "小目标增强未开启",
    settings.prompt_override ? "已自定义检测词" : "使用默认检测词",
    ...(settings.repetition_penalty !== defaultExecutionSettings.repetition_penalty
      ? [`防重复强度 ${settings.repetition_penalty}`]
      : []),
  ].join("，");
  return (
    <section className="authoring-execution-settings" aria-label="检测设置">
      <header>
        <h2>检测设置</h2>
        <p>默认设置即可开始。需要看清小目标或减少等待时，再调整下方选项。</p>
      </header>
      <div className="execution-settings-current" aria-label="当前检测设置">
        <strong>当前设置</strong>
        <span>清晰度 {settings.max_side} 像素</span>
        {video && (
          <span>
            每秒 {settings.sample_fps} 帧，最多 {settings.max_video_seconds} 秒
          </span>
        )}
        <span>{advancedSummary}</span>
      </div>
      <section className="execution-settings-section" aria-label="常用检测设置">
        <h3>常用设置</h3>
        <div className="execution-settings-fields execution-settings-common">
          <label>
            图像清晰度（像素）
            <input
              type="number"
              min="256"
              max="4096"
              step="64"
              value={settings.max_side}
              onChange={(event) => number("max_side", event.target.value)}
              aria-label="图像清晰度（像素）"
              aria-describedby="execution-resolution-help"
            />
            <small id="execution-resolution-help">
              按画面长边缩放，默认 1280。调高可保留更多细节，也会增加耗时。
            </small>
          </label>
          {video && (
            <>
              <label>
                每秒检测几帧
                <input
                  type="number"
                  min="0.01"
                  max="10"
                  step="0.5"
                  value={settings.sample_fps}
                  aria-label="每秒检测几帧"
                  onChange={(event) => number("sample_fps", event.target.value)}
                />
                <small>默认每秒 1 帧；提高频率更容易发现短暂变化。</small>
              </label>
              <label>
                本次最多检测多久（秒）
                <input
                  type="number"
                  min="0.1"
                  max="120"
                  step="1"
                  value={settings.max_video_seconds}
                  aria-label="本次最多检测多久（秒）"
                  onChange={(event) =>
                    number("max_video_seconds", event.target.value)
                  }
                />
                <small>达到时长或高级设置中的帧数上限，即停止本次检测。</small>
              </label>
            </>
          )}
        </div>
      </section>
      <details className="execution-settings-section execution-settings-advanced">
        <summary>
          <span>高级设置</span>
          <small>小目标、重复框、模型输出{video ? "及帧数上限" : ""}</small>
        </summary>
        <details
          className="execution-settings-subsection"
          open={settings.tile_enabled || undefined}
        >
          <summary>查看小目标（切片）</summary>
          <label className="execution-setting-check">
            <input
              type="checkbox"
              checked={settings.tile_enabled}
              onChange={(event) =>
                patch({ tile_enabled: event.target.checked })
              }
            />
            启用切片增强
          </label>
          <p>
            把画面分成小块分别检测，适合远处或较小的目标；模型请求与等待时间会增加。
          </p>
          <fieldset
            disabled={!settings.tile_enabled}
            className="execution-settings-fields"
          >
            <label>
              切片宽度（像素）
              <input
                type="number"
                min="128"
                max="2048"
                step="64"
                value={settings.tile_width}
                onChange={(event) => number("tile_width", event.target.value)}
              />
            </label>
            <label>
              切片高度（像素）
              <input
                type="number"
                min="128"
                max="2048"
                step="64"
                value={settings.tile_height}
                onChange={(event) => number("tile_height", event.target.value)}
              />
            </label>
            <label>
              横向覆盖（%）
              <input
                type="number"
                min="0"
                max="80"
                step="5"
                value={Number((settings.overlap_x * 100).toFixed(2))}
                onChange={(event) =>
                  number("overlap_x", event.target.value, 100)
                }
              />
            </label>
            <label>
              纵向覆盖（%）
              <input
                type="number"
                min="0"
                max="80"
                step="5"
                value={Number((settings.overlap_y * 100).toFixed(2))}
                onChange={(event) =>
                  number("overlap_y", event.target.value, 100)
                }
              />
            </label>
            <label className="execution-setting-check execution-settings-full">
              <input
                type="checkbox"
                checked={settings.include_full_frame}
                onChange={(event) =>
                  patch({ include_full_frame: event.target.checked })
                }
              />
              同时保留整图检测
            </label>
          </fieldset>
          <p>
            横向、纵向覆盖是在切片阶段让相邻图片重复覆盖，不决定检测框是否合并。
          </p>
        </details>
        <details className="execution-settings-subsection">
          <summary>重复框处理</summary>
          <p>
            同一个目标被多次框出时，按下方规则保留一个框；不同类别不会因此合并。
          </p>
          <div className="execution-settings-fields">
            <label>
              框去重方式
              <select
                value={settings.dedup_metric}
                onChange={(event) =>
                  patch({
                    dedup_metric: event.target
                      .value as ExecutionSettings["dedup_metric"],
                  })
                }
              >
                <option value="instance">实例级融合（推荐）</option>
                <option value="ios">较小框覆盖（IoS）</option>
                <option value="iou">整体重叠（IoU）</option>
              </select>
            </label>
            <label>
              去重阈值（0–1）
              <input
                type="number"
                min="0"
                max="1"
                step="0.05"
                value={settings.dedup_threshold}
                onChange={(event) =>
                  number("dedup_threshold", event.target.value)
                }
              />
            </label>
            <label className="execution-settings-full">
              重复框保留方式
              <select
                value={settings.dedup_keep}
                onChange={(event) =>
                  patch({
                    dedup_keep: event.target
                      .value as ExecutionSettings["dedup_keep"],
                  })
                }
              >
                <option value="best_localization">保留定位质量更好的框</option>
                <option value="first">保留先出现的框</option>
              </select>
            </label>
          </div>
          <details className="execution-settings-explanation">
            <summary>怎么判断重复，保留哪个框？</summary>
            <ol>
              <li>IoU：交集除以并集，两个框大小、位置接近时更高。</li>
              <li>IoS：交集除以较小框面积，小框被包含时也可能很高。</li>
              <li>
                实例级融合：同帧、同类别、同来源实体，且 IoU 达到阈值；或 IoS ≥
                max(0.8, 阈值)，并且中心距离 ≤ 较小框对角线的 25%。
              </li>
            </ol>
            <p>
              “定位质量更好”按执行层记录的定位质量排序；质量相同时保留先出现的框，不平均框坐标。
            </p>
          </details>
        </details>
        <details className="execution-settings-subsection">
          <summary>防止重复输出</summary>
          <div className="execution-setting-row">
            <label>
              防重复强度（1–2）
              <input
                type="number"
                min="1"
                max="2"
                step="0.05"
                value={settings.repetition_penalty}
                aria-describedby="execution-repetition-help"
                onChange={(event) =>
                  number("repetition_penalty", event.target.value)
                }
              />
            </label>
            <p id="execution-repetition-help">
              默认 1.05。模型反复输出相同坐标、导致检测失败时，可适度提高；可能影响检出，需要重新验证。这是在模型生成时减少重复，与检测后的重复框处理不同。
            </p>
          </div>
        </details>
        <details className="execution-settings-subsection">
          <summary>检测提示词</summary>
          <p>
            通常不用修改。模型漏检或需要比较表达方式时，再调整检测词；这里不会改变画布中的判断规则。
          </p>
          <label>
            当前检测目标短语
            <textarea value={defaultPrompt} readOnly rows={2} />
          </label>
          <p>
            此处只列出显式检测目标，属性与关系补充的检测词以检查后的实际输入为准。
          </p>
          {onCheck && <Button onClick={onCheck}>检查并查看实际提示词</Button>}
          {actualPrompts && (
            <label>
              实际模型完整输入（已检查）
              <textarea
                readOnly
                rows={4}
                value={
                  actualPrompts.length
                    ? actualPrompts.join("\n\n")
                    : "当前计划没有视觉检测节点"
                }
              />
            </label>
          )}
          <label>
            自定义检测提示词（留空使用默认）
            <textarea
              rows={3}
              maxLength={2000}
              value={settings.prompt_override ?? ""}
              placeholder={defaultPrompt}
              onChange={(event) =>
                patch({
                  prompt_override:
                    event.target.value === "" ? null : event.target.value,
                })
              }
            />
          </label>
          <p>
            同一画面的兼容类别共用一次检测。框坐标格式与类别对应由系统校验。
          </p>
          {settings.prompt_override !== null && (
            <Button onClick={() => patch({ prompt_override: null })}>
              恢复默认检测提示词
            </Button>
          )}
        </details>
        {video && (
          <details className="execution-settings-subsection">
            <summary>视频检测上限</summary>
            <div className="execution-setting-row">
              <label>
                最多检测帧数
                <input
                  type="number"
                  min="1"
                  max="300"
                  step="1"
                  value={settings.max_frames}
                  onChange={(event) => number("max_frames", event.target.value)}
                />
              </label>
              <p>
                默认最多 60 帧。视频按实际时间取样，不会对全部原始帧逐帧检测。
              </p>
            </div>
          </details>
        )}
      </details>
      <p className="execution-settings-save-note">
        修改进入草稿。保存并重新检查后，用于下一次检测；不会改变已有结果。
      </p>
    </section>
  );
}

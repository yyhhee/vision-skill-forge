import {
  type AuthoringCapability,
  type AuthoringDraft,
  type AuthoringTime,
  type AuthoringValidity,
} from "../../data/authoringApi";
import { connectionSources } from "../../data/authoringConnections";
import { Button } from "../ui";

export function AuthoringTimeFields({
  name,
  media,
  time,
  validity,
  document,
  catalog,
  ownerRef,
  onTime,
  onValidity,
}: {
  name: string;
  media: string;
  time?: AuthoringTime | null;
  validity?: AuthoringValidity | null;
  document: AuthoringDraft;
  catalog: AuthoringCapability[];
  ownerRef?: string;
  onTime: (value: AuthoringTime) => void;
  onValidity: (value: AuthoringValidity) => void;
}) {
  const current = time ?? { mode: "immediate" };
  const timedEvent = current.mode !== "immediate";
  const sources = connectionSources(document, catalog);
  const ownerType = sources.find(
    (source) => source.ref === ownerRef,
  )?.valueType;
  const canHold =
    media === "video" && !timedEvent && ownerType === "condition_set";
  const validityNeedsRepair =
    !!validity &&
    (validity.mode === "until_end" ||
      (validity.mode === "hold" && !canHold) ||
      (validity.mode === "current_frame" && validity.seconds != null));
  const scope = current.identity_scope ?? "global";
  const patch = (value: Partial<AuthoringTime>) =>
    onTime({ ...current, ...value });
  const options =
    scope === "region"
      ? document.resources
          .filter((r) => r.resource_type === "region" && r.media_types.some((kind) => kind === media))
          .map((r) => ({ id: `resource:${r.key}`, name: r.name }))
      : sources
          .filter((source) =>
            source.ref.startsWith("condition:") && source.mediaType === media &&
            (scope === "object"
              ? ["track_set", "entity_set"].includes(source.valueType)
              : scope === "track" && source.valueType === "track_set"),
          )
          .sort((first, second) =>
            Number(second.valueType === "track_set") - Number(first.valueType === "track_set"),
          )
          .map((source) => ({
            id: source.ref,
            name: source.name + (source.valueType === "track_set" ? "（视频轨迹）" : ""),
          }));
  const selectedIdentity = sources.find(
    (source) => source.ref === current.identity_source_ref,
  );
  return (
    <details className="authoring-time">
      <summary>时间与有效期 · {name}</summary>
      <p>
        仅作用于「{name}」。条件与分支分别计时，不会自动相加。保存并检查后，视频运行按实际采样时间判断。
      </p>
      <label>
        满足多久才成立
        <select
          value={current.mode}
          onChange={(e) => {
            const mode = e.target.value;
            onTime(mode === "immediate" ? { mode, identity_scope: "global" } : {
              ...current, mode,
              duration_seconds: mode === "ratio" ? null : current.duration_seconds,
              observation_window_seconds: mode === "continuous" ? null : current.observation_window_seconds,
              required_ratio: mode === "ratio" ? current.required_ratio ?? 1 : 1,
              allowed_gap_seconds: mode === "continuous" ? current.allowed_gap_seconds ?? 0 : 0,
            });
          }}
        >
          {[
            ["immediate", "当前画面满足即可"],
            ["continuous", "连续满足"],
            ["cumulative", "窗口内累计满足"],
            ["ratio", "窗口内满足比例"],
          ].map(([value, label]) => (
            <option
              key={value}
              value={value}
              disabled={media === "image" && value !== "immediate"}
            >
              {label}
            </option>
          ))}
        </select>
      </label>
      {["continuous", "cumulative"].includes(current.mode) && (
        <label>
          持续或累计时长（秒）
          <input
            type="number"
            min="0.1"
            step="0.1"
            value={current.duration_seconds ?? ""}
            onChange={(e) =>
              patch({
                duration_seconds: e.target.value
                  ? Number(e.target.value)
                  : null,
              })
            }
          />
        </label>
      )}
      {["cumulative", "ratio"].includes(current.mode) && (
        <label>
          观察窗口（秒）
          <input
            type="number"
            min="0.1"
            step="0.1"
            value={current.observation_window_seconds ?? ""}
            onChange={(e) =>
              patch({
                observation_window_seconds: e.target.value
                  ? Number(e.target.value)
                  : null,
              })
            }
          />
        </label>
      )}
      {current.mode === "ratio" && (
        <label>
          窗口满足比例（%）
          <input
            type="number"
            min="0"
            max="100"
            value={(current.required_ratio ?? 1) * 100}
            onChange={(e) =>
              patch({ required_ratio: Number(e.target.value) / 100 })
            }
          />
        </label>
      )}
      {current.mode !== "immediate" && (
        <>
          {current.mode === "continuous" && <label>
            允许短暂中断（秒）
            <input
              type="number"
              min="0"
              value={current.allowed_gap_seconds ?? 0}
              onChange={(e) =>
                patch({ allowed_gap_seconds: Number(e.target.value) })
              }
            />
          </label>}
          <label>
            按什么分别计时
            <select
              value={scope}
              onChange={(e) => patch({ identity_scope: e.target.value, identity_source_ref: null })}
            >
              <option value="global">当前媒体整体</option>
              <option value="object">同一目标</option>
              <option value="track">同一视频轨迹</option>
              <option value="region">同一标注区域</option>
              {scope === "pair" && (
                <option value="pair" disabled>
                  原目标对配置（待接入）
                </option>
              )}
            </select>
          </label>
          {scope !== "global" && (
            <label>
              计时对象或区域
              <select
                value={current.identity_source_ref ?? ""}
                onChange={(e) => patch({ identity_source_ref: e.target.value })}
              >
                <option value="">请选择明确来源</option>
                {!!current.identity_source_ref &&
                  !options.some(
                    (o) => o.id === current.identity_source_ref,
                  ) && (
                    <option value={current.identity_source_ref}>
                      原来源不可用（保留待修正）
                    </option>
                  )}
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {scope === "object" && (
            <p>
              跨帧判断同一个目标，需要稳定的轨迹身份。优先选择已有视频轨迹；每帧独立检测框不能用于持续计时。
            </p>
          )}
          {scope === "object" && selectedIdentity?.valueType === "entity_set" && (
            <p role="status">
              已选择目标结果，仍需检查它是否保留轨迹身份。若来自独立检测，请先添加跟踪，再选择该轨迹或保留其身份的目标结果；系统不会自动替换当前来源。
            </p>
          )}
        </>
      )}
      <label>
        成立后有效多久
        <select
          value={validity?.mode ?? "current_frame"}
          onChange={(e) =>
            onValidity(e.target.value === "hold" ? { mode: "hold", seconds: validity?.seconds } : { mode: e.target.value as AuthoringValidity["mode"] })
          }
        >
          <option value="current_frame">
            {timedEvent ? "按事件起止时间有效" : "仅当前画面"}
          </option>
          <option value="hold" disabled={!canHold}>
            再保持一段时间
          </option>
          <option value="until_end" disabled>
            到当前媒体结束（尚未接入运行）
          </option>
        </select>
      </label>
      {timedEvent && (
        <p>
          达到时间要求后会产生事件，按事件自身的起止时间有效，不再追加保持时长。
        </p>
      )}
      {media === "video" && !timedEvent && !canHold && (
        <p>此步骤尚未确认可保持的判断结果，暂不能新增保持时长。目标列表、轨迹和事件不能直接追加保持。</p>
      )}
      {validityNeedsRepair && (
        <div role="status">
          <p>原有效期配置已保留，此步骤不能使用该设置。请明确恢复后再检查。</p>
          <Button onClick={() => onValidity({ mode: "current_frame" })}>
            {timedEvent ? "改为按事件起止时间有效" : "取消不适用的保持设置"}
          </Button>
        </div>
      )}
      {validity?.mode === "hold" && (
        <label>
          成立后保持（秒）
          <input
            type="number"
            disabled={!canHold}
            min="0.1"
            step="0.1"
            value={validity.seconds ?? ""}
            onChange={(e) =>
              onValidity({
                ...validity,
                seconds: e.target.value ? Number(e.target.value) : null,
              })
            }
          />
        </label>
      )}
    </details>
  );
}

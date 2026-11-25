import type { AuthoringCompilation } from "../../data/authoringApi";
import { Button } from "../ui";

/** Shared configuration requirements beside image/video start controls. */
export function RunConfigurationBlockers({
  dirty,
  compilation,
  disabled,
  onPrepare,
  onResolveIssue,
}: {
  dirty: boolean;
  compilation: AuthoringCompilation | null;
  disabled: boolean;
  onPrepare?: () => void;
  onResolveIssue?: (target: string) => void;
}) {
  if (!dirty && compilation?.status === "compiled") return null;
  const issues = compilation?.status === "blocked" ? compilation.issues : [];
  const unique = issues.filter(
    (issue, index) =>
      issues.findIndex(
        (other) =>
          other.target === issue.target && other.message === issue.message,
      ) === index,
  );
  const groups = [...new Set(unique.map((issue) => issue.target))].map(
    (target) => ({
      target,
      entries: unique.filter((issue) => issue.target === target),
    }),
  );
  return (
    <li>
      <span>
        {dirty
          ? "有未保存修改，需先保存并检查当前配置。"
          : compilation?.status === "blocked"
            ? "配置检查未通过，请处理以下问题后重新检查。"
            : "当前配置尚未检查。"}
      </span>
      {onPrepare && (
        <Button disabled={disabled} onClick={onPrepare}>
          {dirty ? "先保存并检查" : "先检查配置"}
        </Button>
      )}
      {!!unique.length && (
        <ul aria-label="阻断检测的配置问题">
          {groups.map(({ target, entries }) => (
            <li key={target}>
              <span>{entries[0].message}</span>
              {onResolveIssue && target && (
                <Button
                  disabled={disabled}
                  onClick={() => onResolveIssue(target)}
                >
                  去处理
                </Button>
              )}
              {entries.length > 1 && (
                <details>
                  <summary>其它检查信息（{entries.length - 1}）</summary>
                  <ul>
                    {entries.slice(1).map((issue) => (
                      <li key={issue.message}>{issue.message}</li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

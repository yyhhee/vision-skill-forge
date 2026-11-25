/** All ordinary navigation uses real authoring pages, never local simulation. */
export function authoringPageUrl(label: string): string {
  return label === "模型接入"
    ? "/settings/models"
    : label === "能力管理"
      ? "/settings/capabilities"
      : label === "运行记录"
        ? "/runs"
        : "/skills";
}

/** Retained visual baselines can only run with a deliberate developer build flag. */
export function prototypeQaAllowed(
  qaFlag: unknown,
  unifiedFlag: unknown,
  fixture: string,
  legacy: string | null,
): boolean {
  return qaFlag === "1" && (unifiedFlag === "0" || !!fixture || legacy === "1");
}

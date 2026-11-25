import type { AuthoringDraft } from "./authoringApi";

/** Compare JSON content, ignoring object field order but preserving rule/step order. */
export function authoringInputKey(document: AuthoringDraft | null): string {
  return JSON.stringify(document, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(fields)
        .sort()
        .map((key) => [key, fields[key]]),
    );
  });
}

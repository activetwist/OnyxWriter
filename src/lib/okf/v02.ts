import type { Frontmatter, FrontmatterValue, OkfActorEvent, OkfSource } from "./types";

export const OKF_V02_STATUS_VALUES = ["draft", "stable", "deprecated"] as const;
export type OkfStatus = (typeof OKF_V02_STATUS_VALUES)[number];

export function isPlainMapping(value: unknown): value is Record<string, FrontmatterValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isActor(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value || !value) return false;
  return /^(?:human:[^\s:]+|process:[^\s:]+|[^\s/:]+\/[^\s/]+)$/.test(value);
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function isIsoDateTime(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value));
}

export function normalizeVerified(value: unknown): OkfActorEvent[] {
  if (value === undefined || value === null) return [];
  const entries = Array.isArray(value) ? value : [value];
  return entries.filter(isPlainMapping).map((entry) => ({
    by: typeof entry.by === "string" ? entry.by : "",
    ...(typeof entry.at === "string" ? { at: entry.at } : {}),
  }));
}

export function normalizeSources(value: unknown): OkfSource[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isPlainMapping).map((entry) => ({
    resource: typeof entry.resource === "string" ? entry.resource : "",
    ...(typeof entry.id === "string" ? { id: entry.id } : {}),
    ...(typeof entry.title === "string" ? { title: entry.title } : {}),
    ...(typeof entry.author === "string" ? { author: entry.author } : {}),
    ...(typeof entry.usage_count === "number" ? { usage_count: entry.usage_count } : {}),
    ...(typeof entry.last_modified === "string" ? { last_modified: entry.last_modified } : {}),
    ...(isPlainMapping(entry.usage_window) && typeof entry.usage_window.from === "string" && typeof entry.usage_window.to === "string"
      ? { usage_window: { from: entry.usage_window.from, to: entry.usage_window.to } }
      : {}),
  }));
}

export function normalizedV02Metadata(frontmatter: Frontmatter): {
  generated?: OkfActorEvent;
  verified: OkfActorEvent[];
  sources: OkfSource[];
  status: OkfStatus;
  staleAfter?: string;
} {
  const generated = isPlainMapping(frontmatter.generated)
    ? {
        by: typeof frontmatter.generated.by === "string" ? frontmatter.generated.by : "",
        ...(typeof frontmatter.generated.at === "string" ? { at: frontmatter.generated.at } : {}),
      }
    : undefined;
  const status = typeof frontmatter.status === "string" && OKF_V02_STATUS_VALUES.includes(frontmatter.status as OkfStatus)
    ? (frontmatter.status as OkfStatus)
    : "stable";
  return {
    generated,
    verified: normalizeVerified(frontmatter.verified),
    sources: normalizeSources(frontmatter.sources),
    status,
    ...(typeof frontmatter.stale_after === "string" ? { staleAfter: frontmatter.stale_after } : {}),
  };
}

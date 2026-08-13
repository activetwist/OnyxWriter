import { OkfParseError, parseOkfDocument } from "./frontmatter";
import { extractMarkdownLinks } from "./links";
import type { OkfDiagnostic, OkfDocument, ValidationResult } from "./types";
import { isActor, isIsoDate, isIsoDateTime, isPlainMapping, normalizeVerified, OKF_V02_STATUS_VALUES } from "./v02";

export function validateOkfText(path: string, raw: string, knownPaths: Set<string> = new Set()): ValidationResult {
  try {
    return validateOkfDocument(parseOkfDocument(path, raw), knownPaths);
  } catch (error) {
    const message = error instanceof OkfParseError ? error.message : String(error);
    return result([{ severity: "error", code: "parse", message, path }], []);
  }
}

export function validateOkfDocument(document: OkfDocument, knownPaths: Set<string> = new Set()): ValidationResult {
  const errors: OkfDiagnostic[] = [];
  const warnings: OkfDiagnostic[] = [];
  const name = document.path.split("/").pop() ?? document.path;

  if (document.kind === "concept") {
    if (!document.hasFrontmatter) {
      errors.push({ severity: "error", code: "frontmatter.missing", message: "Concept documents require YAML frontmatter.", path: document.path });
    }
    if (!stringValue(document.frontmatter.type)) {
      errors.push({ severity: "error", code: "frontmatter.type.required", message: "Concept frontmatter must include a non-empty type field.", path: document.path });
    }
    for (const key of ["title", "description", "resource"]) {
      if (!stringValue(document.frontmatter[key])) {
        warnings.push({ severity: "warning", code: `frontmatter.${key}.recommended`, message: `${key} is recommended for authoring quality.`, path: document.path });
      }
    }
    if (document.frontmatter.tags === undefined) {
      warnings.push({ severity: "warning", code: "frontmatter.tags.recommended", message: "tags is recommended for authoring quality.", path: document.path });
    } else if (!Array.isArray(document.frontmatter.tags) || document.frontmatter.tags.some((tag) => !stringValue(tag))) {
      warnings.push({ severity: "warning", code: "frontmatter.tags.shape", message: "tags should be a YAML list of short strings.", path: document.path });
    }
    validateV02Families(document, errors, warnings);
  }

  if (document.kind === "index") {
    const isRootIndex = document.path === "index.md";
    if (document.hasFrontmatter && !isRootIndex) {
      errors.push({ severity: "error", code: "index.frontmatter", message: "Only the bundle-root index.md may declare frontmatter.", path: document.path });
    }
    if (isRootIndex && document.hasFrontmatter && document.frontmatter.okf_version && !["0.1", "0.2"].includes(String(document.frontmatter.okf_version))) {
      warnings.push({ severity: "warning", code: "index.okf_version.unknown", message: "Unknown OKF version; attempting best-effort consumption.", path: document.path });
    }
  }

  if (document.kind === "log" && document.hasFrontmatter) {
    errors.push({ severity: "error", code: "log.frontmatter", message: "log.md files do not support frontmatter.", path: document.path });
  }

  if (name === "log.md") {
    for (const line of document.body.split("\n")) {
      if (/^## /.test(line) && !/^## \d{4}-\d{2}-\d{2}$/.test(line.trim())) {
        errors.push({ severity: "error", code: "log.date", message: "log.md date headings must use YYYY-MM-DD.", path: document.path });
      }
    }
  }

  for (const link of extractMarkdownLinks(document.body, document.path, knownPaths)) {
    if (link.broken) {
      warnings.push({ severity: "warning", code: "link.broken", message: `Internal link target is not present: ${link.href}`, path: document.path });
    }
  }

  return result(errors, warnings);
}

function validateV02Families(document: OkfDocument, errors: OkfDiagnostic[], warnings: OkfDiagnostic[]): void {
  const value = document.frontmatter;
  if (value.generated === undefined) {
    warnings.push({ severity: "warning", code: "frontmatter.generated.recommended", message: "generated is recommended for v0.2 authoring quality.", path: document.path });
  } else if (!isPlainMapping(value.generated)) {
    errors.push({ severity: "error", code: "frontmatter.generated.shape", message: "generated must be a mapping with by and optional at.", path: document.path });
  } else {
    if (!isActor(value.generated.by)) errors.push({ severity: "error", code: "frontmatter.generated.by.required", message: "generated.by must identify an explicit OKF actor.", path: document.path });
    if (value.generated.at === undefined) warnings.push({ severity: "warning", code: "frontmatter.generated.at.recommended", message: "generated.at is recommended for freshness decisions.", path: document.path });
    else if (!isIsoDateTime(value.generated.at)) errors.push({ severity: "error", code: "frontmatter.generated.at.shape", message: "generated.at must be an ISO 8601 datetime.", path: document.path });
  }

  if (value.verified !== undefined) {
    const rawEntries = Array.isArray(value.verified) ? value.verified : [value.verified];
    const entries = normalizeVerified(value.verified);
    if (!rawEntries.length || entries.length !== rawEntries.length) {
      errors.push({ severity: "error", code: "frontmatter.verified.shape", message: "verified must be a mapping or list of mappings.", path: document.path });
    } else {
      entries.forEach((entry, index) => {
        if (!isActor(entry.by)) errors.push({ severity: "error", code: "frontmatter.verified.by.required", message: `verified[${index}].by must identify an OKF actor.`, path: document.path });
        if (!entry.at || !isIsoDateTime(entry.at)) errors.push({ severity: "error", code: "frontmatter.verified.at.required", message: `verified[${index}].at must be an ISO 8601 datetime.`, path: document.path });
      });
    }
  }

  if (value.sources !== undefined) {
    if (!Array.isArray(value.sources)) {
      errors.push({ severity: "error", code: "frontmatter.sources.shape", message: "sources must be a list.", path: document.path });
    } else {
      value.sources.forEach((source, index) => {
        if (!isPlainMapping(source) || !stringValue(source.resource)) {
          errors.push({ severity: "error", code: "frontmatter.sources.resource.required", message: `sources[${index}].resource is required.`, path: document.path });
          return;
        }
        if (source.usage_count !== undefined && (typeof source.usage_count !== "number" || source.usage_count < 0)) {
          errors.push({ severity: "error", code: "frontmatter.sources.usage_count.shape", message: `sources[${index}].usage_count must be a non-negative number.`, path: document.path });
        }
        if (source.last_modified !== undefined && !isIsoDate(source.last_modified)) {
          errors.push({ severity: "error", code: "frontmatter.sources.last_modified.shape", message: `sources[${index}].last_modified must use YYYY-MM-DD.`, path: document.path });
        }
        validateUsageWindow(source.usage_window, `sources[${index}].usage_window`, document.path, errors);
      });
    }
  }
  validateUsageWindow(value.usage_window, "usage_window", document.path, errors);

  if (value.status !== undefined && (typeof value.status !== "string" || !OKF_V02_STATUS_VALUES.includes(value.status as never))) {
    errors.push({ severity: "error", code: "frontmatter.status.shape", message: "status must be draft, stable, or deprecated.", path: document.path });
  }
  if (value.stale_after !== undefined && !isIsoDate(value.stale_after)) {
    errors.push({ severity: "error", code: "frontmatter.stale_after.shape", message: "stale_after must use YYYY-MM-DD.", path: document.path });
  }
}

function validateUsageWindow(value: unknown, label: string, path: string, errors: OkfDiagnostic[]): void {
  if (value === undefined) return;
  if (!isPlainMapping(value) || !isIsoDate(value.from) || !isIsoDate(value.to)) {
    errors.push({ severity: "error", code: "frontmatter.usage_window.shape", message: `${label} must contain absolute from and to dates.`, path });
  }
}

function stringValue(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function result(errors: OkfDiagnostic[], warnings: OkfDiagnostic[], notices: OkfDiagnostic[] = []): ValidationResult {
  return { errors, warnings, notices };
}

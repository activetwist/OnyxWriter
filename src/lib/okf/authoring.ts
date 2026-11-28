import { parseOkfDocument, serializeOkfDocument } from "./frontmatter";
import { validateActor } from "./actor";
import { isGovernedOkfVersion } from "./capabilities";
import type { Frontmatter, OkfDeclaredVersion, OkfSource } from "./types";
import { isIsoDate, isIsoDateTime, OKF_V02_STATUS_VALUES, type OkfStatus } from "./v02";

export interface OkfMetadataInput {
  verified?: Array<{ by: string; at: string }>;
  sources?: OkfSource[];
  usageWindow?: { from: string; to: string };
  status?: OkfStatus;
  staleAfter?: string;
}

export function generatedStamp(actor: string, at = new Date().toISOString()): { by: string; at: string } {
  const by = validateActor(actor);
  if (!isIsoDateTime(at)) throw new Error("generated.at must be an ISO 8601 datetime.");
  return { by, at };
}

export function authorV02Document(path: string, raw: string, actor: string, at = new Date().toISOString()): string {
  const document = parseOkfDocument(path, raw);
  if (document.kind !== "concept") return raw;
  document.frontmatter.generated = generatedStamp(actor, at);
  return serializeOkfDocument(document);
}

export function prepareDocumentForWrite(
  path: string,
  raw: string,
  declaredVersion: OkfDeclaredVersion,
  actor: string,
  at = new Date().toISOString(),
): string {
  if (declaredVersion === "unknown") {
    // Refuse rather than silently write a concept without provenance into a bundle whose OKF version we cannot author.
    if (parseOkfDocument(path, raw).kind === "concept") {
      throw new Error("This bundle declares an OKF version Onyx Writer cannot author (version_unsupported). Nothing was written.");
    }
    return raw;
  }
  if (!isGovernedOkfVersion(declaredVersion)) return raw;
  return authorV02Document(path, raw, actor, at);
}

export function applyV02Metadata(path: string, raw: string, actor: string, input: OkfMetadataInput, at = new Date().toISOString()): string {
  const document = parseOkfDocument(path, raw);
  if (document.kind !== "concept") throw new Error("OKF v0.2 metadata applies to concept documents only.");
  document.frontmatter.generated = generatedStamp(actor, at);

  if (input.verified !== undefined) {
    document.frontmatter.verified = input.verified.map((event) => {
      const by = validateActor(event.by);
      if (!isIsoDateTime(event.at)) throw new Error("Each verified.at value must be an ISO 8601 datetime.");
      return { by, at: event.at };
    });
  }
  if (input.sources !== undefined) {
    document.frontmatter.sources = input.sources.map((source) => {
      if (!source.resource.trim()) throw new Error("Each source requires resource.");
      if (source.last_modified !== undefined && !isIsoDate(source.last_modified)) throw new Error("Source last_modified must use YYYY-MM-DD.");
      return source as unknown as Frontmatter[string];
    });
  }
  if (input.usageWindow !== undefined) {
    if (!isIsoDate(input.usageWindow.from) || !isIsoDate(input.usageWindow.to)) throw new Error("usage_window requires YYYY-MM-DD from and to values.");
    document.frontmatter.usage_window = input.usageWindow;
  }
  if (input.status !== undefined) {
    if (!OKF_V02_STATUS_VALUES.includes(input.status)) throw new Error("status must be draft, stable, or deprecated.");
    document.frontmatter.status = input.status;
  }
  if (input.staleAfter !== undefined) {
    if (input.staleAfter && !isIsoDate(input.staleAfter)) throw new Error("stale_after must use YYYY-MM-DD.");
    if (input.staleAfter) document.frontmatter.stale_after = input.staleAfter;
    else delete document.frontmatter.stale_after;
  }
  return serializeOkfDocument(document);
}

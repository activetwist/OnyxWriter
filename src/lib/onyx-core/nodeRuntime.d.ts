export class OnyxCoreError extends Error {
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>);
}

export const MANAGED_FRONTMATTER_FIELDS: readonly ["resource", "tags", "verified", "sources", "usage_window", "status", "stale_after"];
export const OKF_READ_VERSIONS: readonly ["0.1", "0.2", "0.3"];
export const OKF_AUTHOR_VERSION: "0.3";
export const OKF_GOVERNED_VERSIONS: readonly ["0.2", "0.3"];
export function isGovernedOkfVersion(version: string): boolean;
export function assertAuthorableVersion(declaredVersion: string, relativePath: string): void;
export const OKF_CAPABILITIES: {
  readonly reads: readonly ["0.1", "0.2", "0.3"];
  readonly authors: "0.3";
  readonly preservesUnknownFrontmatter: true;
  readonly explicitActorRequired: true;
};

export interface FrontmatterParseError {
  code: "parse";
  message: string;
}

export interface ReadDocumentResult {
  path: string;
  contents: string;
  hash: string;
  mtimeMs: number;
  frontmatter: Record<string, unknown> | null;
  frontmatterError?: FrontmatterParseError;
}

export interface UpdateDocumentOptions extends Record<string, unknown> {
  actor: string;
  caller?: string;
  expectedHash?: string;
  expectedMtimeMs?: number;
  generated?: { by?: string; at?: string };
  now?: string;
  resource?: unknown;
  tags?: unknown;
  verified?: unknown;
  sources?: unknown;
  usageWindow?: unknown;
  usage_window?: unknown;
  status?: unknown;
  staleAfter?: unknown;
  stale_after?: unknown;
  unsetFields?: Array<(typeof MANAGED_FRONTMATTER_FIELDS)[number]>;
}

export interface DocumentMutationResult {
  ok: true;
  document: ReadDocumentResult;
}

export interface RecordedChange {
  timestamp: string;
  caller: string;
  actor: string | null;
  actorSource: "audit.actor" | "legacy-unavailable";
  operation: string;
  path: string;
  targetPath?: string;
  classification: "substantive" | "maintenance";
  result?: unknown;
  code?: unknown;
  removedFields?: unknown;
}

export interface ChangeQueryResult {
  ok: true;
  since: { kind: "iso" | "cursor"; value: string };
  changes: RecordedChange[];
  counts: { total: number; substantive: number; maintenance: number };
  nextCursor: string;
}

export interface InboundImpact {
  sourcePath: string;
  sourceKind: "document" | "system";
  targetPath: string;
  relation: string;
  graphEdgeKind: string;
  matchedPath: string;
  label?: string;
  broken?: boolean;
}

export interface ImpactChange extends RecordedChange {
  inbound: InboundImpact[];
}

export interface ImpactQueryResult extends Omit<ChangeQueryResult, "changes"> {
  changes: ImpactChange[];
  impactMode: "current-graph";
}

export function bundleInfo(root: string): Promise<Record<string, unknown>>;
export function listBundleTree(root: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function validateBundle(root: string): Promise<{ ok: boolean; diagnostics: Array<Record<string, unknown>> }>;
export function changesSince(root: string, since: string): Promise<ChangeQueryResult>;
export function impactSince(root: string, since: string): Promise<ImpactQueryResult>;
export function readDocument(root: string, relativePath: string): Promise<ReadDocumentResult>;
export function createDocument(root: string, relativePath: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function updateDocument(root: string, relativePath: string, contents: string, options?: UpdateDocumentOptions): Promise<DocumentMutationResult>;
export function movePath(root: string, fromPath: string, toPath: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function renamePath(root: string, relativePath: string, newName: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function deletePath(root: string, relativePath: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function refreshManagedIndexes(root: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function checkLinks(root: string): Promise<{ ok: boolean; links: Array<Record<string, unknown>>; broken: Array<Record<string, unknown>> }>;
export function graphSummary(root: string): Promise<{ nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> }>;
export function hashText(value: string): string;
export function declaredOkfVersion(rawRootIndex?: string): "0.1" | "0.2" | "0.3" | "undeclared" | "unknown";
export function normalizeVerified(value: unknown): Array<{ by: string; at?: string }>;
export function validateOkfText(relativePath: string, raw: string, knownPaths?: Set<string>): {
  errors: Array<Record<string, unknown>>;
  warnings: Array<Record<string, unknown>>;
  notices: Array<Record<string, unknown>>;
};
export function prepareStandaloneV02Document(relativePath: string, raw: string, options: Record<string, unknown>): string;
export function patchStandaloneFrontmatterFields(relativePath: string, raw: string, changes: Record<string, unknown>, deletions?: string[]): string;
export function replaceStandaloneDocumentBody(currentRaw: string, nextBody: string): string;

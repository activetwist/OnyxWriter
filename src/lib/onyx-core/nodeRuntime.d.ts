export class OnyxCoreError extends Error {
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>);
}

export const OKF_READ_VERSIONS: readonly ["0.1", "0.2"];
export const OKF_AUTHOR_VERSION: "0.2";
export const OKF_CAPABILITIES: {
  readonly reads: readonly ["0.1", "0.2"];
  readonly authors: "0.2";
  readonly preservesUnknownFrontmatter: true;
  readonly explicitActorRequired: true;
};

export function bundleInfo(root: string): Promise<Record<string, unknown>>;
export function listBundleTree(root: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function validateBundle(root: string): Promise<{ ok: boolean; diagnostics: Array<Record<string, unknown>> }>;
export function readDocument(root: string, relativePath: string): Promise<{ path: string; contents: string; hash: string; mtimeMs: number }>;
export function createDocument(root: string, relativePath: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function updateDocument(root: string, relativePath: string, contents: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function movePath(root: string, fromPath: string, toPath: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function renamePath(root: string, relativePath: string, newName: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function deletePath(root: string, relativePath: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function refreshManagedIndexes(root: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function checkLinks(root: string): Promise<{ ok: boolean; links: Array<Record<string, unknown>>; broken: Array<Record<string, unknown>> }>;
export function graphSummary(root: string): Promise<{ nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> }>;
export function hashText(value: string): string;
export function declaredOkfVersion(rawRootIndex?: string): "0.1" | "0.2" | "undeclared" | "unknown";
export function normalizeVerified(value: unknown): Array<{ by: string; at?: string }>;
export function validateOkfText(relativePath: string, raw: string, knownPaths?: Set<string>): {
  errors: Array<Record<string, unknown>>;
  warnings: Array<Record<string, unknown>>;
  notices: Array<Record<string, unknown>>;
};
export function prepareStandaloneV02Document(relativePath: string, raw: string, options: Record<string, unknown>): string;
export function patchStandaloneFrontmatterFields(relativePath: string, raw: string, changes: Record<string, unknown>, deletions?: string[]): string;
export function replaceStandaloneDocumentBody(currentRaw: string, nextBody: string): string;

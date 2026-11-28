export type FrontmatterValue =
  | string
  | number
  | boolean
  | null
  | FrontmatterValue[]
  | { [key: string]: FrontmatterValue };

export type Frontmatter = Record<string, FrontmatterValue>;

export type OkfDocumentKind = "concept" | "index" | "log";

export interface OkfDocument {
  path: string;
  kind: OkfDocumentKind;
  frontmatter: Frontmatter;
  body: string;
  raw: string;
  hasFrontmatter: boolean;
  /** Exact YAML text as read, used to preserve untouched extension fields. */
  frontmatterSource?: string;
  /** Parsed snapshot corresponding to frontmatterSource. */
  originalFrontmatter?: Frontmatter;
  /** Exact text between the closing delimiter and the Markdown body. */
  frontmatterSuffix?: string;
  lineEnding?: "\n" | "\r\n";
}

export type OkfDeclaredVersion = "0.1" | "0.2" | "0.3" | "undeclared" | "unknown";

export interface OkfActorEvent {
  by: string;
  at?: string;
}

export interface OkfSource {
  resource: string;
  id?: string;
  title?: string;
  author?: string;
  usage_count?: number;
  last_modified?: string;
  usage_window?: { from: string; to: string };
}

export type OkfSeverity = "error" | "warning" | "info";

export interface OkfDiagnostic {
  severity: OkfSeverity;
  code: string;
  message: string;
  path?: string;
}

export interface ValidationResult {
  errors: OkfDiagnostic[];
  warnings: OkfDiagnostic[];
  notices: OkfDiagnostic[];
}

export interface OkfLink {
  href: string;
  label: string;
  kind: "bundle-absolute" | "relative" | "external" | "anchor" | "other";
  targetPath?: string;
  broken?: boolean;
}

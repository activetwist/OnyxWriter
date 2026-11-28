export const OKF_MIGRATION_VERSION: number;
export const OKF_TIMESTAMP_MODES: readonly ["leave", "authorship", "review"];

export class OnyxMigrationError extends Error {
  code: string;
  details: Record<string, unknown>;
}

export interface OkfMigrationPlan {
  ok: true;
  dryRun: true;
  planHash: string;
  rootPath: string;
  fromVersion: "0.1" | "0.2";
  toVersion: "0.2" | "0.3";
  timestampMode: "leave" | "authorship" | "review";
  actor: string;
  caller: string;
  plannedAt: string;
  perDocument: Record<string, "leave" | "authorship" | "review">;
  /** Git HEAD recorded at plan time when the root is inside a clean git work tree; null otherwise. */
  git: { head: string | null } | null;
  sourceFiles: Array<{ path: string; bytes: number; sha256: string }>;
  sourceAggregateHash: string;
  defaultRecoveryDirectory: string;
  changes: Array<Record<string, unknown>>;
  summary: Record<string, number>;
  /** 0.1 -> 0.2 plans only. */
  ambiguousCitations?: Array<{ path: string; citation: string }>;
  /** 0.2 -> 0.3 plans only: findings that need judgement and are reported, never written. */
  reportOnly?: OkfMigrationReportOnly;
}

export interface OkfMigrationReportOnly {
  rootMetadataMissing: string[];
  deprecatedWithoutSupersededBy: string[];
  listSupersededBy: string[];
  dateTimesWithoutOffset: Array<{ path: string; field: string }>;
  trustTierLoss: string[];
}

export function planOkfMigration(root: string, options?: Record<string, unknown>): Promise<OkfMigrationPlan>;
export function applyOkfMigration(root: string, plan: OkfMigrationPlan, options: Record<string, unknown>): Promise<Record<string, unknown>>;
export function restoreOkfMigration(recoveryDirectory: string, targetRoot: string): Promise<Record<string, unknown>>;
export function verifyRecoveryCopy(recoveryDirectory: string): Promise<Record<string, unknown>>;

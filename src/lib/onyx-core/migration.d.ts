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
  fromVersion: "0.1";
  toVersion: "0.2";
  timestampMode: "leave" | "authorship" | "review";
  actor: string;
  caller: string;
  plannedAt: string;
  perDocument: Record<string, "leave" | "authorship" | "review">;
  sourceFiles: Array<{ path: string; bytes: number; sha256: string }>;
  sourceAggregateHash: string;
  defaultRecoveryDirectory: string;
  changes: Array<Record<string, unknown>>;
  summary: Record<string, number>;
  ambiguousCitations: Array<{ path: string; citation: string }>;
}

export function planOkfMigration(root: string, options?: Record<string, unknown>): Promise<OkfMigrationPlan>;
export function applyOkfMigration(root: string, plan: OkfMigrationPlan, options: Record<string, unknown>): Promise<Record<string, unknown>>;
export function restoreOkfMigration(recoveryDirectory: string, targetRoot: string): Promise<Record<string, unknown>>;
export function verifyRecoveryCopy(recoveryDirectory: string): Promise<Record<string, unknown>>;

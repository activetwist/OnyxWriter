import { invoke } from "@tauri-apps/api/core";

export type TimestampMigrationMode = "leave" | "authorship" | "review";

export interface OkfMigrationPlan {
  ok: true;
  dryRun: true;
  planHash: string;
  rootPath: string;
  fromVersion: "0.1" | "0.2";
  toVersion: "0.2" | "0.3";
  timestampMode: TimestampMigrationMode;
  actor: string | null;
  plannedAt: string;
  defaultRecoveryDirectory: string;
  summary: Record<string, number>;
  changes: Array<{ path: string; reasons: string[] }>;
  ambiguousCitations?: Array<{ path: string; citation: string }>;
  reportOnly?: {
    rootMetadataMissing: string[];
    deprecatedWithoutSupersededBy: string[];
    listSupersededBy: string[];
    dateTimesWithoutOffset: Array<{ path: string; field: string }>;
    trustTierLoss: string[];
  };
}

export async function planDesktopOkfMigration(
  root: string,
  timestampMode: TimestampMigrationMode,
  actor: string,
  perDocument: Record<string, TimestampMigrationMode> = {},
): Promise<OkfMigrationPlan> {
  return invoke<OkfMigrationPlan>("plan_okf_migration", {
    root,
    timestampMode,
    actor: actor || null,
    plannedAt: new Date().toISOString(),
    perDocument,
  });
}

export async function applyDesktopOkfMigration(
  root: string,
  plan: OkfMigrationPlan,
  confirmPlanHash: string,
  recoveryDirectory?: string,
): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>("apply_okf_migration", {
    root,
    plan,
    confirmPlanHash,
    recoveryDirectory: recoveryDirectory || null,
  });
}

export async function restoreDesktopOkfMigration(recoveryDirectory: string, target: string): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>("restore_okf_migration", { recoveryDirectory, target });
}

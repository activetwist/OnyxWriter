// @ts-nocheck
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyOkfMigration, planOkfMigration, restoreOkfMigration, verifyRecoveryCopy } from "../src/lib/onyx-core/migration.mjs";
import { declaredOkfVersion, validateBundle } from "../src/lib/onyx-core/nodeRuntime.mjs";

const cleanup: string[] = [];
afterEach(async () => Promise.all(cleanup.splice(0).map((entry) => rm(entry, { recursive: true, force: true }))));

describe("recoverable OKF v0.1 to v0.2 migration", () => {
  it("dry-runs with zero writes and reports ambiguous citations", async () => {
    const root = await fixtureCopy();
    const before = await bytes(root, "concepts/uri-citation.md");
    const plan = await planOkfMigration(root, { timestampMode: "leave", actor: "process:migrator", plannedAt: "2026-08-07T20:00:00Z" });
    expect(plan.dryRun).toBe(true);
    expect(plan.planHash).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.summary).toMatchObject({ conceptCount: 2, legacyTimestampCount: 2, generatedCount: 0, sourceCount: 2, ambiguousCitationCount: 1 });
    expect(plan.ambiguousCitations[0].citation).toContain("conversation");
    expect(await bytes(root, "concepts/uri-citation.md")).toEqual(before);
    await expect(readFile(plan.defaultRecoveryDirectory)).rejects.toThrow();
  });

  it("applies only a confirmed current plan after a verified complete recovery copy", async () => {
    const root = await fixtureCopy();
    const recovery = `${root}-recovery`;
    cleanup.push(recovery);
    const plan = await planOkfMigration(root, { timestampMode: "leave", actor: "process:migrator", plannedAt: "2026-08-07T20:00:00Z" });
    await expect(applyOkfMigration(root, plan, { actor: "process:migrator", confirm: false, confirmPlanHash: plan.planHash, recoveryDirectory: recovery })).rejects.toMatchObject({ code: "confirmation_required" });
    const refusal = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line)).at(-1);
    expect(refusal).toMatchObject({ caller: "operator", actor: "process:migrator", result: "error", code: "confirmation_required" });
    const currentPlan = await planOkfMigration(root, { timestampMode: "leave", actor: "process:migrator", plannedAt: "2026-08-07T20:00:00Z" });
    const report = await applyOkfMigration(root, currentPlan, { actor: "process:migrator", confirm: true, confirmPlanHash: currentPlan.planHash, recoveryDirectory: recovery });
    expect(report.ok).toBe(true);
    expect(await verifyRecoveryCopy(recovery)).toMatchObject({ ok: true, fileCount: 6 });
    expect(await readFile(path.join(recovery, "original", ".onyx-agent-audit.jsonl"), "utf8")).toContain("fixture.create");
    expect(await readFile(path.join(recovery, "original", "references/raw.txt"), "utf8")).toContain("every original file");
    expect(await readFile(path.join(recovery, "RESTORE.md"), "utf8")).toContain("onyx migrate restore");
    expect(declaredOkfVersion(await readFile(path.join(root, "index.md"), "utf8"))).toBe("0.2");
    const migrated = await readFile(path.join(root, "concepts/uri-citation.md"), "utf8");
    expect(migrated).toContain("timestamp: 2026-07-01T10:00:00Z");
    expect(migrated).not.toContain("generated:");
    expect(migrated).toContain("sources:");
    expect(migrated).toContain("compact: [one, two] # preserve bytes");
    const ambiguous = await readFile(path.join(root, "concepts/ambiguous-citation.md"), "utf8");
    expect(ambiguous).toContain("conversation with the operations team");
    expect(ambiguous).toContain("sources:");
    const log = await readFile(path.join(root, "log.md"), "utf8");
    expect(log.indexOf("## 2026-08-07")).toBeLessThan(log.indexOf("## 2026-07-01"));
    expect((await validateBundle(root)).ok).toBe(true);
    const migrationRecord = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line)).at(-1);
    expect(migrationRecord).toMatchObject({ caller: "operator", actor: "process:migrator", operation: "okf.migration.apply", result: "ok" });

    const restore = `${root}-restore-drill`;
    cleanup.push(restore);
    expect((await restoreOkfMigration(recovery, restore)).ok).toBe(true);
    expect(await bytes(restore, "concepts/uri-citation.md")).toEqual(await bytes(path.join(recovery, "original"), "concepts/uri-citation.md"));
  });

  it("rejects changed sources and a conflicting recovery directory", async () => {
    const root = await fixtureCopy();
    const plan = await planOkfMigration(root, { actor: "process:migrator", plannedAt: "2026-08-07T20:00:00Z" });
    await writeFile(path.join(root, "concepts/uri-citation.md"), "changed\n");
    await expect(applyOkfMigration(root, plan, { actor: "process:migrator", confirm: true, confirmPlanHash: plan.planHash })).rejects.toMatchObject({ code: "source_changed" });

    const second = await fixtureCopy();
    const conflicting = `${second}-recovery`;
    cleanup.push(conflicting);
    await cp(path.join(second, "references"), conflicting, { recursive: true });
    const secondPlan = await planOkfMigration(second, { actor: "process:migrator", plannedAt: "2026-08-07T20:00:00Z" });
    await expect(applyOkfMigration(second, secondPlan, { actor: "process:migrator", confirm: true, confirmPlanHash: secondPlan.planHash, recoveryDirectory: conflicting })).rejects.toMatchObject({ code: "recovery_exists" });
  });

  it("supports operator-authored and review timestamp choices with per-document override", async () => {
    const root = await fixtureCopy();
    const recovery = `${root}-review-recovery`;
    cleanup.push(recovery);
    const plan = await planOkfMigration(root, {
      timestampMode: "review",
      actor: "human:operator",
      plannedAt: "2026-08-07T20:00:00Z",
      perDocument: { "concepts/uri-citation.md": "authorship" },
    });
    await applyOkfMigration(root, plan, { actor: "human:operator", confirm: true, confirmPlanHash: plan.planHash, recoveryDirectory: recovery });
    const authored = await readFile(path.join(root, "concepts/uri-citation.md"), "utf8");
    expect(authored).toContain("generated:");
    expect(authored).not.toContain("timestamp:");
    const reviewed = await readFile(path.join(root, "concepts/ambiguous-citation.md"), "utf8");
    expect(reviewed).toContain("timestamp:");
    expect(reviewed).toContain("verified:");
    expect(reviewed).toContain("human:operator");
  });
});

async function fixtureCopy(): Promise<string> {
  const parent = await mkdtemp(path.join(tmpdir(), "onyx-okf-migration-"));
  cleanup.push(parent);
  const root = path.join(parent, "bundle");
  await cp(path.join(process.cwd(), "tests/fixtures/okf-v01-migration"), root, { recursive: true });
  return root;
}

async function bytes(root: string, relativePath: string): Promise<Buffer> {
  return readFile(path.join(root, relativePath));
}

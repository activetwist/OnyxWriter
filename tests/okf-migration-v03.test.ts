import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed migration runtime is intentionally .mjs for the standalone sidecars.
import { applyOkfMigration, planOkfMigration, restoreOkfMigration } from "../src/lib/onyx-core/migration.mjs";
// @ts-expect-error The governed Node runtime is intentionally .mjs so CLI/MCP can run without a TypeScript loader.
import { declaredOkfVersion, validateBundle } from "../src/lib/onyx-core/nodeRuntime.mjs";

// ROU-078-006: recoverable OKF 0.2 -> 0.3 migration on ROU-069's plan/recovery/rollback machinery.

const FIXTURE = path.join(process.cwd(), "tests/fixtures/okf-v02-to-v03");
const ACTOR = "process:migration-test";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("OKF 0.2 -> 0.3 migration", () => {
  it("dry-runs with zero writes, applies only mechanical steps, and reports what needs judgement", async () => {
    const root = await copyFixture();
    const before = await snapshot(root);
    const plan = await planOkfMigration(root, { actor: ACTOR, caller: "test", plannedAt: "2026-11-27T12:00:00Z" });
    expect(await snapshot(root)).toEqual(before);
    expect(plan).toMatchObject({ dryRun: true, fromVersion: "0.2", toVersion: "0.3", git: null, defaultRecoveryDirectory: `${root}-migration-0.2-to-0.3` });

    const changed = plan.changes.map((change: { path: string }) => change.path).sort();
    expect(changed).toEqual([".onyx-agent-audit.jsonl", "computations/rev.md", "index.md", "log.md", "metrics/legacy.md", "sub/log.md"]);
    expect(plan.summary).toMatchObject({ pathFieldsRooted: 4, tagsListed: 1, logsStripped: 2 });
    expect(plan.reportOnly).toEqual({
      rootMetadataMissing: ["title", "description"],
      deprecatedWithoutSupersededBy: ["reports/dep-nosup.md"],
      listSupersededBy: ["reports/list.md"],
      dateTimesWithoutOffset: [{ path: "reports/tz.md", field: "generated.at" }],
      trustTierLoss: ["reports/trust.md"],
    });
    const sourcePaths = plan.sourceFiles.map((file: { path: string }) => file.path);
    expect(sourcePaths).toContain(".onyx-agent-audit.jsonl");
    expect(sourcePaths.some((file: string) => file.startsWith(".claude/") || file.startsWith(".hidden/"))).toBe(false);
  });

  it("refuses bundles that do not declare 0.1 or 0.2", async () => {
    for (const declaration of ['---\nokf_version: "0.3"\n---\n', '---\nokf_version: "0.4"\n---\n', "# No declaration\n"]) {
      const root = await copyFixture();
      await writeFile(path.join(root, "index.md"), declaration, "utf8");
      await expect(planOkfMigration(root, { actor: ACTOR, caller: "test" })).rejects.toMatchObject({ code: "version_not_migratable" });
    }
  });

  it("applies a confirmed plan with exact bytes, preserves per-node okf_version, and restores in a drill", async () => {
    const root = await copyFixture({ withoutInvalid: true });
    const indexBefore = await readFile(path.join(root, "index.md"), "utf8");
    const plan = await planOkfMigration(root, { actor: ACTOR, caller: "test", plannedAt: "2026-11-27T12:00:00Z" });
    const report = await applyOkfMigration(root, plan, { actor: ACTOR, caller: "test", confirm: true, confirmPlanHash: plan.planHash });
    expect(report).toMatchObject({ ok: true, fromVersion: "0.2", toVersion: "0.3", validation: { ok: true } });

    const index = await readFile(path.join(root, "index.md"), "utf8");
    expect(declaredOkfVersion(index)).toBe("0.3");
    expect(index).toBe(indexBefore.replace('okf_version: "0.2"', 'okf_version: "0.3"'));
    const legacy = await readFile(path.join(root, "metrics/legacy.md"), "utf8");
    expect(legacy).toContain("superseded_by: /metrics/gross-margin.md");
    expect(legacy).toContain('okf_version: "0.2"');
    const revenue = await readFile(path.join(root, "computations/rev.md"), "utf8");
    expect(revenue).toContain("computation: /references/rev.sql");
    expect(revenue).toMatch(/resource: \/references\/run\.md/);
    expect(revenue).toMatch(/resource: \/metrics\/gross-margin\.md/);
    expect(revenue).toContain("all queries in BigQuery project X");
    expect(revenue).toMatch(/tags:\s*\n?\s*-?\s*\[?\s*finance/);
    expect(await readFile(path.join(root, "metrics/relative-ok.md"), "utf8")).toBe(await readFile(path.join(FIXTURE, "metrics/relative-ok.md"), "utf8"));
    expect((await readFile(path.join(root, "sub/log.md"), "utf8")).startsWith("# Sub Log")).toBe(true);
    const log = await readFile(path.join(root, "log.md"), "utf8");
    expect(log.startsWith("# Bundle Log")).toBe(true);
    expect(log.indexOf("## 2026-11-27")).toBeLessThan(log.indexOf("## 2026-11-01"));
    const audit = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(audit[0]).toMatchObject({ operation: "document.create" });
    expect(audit.at(-1)).toMatchObject({ operation: "okf.migration.apply", result: "ok", fromVersion: "0.2", toVersion: "0.3", actor: ACTOR });

    const recovery = String(report.recoveryDirectory);
    roots.push(recovery);
    const recovered = await listFiles(path.join(recovery, "original"));
    expect(recovered.some((file) => file.startsWith(".claude/") || file.startsWith(".hidden/"))).toBe(false);
    expect(recovered).toContain(".onyx-agent-audit.jsonl");

    const drill = await mkdtemp(path.join(tmpdir(), "onyx-v03-restore-"));
    roots.push(drill);
    const restored = await restoreOkfMigration(recovery, path.join(drill, "bundle"));
    expect(restored.ok).toBe(true);
    expect(declaredOkfVersion(await readFile(path.join(drill, "bundle", "index.md"), "utf8"))).toBe("0.2");
  });

  it("creates no log.md when the bundle has none", async () => {
    const root = await copyFixture({ withoutInvalid: true });
    await rm(path.join(root, "log.md"));
    const plan = await planOkfMigration(root, { actor: ACTOR, caller: "test", plannedAt: "2026-11-27T12:00:00Z" });
    expect(plan.changes.some((change: { path: string }) => change.path === "log.md")).toBe(false);
    const report = await applyOkfMigration(root, plan, { actor: ACTOR, caller: "test", confirm: true, confirmPlanHash: plan.planHash });
    roots.push(String(report.recoveryDirectory));
    await expect(stat(path.join(root, "log.md"))).rejects.toThrow();
  });

  it("rolls back when the migrated bundle fails validation", async () => {
    const root = await copyFixture();
    const before = await snapshot(root);
    const plan = await planOkfMigration(root, { actor: ACTOR, caller: "test", plannedAt: "2026-11-27T12:00:00Z" });
    await expect(applyOkfMigration(root, plan, { actor: ACTOR, caller: "test", confirm: true, confirmPlanHash: plan.planHash })).rejects.toMatchObject({ code: "validation_failed" });
    roots.push(`${root}-migration-0.2-to-0.3`);
    const after = await snapshot(root);
    delete after[".onyx-agent-audit.jsonl"];
    const expected = { ...before };
    delete expected[".onyx-agent-audit.jsonl"];
    expect(after).toEqual(expected);
  });

  it("records git HEAD, refuses a dirty tree, and refuses apply after HEAD moves", async () => {
    const root = await copyFixture({ withoutInvalid: true });
    git(root, ["init", "-q"]);
    git(root, ["add", "-A"]);
    git(root, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"]);
    const head = git(root, ["rev-parse", "HEAD"]).trim();
    const plan = await planOkfMigration(root, { actor: ACTOR, caller: "test", plannedAt: "2026-11-27T12:00:00Z" });
    expect(plan.git).toEqual({ head });

    await writeFile(path.join(root, "metrics/new.md"), "---\ntype: Metric\n---\n", "utf8");
    await expect(planOkfMigration(root, { actor: ACTOR, caller: "test" })).rejects.toMatchObject({ code: "git_dirty" });
    git(root, ["add", "-A"]);
    git(root, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "moved"]);
    await expect(applyOkfMigration(root, plan, { actor: ACTOR, caller: "test", confirm: true, confirmPlanHash: plan.planHash })).rejects.toMatchObject({ code: "source_changed" });
    expect(declaredOkfVersion(await readFile(path.join(root, "index.md"), "utf8"))).toBe("0.2");
  });

  it("starts with errors only on log.md frontmatter, which the migration removes", async () => {
    const root = await copyFixture({ withoutInvalid: true });
    const errors = (await validateBundle(root)).diagnostics
      .filter((diagnostic: { severity: string; path: string }) => diagnostic.severity === "error" && !diagnostic.path.startsWith("."))
      .map((diagnostic: { code: string; path: string }) => `${diagnostic.path}:${diagnostic.code}`)
      .sort();
    expect(errors).toEqual(["log.md:log.frontmatter", "sub/log.md:log.frontmatter"]);
  });
});

async function copyFixture(options: { withoutInvalid?: boolean } = {}): Promise<string> {
  const root = path.join(await mkdtemp(path.join(tmpdir(), "onyx-v03-migrate-")), "bundle");
  roots.push(path.dirname(root));
  await cp(FIXTURE, root, { recursive: true });
  if (options.withoutInvalid) {
    // List-shaped superseded_by and an offset-less date-time are errors under the strict validator.
    await rm(path.join(root, "reports/list.md"));
    await rm(path.join(root, "reports/tz.md"));
  }
  return root;
}

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
}

async function listFiles(directory: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(path.join(directory, entry.name), relative)));
    else files.push(relative);
  }
  return files.sort();
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const file of await listFiles(root)) entries[file] = await readFile(path.join(root, file), "utf8");
  return entries;
}

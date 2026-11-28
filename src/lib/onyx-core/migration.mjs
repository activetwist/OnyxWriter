import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  declaredOkfVersion,
  normalizeVerified,
  patchStandaloneFrontmatterFields,
  pathFieldValues,
  validateBundle,
} from "./nodeRuntime.mjs";

export const OKF_MIGRATION_VERSION = 1;
export const OKF_TIMESTAMP_MODES = Object.freeze(["leave", "authorship", "review"]);
const AUDIT_LOG_PATH = ".onyx-agent-audit.jsonl";

// Each migration step reads one declared version and writes the next. The plan, hash, recovery copy, staging,
// validation, swap, rollback, and restore machinery is shared by every step.
const MIGRATION_STEPS = Object.freeze({
  "0.1": { from: "0.1", to: "0.2", transform: (contents, options) => buildMigrationTransform(contents, options) },
  "0.2": { from: "0.2", to: "0.3", transform: (contents, options) => buildV03MigrationTransform(contents, options) },
});

export class OnyxMigrationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "OnyxMigrationError";
    this.code = code;
    this.details = details;
  }
}

export async function planOkfMigration(root, options = {}) {
  const rootPath = await requireStandardDirectory(root);
  const source = await snapshotDirectory(rootPath);
  const rootIndex = source.contents["index.md"];
  const declaredVersion = declaredOkfVersion(rootIndex);
  const step = MIGRATION_STEPS[declaredVersion];
  if (!step) {
    throw new OnyxMigrationError("version_not_migratable", "Migration requires a standard directory bundle declaring OKF 0.1 or 0.2.", { declaredVersion });
  }
  const git = requireCleanGitState(rootPath);
  const timestampMode = requireTimestampMode(options.timestampMode ?? "leave");
  const actor = requireMigrationActor(timestampMode, options.actor);
  const caller = requireMigrationCaller(options.caller ?? "operator");
  const plannedAt = options.plannedAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(plannedAt))) throw new OnyxMigrationError("options_invalid", "plannedAt must be an ISO 8601 datetime.");
  const perDocument = normalizeOverrides(options.perDocument ?? {});
  const transform = step.transform(source.contents, { timestampMode, actor, caller, plannedAt, perDocument, sourceFiles: source.files });
  const planCore = {
    format: "onyx.okf-migration-plan",
    version: OKF_MIGRATION_VERSION,
    rootPath,
    fromVersion: step.from,
    toVersion: step.to,
    timestampMode,
    actor,
    caller,
    plannedAt,
    perDocument,
    git,
    sourceFiles: source.files,
    sourceAggregateHash: source.aggregateHash,
    defaultRecoveryDirectory: `${rootPath}-migration-${step.from}-to-${step.to}`,
    ...transformPlanFields(transform),
  };
  const planHash = hashCanonical(planCore);
  return { ok: true, dryRun: true, planHash, ...planCore };
}

export async function applyOkfMigration(root, plan, options = {}) {
  const rootPath = await requireStandardDirectory(root);
  const actor = requireMigrationActor(plan?.timestampMode ?? "leave", options.actor);
  const caller = requireMigrationCaller(options.caller ?? "operator");
  try {
    return await applyOkfMigrationOperation(rootPath, plan, { ...options, actor, caller });
  } catch (error) {
    if (error instanceof OnyxMigrationError && error.code === "audit_failed") throw error;
    await appendMigrationFailure(rootPath, { actor, caller, error });
    throw error;
  }
}

async function applyOkfMigrationOperation(rootPath, plan, options) {
  if (!options.confirm || options.confirmPlanHash !== plan?.planHash) {
    throw new OnyxMigrationError("confirmation_required", "Apply requires explicit confirmation with the exact dry-run plan hash.");
  }
  if (hashCanonical(planWithoutEnvelope(plan)) !== plan.planHash) {
    throw new OnyxMigrationError("plan_invalid", "Migration plan content does not match its plan hash.");
  }
  if (path.resolve(rootPath) !== path.resolve(plan.rootPath)) throw new OnyxMigrationError("plan_root_mismatch", "Migration plan belongs to a different bundle root.");
  if (options.actor !== plan.actor) throw new OnyxMigrationError("actor_mismatch", "Apply actor must match the actor recorded in the confirmed plan.");
  if (options.caller !== plan.caller) throw new OnyxMigrationError("caller_mismatch", "Apply caller must match the transport recorded in the confirmed plan.");
  const step = MIGRATION_STEPS[plan.fromVersion];
  if (!step || step.to !== plan.toVersion) throw new OnyxMigrationError("plan_invalid", "Migration plan names an unsupported version step.");
  const git = requireCleanGitState(rootPath);
  if ((plan.git?.head ?? null) !== (git?.head ?? null)) {
    throw new OnyxMigrationError("source_changed", "The bundle's git HEAD moved after the dry run; create a new plan before applying.", {
      expectedHead: plan.git?.head ?? null,
      actualHead: git?.head ?? null,
    });
  }
  const current = await snapshotDirectory(rootPath);
  if (current.aggregateHash !== plan.sourceAggregateHash || JSON.stringify(current.files) !== JSON.stringify(plan.sourceFiles)) {
    throw new OnyxMigrationError("source_changed", "Bundle files changed after the dry run; create a new plan before applying.", {
      expectedAggregateHash: plan.sourceAggregateHash,
      actualAggregateHash: current.aggregateHash,
    });
  }

  const recoveryDirectory = path.resolve(options.recoveryDirectory ?? plan.defaultRecoveryDirectory);
  if (await exists(recoveryDirectory)) throw new OnyxMigrationError("recovery_exists", "Recovery destination already exists; refusing to overwrite it.", { recoveryDirectory });
  if (recoveryDirectory === rootPath || recoveryDirectory.startsWith(`${rootPath}${path.sep}`)) {
    throw new OnyxMigrationError("recovery_inside_bundle", "Recovery destination must be outside the bundle.", { recoveryDirectory });
  }

  const transform = step.transform(current.contents, {
    timestampMode: plan.timestampMode,
    actor: plan.actor,
    caller: plan.caller,
    plannedAt: plan.plannedAt,
    perDocument: plan.perDocument,
    sourceFiles: current.files,
  });
  const recomputedCore = { ...planWithoutEnvelope(plan), ...transformPlanFields(transform) };
  if (hashCanonical(recomputedCore) !== plan.planHash) throw new OnyxMigrationError("plan_stale", "Recomputed migration actions no longer match the confirmed plan.");

  await buildRecoveryCopy(rootPath, recoveryDirectory, current, plan);
  await verifyRecoveryCopy(recoveryDirectory);
  const stageDirectory = await fs.mkdtemp(path.join(path.dirname(rootPath), ".onyxwriter-okf-migration-stage-"));
  const originalPaths = new Set(Object.keys(current.contents));
  const writtenPaths = [];
  try {
    for (const [relativePath, contents] of Object.entries(transform.outputs)) {
      const stagePath = path.join(stageDirectory, relativePath);
      await fs.mkdir(path.dirname(stagePath), { recursive: true });
      await fs.writeFile(stagePath, contents, "utf8");
    }
    for (const relativePath of Object.keys(transform.outputs).sort()) {
      const staged = await fs.readFile(path.join(stageDirectory, relativePath));
      await writeAtomic(path.join(rootPath, relativePath), staged);
      writtenPaths.push(relativePath);
    }
    const validation = await validateBundle(rootPath);
    if (!validation.ok) throw new OnyxMigrationError("validation_failed", "Migrated bundle failed OKF validation.", { diagnostics: validation.diagnostics });
    const report = {
      format: "onyx.okf-migration-report",
      version: OKF_MIGRATION_VERSION,
      ok: true,
      appliedAt: plan.plannedAt,
      rootPath,
      recoveryDirectory,
      planHash: plan.planHash,
      sourceAggregateHash: plan.sourceAggregateHash,
      resultAggregateHash: (await snapshotDirectory(rootPath)).aggregateHash,
      fromVersion: plan.fromVersion,
      toVersion: plan.toVersion,
      ...transformPlanFields(transform),
      validation: { ok: validation.ok, diagnostics: validation.diagnostics },
    };
    await fs.writeFile(path.join(recoveryDirectory, "migration-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    return report;
  } catch (error) {
    await rollbackFromRecovery(rootPath, recoveryDirectory, originalPaths, writtenPaths);
    if (error instanceof OnyxMigrationError) throw error;
    throw new OnyxMigrationError("apply_failed", error instanceof Error ? error.message : String(error));
  } finally {
    await fs.rm(stageDirectory, { recursive: true, force: true });
  }
}

export async function restoreOkfMigration(recoveryDirectory, targetRoot) {
  const recoveryPath = path.resolve(recoveryDirectory);
  await verifyRecoveryCopy(recoveryPath);
  const targetPath = path.resolve(targetRoot);
  if (await exists(targetPath)) {
    const entries = await fs.readdir(targetPath);
    if (entries.length) throw new OnyxMigrationError("restore_target_not_empty", "Restore target must not exist or must be empty.", { targetPath });
  }
  await fs.mkdir(targetPath, { recursive: true });
  const manifest = JSON.parse(await fs.readFile(path.join(recoveryPath, "manifest.json"), "utf8"));
  for (const file of manifest.files) {
    const source = path.join(recoveryPath, "original", file.path);
    const target = path.join(targetPath, file.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(source, target);
  }
  const restored = await snapshotDirectory(targetPath);
  if (restored.aggregateHash !== manifest.aggregateHash) throw new OnyxMigrationError("restore_verify_failed", "Restored files do not match the recovery manifest.");
  return { ok: true, targetRoot: targetPath, aggregateHash: restored.aggregateHash, fileCount: manifest.files.length };
}

export async function verifyRecoveryCopy(recoveryDirectory) {
  const recoveryPath = path.resolve(recoveryDirectory);
  const manifest = JSON.parse(await fs.readFile(path.join(recoveryPath, "manifest.json"), "utf8"));
  const files = [];
  for (const expected of manifest.files) {
    const bytes = await fs.readFile(path.join(recoveryPath, "original", expected.path));
    const actual = { path: expected.path, bytes: bytes.length, sha256: sha256(bytes) };
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
      throw new OnyxMigrationError("recovery_verify_failed", `Recovery checksum mismatch: ${expected.path}`);
    }
    files.push(actual);
  }
  if (hashCanonical(files) !== manifest.aggregateHash) throw new OnyxMigrationError("recovery_verify_failed", "Recovery aggregate checksum mismatch.");
  return { ok: true, fileCount: files.length, aggregateHash: manifest.aggregateHash };
}

function buildMigrationTransform(contents, options) {
  const outputs = {};
  const changes = [];
  const ambiguousCitations = [];
  const index = contents["index.md"];
  outputs["index.md"] = patchStandaloneFrontmatterFields("index.md", index, { okf_version: "0.2" });
  changes.push(changeRecord("index.md", index, outputs["index.md"], ["Declare OKF 0.2"]));

  let conceptCount = 0;
  let legacyTimestampCount = 0;
  let generatedCount = 0;
  let verifiedCount = 0;
  let sourceCount = 0;
  for (const relativePath of Object.keys(contents).filter(isConceptPath).sort()) {
    conceptCount += 1;
    const raw = contents[relativePath];
    const parsed = parseMigrationDocument(relativePath, raw);
    const mode = options.perDocument[relativePath] ?? options.timestampMode;
    const changesForFile = {};
    const deletions = [];
    const reasons = [];
    if (parsed.frontmatter.timestamp !== undefined) {
      legacyTimestampCount += 1;
      if (mode === "authorship") {
        changesForFile.generated = { by: options.actor, at: String(parsed.frontmatter.timestamp) };
        deletions.push("timestamp");
        generatedCount += 1;
        reasons.push("Convert timestamp to operator-attributed generated event");
      } else if (mode === "review") {
        const existing = normalizeVerified(parsed.frontmatter.verified);
        changesForFile.verified = [...existing, { by: options.actor, at: options.plannedAt }];
        verifiedCount += 1;
        reasons.push("Add operator review event and retain timestamp");
      } else {
        reasons.push("Retain legacy timestamp without synthesizing authorship");
      }
    }

    const citations = migrateCitations(parsed.body);
    if (citations.sources.length) {
      const existing = Array.isArray(parsed.frontmatter.sources) ? parsed.frontmatter.sources : [];
      changesForFile.sources = [...existing, ...citations.sources];
      sourceCount += citations.sources.length;
      reasons.push(`Migrate ${citations.sources.length} resource citation(s) to sources`);
    }
    for (const ambiguity of citations.ambiguous) ambiguousCitations.push({ path: relativePath, citation: ambiguity });
    let next = Object.keys(changesForFile).length || deletions.length
      ? patchStandaloneFrontmatterFields(relativePath, raw, changesForFile, deletions)
      : raw;
    if (citations.body !== parsed.body) next = replaceBody(next, citations.body);
    if (next !== raw) {
      outputs[relativePath] = next;
      changes.push(changeRecord(relativePath, raw, next, reasons));
    }
  }

  const migrationDate = options.plannedAt.slice(0, 10);
  const logMessage = `* **Update**: Migrated ${conceptCount} documents to OKF v0.2. Legacy \`timestamp\` retained on ${
    options.timestampMode === "leave" ? legacyTimestampCount : Math.max(0, legacyTimestampCount - generatedCount)
  } documents where authorship was not established.`;
  const currentLog = contents["log.md"] ?? "# Bundle Log\n";
  outputs["log.md"] = prependLogEntry(currentLog, migrationDate, logMessage);
  changes.push(changeRecord("log.md", currentLog, outputs["log.md"], ["Record migration newest-first"]));

  const auditPath = ".onyx-agent-audit.jsonl";
  const currentAudit = contents[auditPath] ?? "";
  const audit = {
    timestamp: options.plannedAt,
    caller: options.caller,
    actor: options.actor,
    operation: "okf.migration.apply",
    path: "",
    result: "ok",
    fromVersion: "0.1",
    toVersion: "0.2",
  };
  outputs[auditPath] = `${currentAudit}${currentAudit && !currentAudit.endsWith("\n") ? "\n" : ""}${JSON.stringify(audit)}\n`;
  changes.push(changeRecord(auditPath, currentAudit, outputs[auditPath], ["Append migration audit event"]));

  return {
    outputs,
    changes,
    ambiguousCitations,
    summary: { conceptCount, legacyTimestampCount, generatedCount, verifiedCount, sourceCount, ambiguousCitationCount: ambiguousCitations.length },
  };
}

function transformPlanFields(transform) {
  return transform.reportOnly
    ? { changes: transform.changes, summary: transform.summary, reportOnly: transform.reportOnly }
    : { changes: transform.changes, summary: transform.summary, ambiguousCitations: transform.ambiguousCitations };
}

/**
 * Stanton's recoverability rule, mechanized for git-tracked bundles: record HEAD in the plan and refuse a dirty tree.
 * Returns null when the root is not inside a git work tree (or git is unavailable).
 */
function requireCleanGitState(rootPath) {
  const git = (args) => execFileSync("git", ["-C", rootPath, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  let inside;
  try {
    inside = git(["rev-parse", "--is-inside-work-tree"]).trim();
  } catch {
    return null;
  }
  if (inside !== "true") return null;
  let head = null;
  try {
    head = git(["rev-parse", "HEAD"]).trim();
  } catch {
    head = null;
  }
  const status = git(["status", "--porcelain", "--untracked-files=all", "--", "."]).trim();
  if (status) {
    throw new OnyxMigrationError("git_dirty", "The bundle has uncommitted git changes; commit or discard them before migrating.", {
      changes: status.split("\n").slice(0, 20),
    });
  }
  return { head };
}

// OKF v0.2 -> v0.3, following upstream's "From v0.2" recipe (skills/okf-generate/references/migration.md at 527e81af).
// Mechanical steps are applied; steps that need judgement are reported only. Per-node okf_version is never touched.
function buildV03MigrationTransform(contents, options) {
  const outputs = {};
  const changes = [];
  const filePaths = new Set((options.sourceFiles ?? []).map((file) => file.path));
  const index = contents["index.md"];
  outputs["index.md"] = patchStandaloneFrontmatterFields("index.md", index, { okf_version: "0.3" });
  changes.push(changeRecord("index.md", index, outputs["index.md"], ["Declare OKF 0.3"]));

  const reportOnly = {
    rootMetadataMissing: [],
    deprecatedWithoutSupersededBy: [],
    listSupersededBy: [],
    dateTimesWithoutOffset: [],
    trustTierLoss: [],
  };
  const rootFrontmatter = tolerantFrontmatter(index) ?? {};
  for (const key of ["title", "description"]) if (typeof rootFrontmatter[key] !== "string" || !rootFrontmatter[key].trim()) reportOnly.rootMetadataMissing.push(key);

  let conceptCount = 0;
  let pathFieldsRooted = 0;
  let tagsListed = 0;
  for (const relativePath of Object.keys(contents).filter(isConceptPath).sort()) {
    const raw = contents[relativePath];
    const frontmatter = tolerantFrontmatter(raw);
    if (!frontmatter || typeof frontmatter.type !== "string" || !frontmatter.type.trim()) continue; // not a concept (§3.2)
    conceptCount += 1;
    const fileChanges = {};
    const reasons = [];

    const rooted = rootBarePathFields(frontmatter, relativePath, filePaths);
    if (rooted.count) {
      Object.assign(fileChanges, rooted.changes);
      pathFieldsRooted += rooted.count;
      reasons.push(`Prefix / on ${rooted.count} path field value(s) that resolve only from the bundle root`);
    }
    if (typeof frontmatter.tags === "string") {
      fileChanges.tags = frontmatter.tags.split(",").map((tag) => tag.trim()).filter(Boolean);
      tagsListed += 1;
      reasons.push("Convert scalar tags to a YAML list");
    }

    if (frontmatter.status === "deprecated" && (frontmatter.superseded_by === undefined || frontmatter.superseded_by === null || frontmatter.superseded_by === "")) {
      reportOnly.deprecatedWithoutSupersededBy.push(relativePath);
    }
    if (Array.isArray(frontmatter.superseded_by)) reportOnly.listSupersededBy.push(relativePath);
    for (const field of dateTimesWithoutOffset(frontmatter)) reportOnly.dateTimesWithoutOffset.push({ path: relativePath, field });
    if (losesTrustTier(frontmatter)) reportOnly.trustTierLoss.push(relativePath);

    if (Object.keys(fileChanges).length) {
      outputs[relativePath] = patchStandaloneFrontmatterFields(relativePath, raw, fileChanges);
      changes.push(changeRecord(relativePath, raw, outputs[relativePath], reasons));
    }
  }

  let logsStripped = 0;
  for (const relativePath of Object.keys(contents).filter((candidate) => path.posix.basename(candidate) === "log.md").sort()) {
    const raw = contents[relativePath];
    const boundary = frontmatterBoundary(raw);
    if (!boundary) continue;
    outputs[relativePath] = raw.slice(boundary.bodyStart);
    logsStripped += 1;
    changes.push(changeRecord(relativePath, raw, outputs[relativePath], ["Remove frontmatter from log.md (OKF v0.3 §9)"]));
  }

  // A v0.3 bundle need not have a log: record the migration only where a root log.md already exists.
  if (contents["log.md"] !== undefined) {
    const currentLog = outputs["log.md"] ?? contents["log.md"];
    const message = `* **Update**: Migrated the bundle declaration to OKF v0.3 (${conceptCount} concepts; ${pathFieldsRooted} path field value(s) rooted; ${tagsListed} tag field(s) listed).`;
    const nextLog = prependLogEntry(currentLog, options.plannedAt.slice(0, 10), message);
    const before = contents["log.md"];
    outputs["log.md"] = nextLog;
    const existing = changes.findIndex((change) => change.path === "log.md");
    if (existing !== -1) changes.splice(existing, 1);
    changes.push(changeRecord("log.md", before, nextLog, ["Record migration newest-first"]));
  }

  const currentAudit = contents[AUDIT_LOG_PATH] ?? "";
  const audit = {
    timestamp: options.plannedAt,
    caller: options.caller,
    actor: options.actor,
    operation: "okf.migration.apply",
    path: "",
    result: "ok",
    fromVersion: "0.2",
    toVersion: "0.3",
  };
  outputs[AUDIT_LOG_PATH] = `${currentAudit}${currentAudit && !currentAudit.endsWith("\n") ? "\n" : ""}${JSON.stringify(audit)}\n`;
  changes.push(changeRecord(AUDIT_LOG_PATH, currentAudit, outputs[AUDIT_LOG_PATH], ["Append migration audit event"]));

  return {
    outputs,
    changes,
    reportOnly,
    summary: {
      conceptCount,
      pathFieldsRooted,
      tagsListed,
      logsStripped,
      reportOnlyCount: Object.values(reportOnly).reduce((total, items) => total + items.length, 0),
    },
  };
}

function tolerantFrontmatter(raw) {
  const boundary = frontmatterBoundary(String(raw ?? ""));
  if (!boundary) return undefined;
  try {
    const parsed = YAML.parse(boundary.source) ?? {};
    return typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Upstream step 2: a bare path-field value that only resolves from the bundle root gets a leading `/`. */
function rootBarePathFields(frontmatter, relativePath, filePaths) {
  const fix = (value) => {
    if (typeof value !== "string" || !value.trim()) return undefined;
    const trimmed = value.trim();
    if (trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../") || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("#")) return undefined;
    const target = decodePathValue(trimmed);
    const relative = joinBundlePath(relativePath.split("/").slice(0, -1), target);
    if (relative && filePaths.has(relative)) return undefined;
    const fromRoot = joinBundlePath([], target);
    return fromRoot && filePaths.has(fromRoot) ? `/${trimmed}` : undefined;
  };
  const changes = {};
  let count = 0;
  const known = new Set(pathFieldValues(frontmatter).map((entry) => entry.field));
  if (known.has("resource")) {
    const next = fix(frontmatter.resource);
    if (next) (changes.resource = next), (count += 1);
  }
  if (known.has("superseded_by")) {
    const next = fix(frontmatter.superseded_by);
    if (next) (changes.superseded_by = next), (count += 1);
  }
  if (known.has("computation")) {
    const next = fix(frontmatter.computation);
    if (next) (changes.computation = next), (count += 1);
  }
  for (const key of ["executor", "attester"]) {
    const mapping = frontmatter[key];
    if (mapping && typeof mapping === "object" && !Array.isArray(mapping)) {
      const next = fix(mapping.resource);
      if (next) (changes[key] = { ...mapping, resource: next }), (count += 1);
    }
  }
  if (Array.isArray(frontmatter.sources)) {
    let changed = false;
    const sources = frontmatter.sources.map((source) => {
      if (!source || typeof source !== "object" || Array.isArray(source)) return source;
      const next = fix(source.resource);
      if (!next) return source;
      changed = true;
      count += 1;
      return { ...source, resource: next };
    });
    if (changed) changes.sources = sources;
  }
  return { changes, count };
}

function decodePathValue(value) {
  return value
    .split("#")[0]
    .split("/")
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join("/");
}

function joinBundlePath(baseParts, value) {
  const stack = [...baseParts];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!stack.length) return undefined;
      stack.pop();
    } else stack.push(part);
  }
  return stack.join("/");
}

const DATE_TIME_WITHOUT_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

function dateTimesWithoutOffset(frontmatter) {
  const fields = [];
  const check = (field, value) => {
    if (typeof value === "string" && DATE_TIME_WITHOUT_OFFSET_RE.test(value.trim())) fields.push(field);
  };
  const isMapping = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (isMapping(frontmatter.generated)) check("generated.at", frontmatter.generated.at);
  normalizeVerified(frontmatter.verified).forEach((event, index) => check(`verified[${index}].at`, event.at));
  check("stale_after", frontmatter.stale_after);
  if (isMapping(frontmatter.usage_window)) {
    check("usage_window.from", frontmatter.usage_window.from);
    check("usage_window.to", frontmatter.usage_window.to);
  }
  if (Array.isArray(frontmatter.sources)) {
    frontmatter.sources.forEach((source, index) => {
      if (!isMapping(source)) return;
      check(`sources[${index}].last_modified`, source.last_modified);
      if (isMapping(source.usage_window)) {
        check(`sources[${index}].usage_window.from`, source.usage_window.from);
        check(`sources[${index}].usage_window.to`, source.usage_window.to);
      }
    });
  }
  return fields;
}

/** OKF v0.3 §5.3: a concept whose every verified event predates generated.at reads as unverified. */
function losesTrustTier(frontmatter) {
  const events = normalizeVerified(frontmatter.verified).filter((event) => event.by && event.at);
  if (!events.length) return false;
  const generatedAt = frontmatter.generated && typeof frontmatter.generated === "object" ? Date.parse(String(frontmatter.generated.at ?? "")) : Number.NaN;
  if (Number.isNaN(generatedAt)) return false;
  return events.every((event) => Date.parse(String(event.at)) < generatedAt);
}

function migrateCitations(body) {
  const lines = body.split("\n");
  const start = lines.findIndex((line) => /^# Citations\s*$/.test(line));
  if (start === -1) return { body, sources: [], ambiguous: [] };
  let end = start + 1;
  while (end < lines.length && !/^# [^#]/.test(lines[end])) end += 1;
  const section = lines.slice(start + 1, end);
  const sources = [];
  const ambiguous = [];
  const remaining = [];
  for (const line of section) {
    const bullet = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (!bullet) {
      remaining.push(line);
      continue;
    }
    const source = citationSource(bullet[1]);
    if (source) sources.push(source);
    else {
      ambiguous.push(bullet[1]);
      remaining.push(line);
    }
  }
  if (!sources.length) return { body, sources, ambiguous };
  const meaningfulRemaining = remaining.some((line) => line.trim());
  const replacement = meaningfulRemaining ? ["# Citations", ...remaining] : [];
  const nextLines = [...lines.slice(0, start), ...replacement, ...lines.slice(end)];
  return { body: nextLines.join("\n").replace(/\n{3,}/g, "\n\n"), sources, ambiguous };
}

function citationSource(value) {
  const markdown = value.match(/^\[([^\]]+)]\(([^)\s]+)\)(?:\s*[-—:]\s*(.*))?$/);
  if (markdown && isResource(markdown[2])) return { resource: markdown[2], title: markdown[1] };
  const bare = value.match(/(?:https?:\/\/[^\s]+|urn:[^\s]+|(?:\/|\.\.\/|\.\/)[^\s]+|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.md(?:#[^\s]+)?)/);
  if (!bare || !isResource(bare[0])) return undefined;
  const title = value.replace(bare[0], "").replace(/^[-—:\s]+|[-—:\s]+$/g, "");
  return { resource: bare[0], ...(title ? { title } : {}) };
}

function isResource(value) {
  return /^(?:https?:\/\/|urn:|\/|\.\.\/|\.\/)/.test(value) || /\.md(?:#.*)?$/.test(value);
}

function parseMigrationDocument(relativePath, raw) {
  const boundary = frontmatterBoundary(raw);
  if (!boundary) throw new OnyxMigrationError("parse", `Concept lacks frontmatter: ${relativePath}`);
  let frontmatter;
  try {
    frontmatter = YAML.parse(boundary.source) ?? {};
  } catch (error) {
    throw new OnyxMigrationError("parse", `Invalid frontmatter in ${relativePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { frontmatter, body: raw.slice(boundary.bodyStart) };
}

function frontmatterBoundary(raw) {
  const opening = raw.match(/^---(\r?\n)/);
  if (!opening) return undefined;
  const delimiter = /^(---)[ \t]*(?:\r?\n|$)/gm;
  delimiter.lastIndex = opening[0].length;
  const closing = delimiter.exec(raw);
  if (!closing) return undefined;
  let bodyStart = closing.index + closing[0].length;
  if (raw.slice(bodyStart).startsWith("\r\n")) bodyStart += 2;
  else if (raw[bodyStart] === "\n") bodyStart += 1;
  return { source: raw.slice(opening[0].length, closing.index).replace(/\r?\n$/, ""), bodyStart };
}

function replaceBody(raw, body) {
  const boundary = frontmatterBoundary(raw);
  if (!boundary) return body;
  return `${raw.slice(0, boundary.bodyStart)}${body.endsWith("\n") ? body : `${body}\n`}`;
}

function prependLogEntry(raw, date, message) {
  const normalized = String(raw || "# Bundle Log\n").replace(/\r\n/g, "\n").trimEnd();
  const heading = `## ${date}\n${message}`;
  const firstDate = normalized.search(/^## \d{4}-\d{2}-\d{2}$/m);
  if (firstDate === -1) return `${normalized}\n\n${heading}\n`;
  return `${normalized.slice(0, firstDate).trimEnd()}\n\n${heading}\n\n${normalized.slice(firstDate).trimStart()}\n`;
}

async function buildRecoveryCopy(rootPath, recoveryDirectory, snapshot, plan) {
  const original = path.join(recoveryDirectory, "original");
  await fs.mkdir(original, { recursive: true });
  for (const file of snapshot.files) {
    const target = path.join(original, file.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(rootPath, file.path), target);
  }
  const manifest = {
    format: "onyx.okf-migration-recovery",
    version: OKF_MIGRATION_VERSION,
    sourceRoot: rootPath,
    planHash: plan.planHash,
    aggregateHash: snapshot.aggregateHash,
    files: snapshot.files,
  };
  await fs.writeFile(path.join(recoveryDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const runbook = `# Restore OKF v${plan.fromVersion} bundle\n\nThis recovery directory contains the complete pre-migration bundle under \`original/\`. Verify checksums before restoring.\n\n\`onyx migrate restore --recovery-dir "${recoveryDirectory}" --target /path/to/empty-restore-target --confirm\`\n\nThe restore command refuses a non-empty target and verifies the aggregate checksum after copying.\n`;
  await fs.writeFile(path.join(recoveryDirectory, "RESTORE.md"), runbook, "utf8");
}

async function rollbackFromRecovery(rootPath, recoveryDirectory, originalPaths, writtenPaths) {
  for (const relativePath of writtenPaths.reverse()) {
    const target = path.join(rootPath, relativePath);
    if (originalPaths.has(relativePath)) await fs.copyFile(path.join(recoveryDirectory, "original", relativePath), target);
    else await fs.rm(target, { force: true });
  }
}

async function snapshotDirectory(rootPath) {
  const relativePaths = [];
  const walk = async (directory, prefix = "") => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      // OKF v0.3 §3.2: dot-prefixed paths (.git, .claude, ...) are not part of the bundle and are neither migrated nor
      // copied into the recovery directory. Onyx's own audit log is kept: migration appends to it and must restore it.
      if (entry.name.startsWith(".") && relativePath !== AUDIT_LOG_PATH) continue;
      const absolutePath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new OnyxMigrationError("symlink_unsupported", `Migration refuses symbolic links: ${relativePath}`);
      if (entry.isDirectory()) await walk(absolutePath, relativePath);
      else if (entry.isFile()) relativePaths.push(relativePath);
    }
  };
  await walk(rootPath);
  const files = [];
  const contents = {};
  for (const relativePath of relativePaths.sort()) {
    const bytes = await fs.readFile(path.join(rootPath, relativePath));
    files.push({ path: relativePath, bytes: bytes.length, sha256: sha256(bytes) });
    if (relativePath.endsWith(".md") || relativePath === AUDIT_LOG_PATH) contents[relativePath] = bytes.toString("utf8");
  }
  return { files, contents, aggregateHash: hashCanonical(files) };
}

async function requireStandardDirectory(root) {
  const rootPath = path.resolve(root);
  const stat = await fs.stat(rootPath).catch(() => undefined);
  if (!stat?.isDirectory()) throw new OnyxMigrationError("root_invalid", "Migration supports standard directory bundles only.");
  if (await exists(path.join(rootPath, "onyx-encrypted-folder.json"))) throw new OnyxMigrationError("protected_excluded", "Existing encrypted/protected bundles are excluded from v0.1 migration.");
  return rootPath;
}

function requireTimestampMode(mode) {
  if (!OKF_TIMESTAMP_MODES.includes(mode)) throw new OnyxMigrationError("options_invalid", `timestampMode must be one of ${OKF_TIMESTAMP_MODES.join(", ")}.`);
  return mode;
}

function requireMigrationActor(mode, actor) {
  const value = String(actor ?? "").trim();
  if (!value) throw new OnyxMigrationError("actor_required", `${mode} migration requires an explicit actor.`);
  if (mode !== "leave" && !/^human:[^\s:]+$/.test(value)) {
    throw new OnyxMigrationError("actor_required", `${mode} migration requires an explicit human:<id> actor.`);
  }
  if (!/^(?:human:[^\s:]+|process:[^\s:]+|[^\s/:]+\/[^\s/]+)$/.test(value)) {
    throw new OnyxMigrationError("actor_invalid", "Migration actor must use human:<name>, process:<name>, or <tool>/<version>.");
  }
  return value;
}

function requireMigrationCaller(caller) {
  const value = String(caller ?? "").trim();
  if (!value) throw new OnyxMigrationError("caller_invalid", "Migration caller transport is required.");
  return value;
}

async function appendMigrationFailure(rootPath, { actor, caller, error }) {
  const code = error instanceof OnyxMigrationError && error.code ? error.code : "apply_failed";
  const reasons = {
    actor_mismatch: "The apply actor did not match the confirmed migration plan.",
    caller_mismatch: "The apply transport did not match the confirmed migration plan.",
    confirmation_required: "The migration confirmation was incomplete.",
    plan_invalid: "The migration plan failed integrity validation.",
    plan_root_mismatch: "The migration plan belonged to a different bundle.",
    plan_stale: "The confirmed migration plan was stale.",
    recovery_exists: "The recovery destination already existed.",
    source_changed: "The source bundle changed after planning.",
    validation_failed: "The migrated bundle failed validation and was restored.",
  };
  const record = {
    timestamp: new Date().toISOString(),
    caller,
    actor,
    operation: "okf.migration.apply",
    path: "",
    result: "error",
    code,
    reason: reasons[code] ?? "The governed migration failed.",
  };
  try {
    await fs.appendFile(path.join(rootPath, ".onyx-agent-audit.jsonl"), `${JSON.stringify(record)}\n`, "utf8");
  } catch (appendError) {
    throw new OnyxMigrationError("audit_failed", "Unable to persist the required migration failure record.", {
      sideEffect: "operation_status_unknown",
      cause: appendError && typeof appendError.code === "string" ? appendError.code : "io_error",
    });
  }
}

function normalizeOverrides(overrides) {
  const normalized = {};
  for (const [relativePath, mode] of Object.entries(overrides)) normalized[String(relativePath).replace(/\\/g, "/")] = requireTimestampMode(mode);
  return Object.fromEntries(Object.entries(normalized).sort(([left], [right]) => left.localeCompare(right)));
}

function isConceptPath(relativePath) {
  return relativePath.endsWith(".md") && !["index.md", "log.md"].includes(path.posix.basename(relativePath));
}

function changeRecord(relativePath, before, after, reasons) {
  return { path: relativePath, beforeHash: sha256(Buffer.from(before)), afterHash: sha256(Buffer.from(after)), reasons };
}

function planWithoutEnvelope(plan) {
  const { ok: _ok, dryRun: _dryRun, planHash: _planHash, ...core } = plan;
  return core;
}

function hashCanonical(value) {
  return sha256(Buffer.from(stableJson(value)));
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeAtomic(target, bytes) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.onyx-migration-${process.pid}-${Date.now()}.tmp`;
  await fs.writeFile(temp, bytes);
  await fs.rename(temp, target);
}

async function exists(target) {
  return fs.access(target).then(() => true, () => false);
}

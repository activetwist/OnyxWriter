import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  declaredOkfVersion,
  normalizeVerified,
  patchStandaloneFrontmatterFields,
  validateBundle,
} from "./nodeRuntime.mjs";

export const OKF_MIGRATION_VERSION = 1;
export const OKF_TIMESTAMP_MODES = Object.freeze(["leave", "authorship", "review"]);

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
  if (declaredVersion !== "0.1") {
    throw new OnyxMigrationError("version_not_migratable", "Migration requires a standard directory bundle declaring OKF 0.1.", { declaredVersion });
  }
  const timestampMode = requireTimestampMode(options.timestampMode ?? "leave");
  const actor = requireMigrationActor(timestampMode, options.actor);
  const caller = requireMigrationCaller(options.caller ?? "operator");
  const plannedAt = options.plannedAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(plannedAt))) throw new OnyxMigrationError("options_invalid", "plannedAt must be an ISO 8601 datetime.");
  const perDocument = normalizeOverrides(options.perDocument ?? {});
  const transform = buildMigrationTransform(source.contents, { timestampMode, actor, caller, plannedAt, perDocument });
  const planCore = {
    format: "onyx.okf-migration-plan",
    version: OKF_MIGRATION_VERSION,
    rootPath,
    fromVersion: "0.1",
    toVersion: "0.2",
    timestampMode,
    actor,
    caller,
    plannedAt,
    perDocument,
    sourceFiles: source.files,
    sourceAggregateHash: source.aggregateHash,
    defaultRecoveryDirectory: `${rootPath}-migration-0.1-to-0.2`,
    changes: transform.changes,
    summary: transform.summary,
    ambiguousCitations: transform.ambiguousCitations,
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

  const transform = buildMigrationTransform(current.contents, {
    timestampMode: plan.timestampMode,
    actor: plan.actor,
    caller: plan.caller,
    plannedAt: plan.plannedAt,
    perDocument: plan.perDocument,
  });
  const recomputedCore = { ...planWithoutEnvelope(plan), changes: transform.changes, summary: transform.summary, ambiguousCitations: transform.ambiguousCitations };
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
      summary: transform.summary,
      changes: transform.changes,
      ambiguousCitations: transform.ambiguousCitations,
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
  const runbook = `# Restore OKF v0.1 bundle\n\nThis recovery directory contains the complete pre-migration bundle under \`original/\`. Verify checksums before restoring.\n\n\`onyx migrate restore --recovery-dir "${recoveryDirectory}" --target /path/to/empty-restore-target --confirm\`\n\nThe restore command refuses a non-empty target and verifies the aggregate checksum after copying.\n`;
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
    if (relativePath.endsWith(".md") || relativePath === ".onyx-agent-audit.jsonl") contents[relativePath] = bytes.toString("utf8");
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

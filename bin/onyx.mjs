#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import {
  bundleInfo,
  checkLinks,
  changesSince,
  createDocument,
  deletePath,
  graphSummary,
  importAsset,
  impactSince,
  listBundleTree,
  movePath,
  OnyxCoreError,
  readDocument,
  refreshManagedIndexes,
  renamePath,
  updateDocument,
  validateBundle,
  OKF_CAPABILITIES,
} from "../src/lib/onyx-core/nodeRuntime.mjs";
import {
  checkEncryptedFolderConflicts,
  encryptedFolderInfo,
  initializeEncryptedFolder,
  listEncryptedFolder,
  readEncryptedDocument,
  writeEncryptedDocument,
} from "../src/lib/storage/encryptedFolder.mjs";
import { openSealedBundle, readSealedDocument, sealDirectoryBundle, updateSealedDocument } from "../src/lib/storage/sealedBundle.mjs";
import { ONYX_VERSION } from "../src/lib/onyx-core/version.mjs";
import { applyOkfMigration, planOkfMigration, restoreOkfMigration } from "../src/lib/onyx-core/migration.mjs";

const args = parseArgs(process.argv.slice(2));

try {
  const result = await dispatch(args);
  writeResult(result, args.flags.json);
  const verdictExit = verdictExitCodeFor(args, result);
  if (verdictExit) process.exitCode = verdictExit;
} catch (error) {
  writeError(error, args.flags.json);
  process.exit(exitCodeFor(error));
}

async function dispatch({ positionals, flags }) {
  const [group, action] = positionals;
  if (flags.version) return ONYX_VERSION;
  if (group === "version") {
    return flags.json
      ? { ok: true, application: { name: "Onyx Writer", version: ONYX_VERSION }, okf: OKF_CAPABILITIES }
      : `Onyx Writer ${ONYX_VERSION}\nReads: OKF ${OKF_CAPABILITIES.reads.join(", ")}\nAuthors: OKF ${OKF_CAPABILITIES.authors}`;
  }
  if (!group || flags.help || group === "help") return help();
  if (group === "encrypted" && action === "init") {
    return initializeEncryptedFolder(requireRoot(flags), requirePassphrase(flags), {
      name: flags.name,
      seed: flags.seed === undefined ? true : flags.seed !== "false",
    });
  }
  if (group === "encrypted" && action === "info") return encryptedFolderInfo(requireRoot(flags), requirePassphrase(flags));
  if (group === "encrypted" && action === "list") return listEncryptedFolder(requireRoot(flags), requirePassphrase(flags));
  if (group === "encrypted" && action === "read") return readEncryptedDocument(requireRoot(flags), requirePassphrase(flags), requireFlag(flags, "path"));
  if (group === "encrypted" && action === "write") {
    return writeEncryptedDocument(requireRoot(flags), requirePassphrase(flags), requireFlag(flags, "path"), await contentFromFlags(flags, true), {
      expectedGeneration: flags["expected-generation"] === undefined ? undefined : Number(flags["expected-generation"]),
      actor: flags.actor,
    });
  }
  if (group === "encrypted" && action === "conflicts") {
    return checkEncryptedFolderConflicts(requireRoot(flags), requirePassphrase(flags), requireFlag(flags, "expected-generation"));
  }
  if (group === "sealed" && action === "create") {
    return sealDirectoryBundle(requireFlag(flags, "source"), requireFlag(flags, "target"), requirePassphrase(flags), { name: flags.name });
  }
  if (group === "sealed" && action === "info") {
    const sealed = await openSealedBundle(requireFlag(flags, "target"), requirePassphrase(flags));
    return {
      ok: true,
      targetFile: sealed.targetFile,
      header: sealed.header,
      bundleName: sealed.archive.bundleName,
      fileCount: Object.keys(sealed.archive.files).length,
      updatedAt: sealed.archive.updatedAt,
    };
  }
  if (group === "sealed" && action === "read") return readSealedDocument(requireFlag(flags, "target"), requirePassphrase(flags), requireFlag(flags, "path"));
  if (group === "sealed" && action === "write") {
    return updateSealedDocument(requireFlag(flags, "target"), requirePassphrase(flags), requireFlag(flags, "path"), await contentFromFlags(flags, true), { actor: flags.actor });
  }
  if (group === "migrate" && action === "plan") {
    return planOkfMigration(requireRoot(flags), {
      timestampMode: flags["timestamp-mode"] ?? "leave",
      actor: requireActor(flags),
      caller: "cli",
      plannedAt: flags["planned-at"],
      perDocument: jsonFlag(flags, "per-document-json") ?? {},
    });
  }
  if (group === "migrate" && action === "apply") {
    const plan = JSON.parse(await readFile(requireFlag(flags, "plan-file"), "utf8"));
    return applyOkfMigration(requireRoot(flags), plan, {
      actor: requireActor(flags),
      caller: "cli",
      confirm: flags.confirm === true || flags.confirm === "true",
      confirmPlanHash: requireFlag(flags, "confirm-plan-hash"),
      recoveryDirectory: flags["recovery-dir"],
    });
  }
  if (group === "migrate" && action === "restore") {
    if (!(flags.confirm === true || flags.confirm === "true")) throw new OnyxCoreError("usage", "Migration restore requires --confirm.");
    return restoreOkfMigration(requireFlag(flags, "recovery-dir"), requireFlag(flags, "target"));
  }
  const root = requireRoot(flags);
  if (group === "changes" && action === undefined) return changesSince(root, requireFlag(flags, "since"));
  if (group === "impact" && action === undefined) return impactSince(root, requireFlag(flags, "since"));
  if (group === "bundle" && action === "info") return bundleInfo(root);
  if (group === "bundle" && action === "tree") return listBundleTree(root, { includeOtherFiles: Boolean(flags.all) });
  if (group === "bundle" && action === "validate") return validateBundle(root);
  if (group === "doc" && action === "read") return readDocument(root, requireFlag(flags, "path"));
  if (group === "doc" && action === "create") {
    return createDocument(root, requireFlag(flags, "path"), {
      title: flags.title,
      type: flags.type,
      contents: await contentFromFlags(flags),
      caller: "cli",
      ...metadataOptions(flags),
    });
  }
  if (group === "doc" && action === "update") {
    return updateDocument(root, requireFlag(flags, "path"), await contentFromFlags(flags, true), {
      expectedHash: flags["expected-hash"],
      expectedMtimeMs: flags["expected-mtime-ms"] === undefined ? undefined : Number(flags["expected-mtime-ms"]),
      caller: "cli",
      ...metadataOptions(flags),
      unsetFields: repeatedFlag(flags, "unset"),
    });
  }
  if (group === "doc" && action === "move") return movePath(root, requireFlag(flags, "from"), requireFlag(flags, "to"), { actor: requireActor(flags), caller: "cli" });
  if (group === "doc" && action === "rename") return renamePath(root, requireFlag(flags, "path"), requireFlag(flags, "name"), { actor: requireActor(flags), caller: "cli" });
  if (group === "doc" && action === "delete") return deletePath(root, requireFlag(flags, "path"), { actor: requireActor(flags), caller: "cli" });
  if (group === "index" && action === "refresh") return refreshManagedIndexes(root, { actor: requireActor(flags), caller: "cli" });
  if (group === "links" && action === "check") return checkLinks(root);
  if (group === "graph" && action === "export") return graphSummary(root);
  if (group === "asset" && action === "import") return importAsset(root, requireFlag(flags, "source"), { actor: requireActor(flags), caller: "cli" });
  throw new OnyxCoreError("usage", `Unknown command: ${[group, action].filter(Boolean).join(" ")}`);
}

function metadataOptions(flags) {
  const actor = requireActor(flags);
  const generated = flags.actor || flags["generated-at"]
    ? { by: actor, at: flags["generated-at"] }
    : undefined;
  return {
    actor,
    resource: flags.resource,
    tags: jsonFlag(flags, "tags-json"),
    generated,
    verified: jsonFlag(flags, "verified-json"),
    sources: jsonFlag(flags, "sources-json"),
    usageWindow: jsonFlag(flags, "usage-window-json"),
    status: flags.status,
    staleAfter: flags["stale-after"],
  };
}

function jsonFlag(flags, key) {
  const value = flags[key];
  if (value === undefined || value === true) return undefined;
  try {
    return JSON.parse(String(value));
  } catch (error) {
    throw new OnyxCoreError("usage", `--${key} must contain valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function repeatedFlag(flags, key) {
  const value = flags[key];
  if (value === undefined) return undefined;
  const values = Array.isArray(value) ? value : [value];
  if (values.some((entry) => entry === true || entry === "")) {
    throw new OnyxCoreError("usage", `--${key} requires a field name each time it is used.`);
  }
  return values.map(String);
}

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) {
      positionals.push(value);
      continue;
    }
    const [rawKey, inlineValue] = value.slice(2).split("=");
    const key = rawKey.trim();
    if (!key) continue;
    if (inlineValue !== undefined) {
      flags[key] = key === "unset" ? [...(Array.isArray(flags[key]) ? flags[key] : []), inlineValue] : inlineValue;
      continue;
    }
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = key === "unset" ? [...(Array.isArray(flags[key]) ? flags[key] : []), true] : true;
      continue;
    }
    flags[key] = key === "unset" ? [...(Array.isArray(flags[key]) ? flags[key] : []), next] : next;
    index += 1;
  }
  return { positionals, flags };
}

function requireRoot(flags) {
  return requireFlag(flags, "root");
}

function requirePassphrase(flags) {
  return requireFlag(flags, "passphrase");
}

function requireActor(flags) {
  const value = flags.actor;
  if (value === undefined || value === true || value === "") {
    throw new OnyxCoreError("actor_required", "An explicit actor is required for governed writes.", {
      path: String(flags.path ?? flags.from ?? ""),
    });
  }
  return String(value);
}

function requireFlag(flags, key) {
  const value = flags[key];
  if (value === undefined || value === true || value === "") throw new OnyxCoreError("usage", `Missing required --${key}.`);
  return String(value);
}

async function contentFromFlags(flags, required = false) {
  if (flags["content-file"]) return readFile(String(flags["content-file"]), "utf8");
  if (flags.content !== undefined && flags.content !== true) return String(flags.content);
  if (required) throw new OnyxCoreError("usage", "Provide --content or --content-file.");
  return "";
}

function writeResult(result, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (typeof result === "string") {
    process.stdout.write(`${result}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

function writeError(error, json) {
  const typedCode = error instanceof OnyxCoreError || (error && typeof error.code === "string") ? error.code : "error";
  const payload = {
    ok: false,
    code: typedCode,
    message: error instanceof Error ? error.message : String(error),
    details: error && typeof error.details === "object" ? error.details : undefined,
  };
  if (json) process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`);
  else process.stderr.write(`${payload.code}: ${payload.message}\n`);
}

// Verdict commands report a failed check with a nonzero exit so scripted verification can fail.
// The JSON body is identical either way; only the exit status carries the verdict.
// (Declared inside the function: the top-level await above runs before any module-level const below it.)
function verdictExitCodeFor({ positionals }, result) {
  const verdictCommands = ["bundle validate", "links check"];
  const verdictFailedExit = 65;
  if (!verdictCommands.includes(positionals.slice(0, 2).join(" "))) return 0;
  return result && typeof result === "object" && result.ok === false ? verdictFailedExit : 0;
}

function exitCodeFor(error) {
  const code = error && typeof error.code === "string" ? error.code : "";
  if (code === "conflict" || code === "source_changed" || code === "plan_stale") return 3;
  if (code === "usage" || code === "confirmation_required") return 64;
  if (code === "unsafe_path" || code === "reserved" || code.endsWith("_excluded")) return 65;
  return 1;
}

function help() {
  return `Onyx Writer CLI

Usage:
  onyx --version
  onyx version [--json]
  onyx bundle info --root .plandocs [--json]
  onyx bundle tree --root .plandocs [--json]
  onyx bundle validate --root .plandocs [--json]
  onyx changes --root .plandocs --since <ISO|cursor> [--json]
  onyx impact --root .plandocs --since <ISO|cursor> [--json]
  onyx doc create --root .plandocs --path notes/example.md --type note --title "Example" --actor human:you
  onyx doc read --root .plandocs --path notes/example.md [--json]
  onyx doc update --root .plandocs --path notes/example.md --content-file update.md --actor human:you [--expected-hash HASH] [--unset FIELD ...]
  onyx doc move --root .plandocs --from notes/example.md --to archive/example.md --actor human:you
  onyx doc rename --root .plandocs --path notes/example.md --name renamed.md --actor human:you
  onyx doc delete --root .plandocs --path notes/example.md --actor human:you
  onyx index refresh --root .plandocs --actor human:you
  onyx links check --root .plandocs [--json]
  onyx graph export --root .plandocs [--json]
  onyx asset import --root .plandocs --source ./diagram.svg --actor human:you

Encrypted folder storage:
  onyx encrypted init --root ./RemoteEncrypted --passphrase "..." --name "My Bundle"
  onyx encrypted info --root ./RemoteEncrypted --passphrase "..." [--json]
  onyx encrypted list --root ./RemoteEncrypted --passphrase "..." [--json]
  onyx encrypted read --root ./RemoteEncrypted --passphrase "..." --path index.md [--json]
  onyx encrypted write --root ./RemoteEncrypted --passphrase "..." --path notes/example.md --content-file update.md --actor human:you [--expected-generation N]
  onyx encrypted conflicts --root ./RemoteEncrypted --passphrase "..." --expected-generation N

Sealed bundle prototype:
  onyx sealed create --source .plandocs --target bundle.onyxsealed --passphrase "..."
  onyx sealed info --target bundle.onyxsealed --passphrase "..."
  onyx sealed read --target bundle.onyxsealed --passphrase "..." --path index.md
  onyx sealed write --target bundle.onyxsealed --passphrase "..." --path notes/example.md --content-file update.md --actor human:you

Explicit OKF migration (standard directory bundles only):
  onyx migrate plan --root ./bundle --timestamp-mode leave --actor human:you --json   (declared 0.1 -> 0.2, or declared 0.2 -> 0.3)
  onyx migrate apply --root ./bundle --plan-file plan.json --actor human:you --confirm --confirm-plan-hash HASH [--recovery-dir PATH]
  onyx migrate restore --recovery-dir PATH --target EMPTY_PATH --confirm

OKF v0.2 metadata flags:
  --actor ACTOR --resource URI --tags-json JSON --verified-json JSON --sources-json JSON
  --usage-window-json JSON --status draft|stable|deprecated --stale-after YYYY-MM-DD
  Update-only clear: repeat --unset FIELD for resource, tags, verified, sources,
  usage_window, status, or stale_after. generated is always refreshed and cannot be cleared.

Change navigation:
  --since accepts an ISO datetime for the first drain or the opaque nextCursor returned by a prior drain.
  Consumers retain their own cursors. New records expose audit.actor; legacy records report actor unavailable.
  index.refresh is classified as maintenance. Impact joins changes to the current graph, not historical state.
`;
}

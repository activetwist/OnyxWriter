import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { AGENT_AUDIT_LOG, joinCurrentImpact, queryRecordedChanges } from "./changeNavigation.mjs";

export { AGENT_AUDIT_LOG } from "./changeNavigation.mjs";
export const INDEX_MANAGED_START = "<!-- onyxwriter:index:start -->";
export const INDEX_MANAGED_END = "<!-- onyxwriter:index:end -->";

export const MANAGED_FRONTMATTER_FIELDS = Object.freeze([
  "resource",
  "tags",
  "verified",
  "sources",
  "usage_window",
  "status",
  "stale_after",
]);
const MANAGED_FRONTMATTER_FIELD_SET = new Set(MANAGED_FRONTMATTER_FIELDS);
// Node-core source of truth for OKF versions; mirrors src/lib/okf/capabilities.ts (parity-tested).
export const OKF_READ_VERSIONS = Object.freeze(["0.1", "0.2", "0.3"]);
export const OKF_AUTHOR_VERSION = "0.3";
/** Declared versions that receive governed authoring: generated stamp, managed-frontmatter preservation, unset validation. */
export const OKF_GOVERNED_VERSIONS = Object.freeze(["0.2", "0.3"]);

export function isGovernedOkfVersion(version) {
  return OKF_GOVERNED_VERSIONS.includes(version);
}

/** Refuse a provenance-bearing write into a bundle whose declared OKF version cannot be authored. */
export function assertAuthorableVersion(declaredVersion, relativePath) {
  if (declaredVersion === "unknown") {
    throw new OnyxCoreError("version_unsupported", "This bundle declares an OKF version Onyx Writer cannot author; nothing was written.", { path: relativePath });
  }
}
export const OKF_CAPABILITIES = Object.freeze({
  reads: OKF_READ_VERSIONS,
  authors: OKF_AUTHOR_VERSION,
  preservesUnknownFrontmatter: true,
  explicitActorRequired: true,
});
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg"]);
const IGNORED_NAMES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vscode",
  "coverage",
  "vendor",
  AGENT_AUDIT_LOG,
]);

export class OnyxCoreError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "OnyxCoreError";
    this.code = code;
    this.details = details;
  }
}

export async function bundleInfo(root) {
  const rootPath = await ensureRoot(root);
  const tree = await listBundleTree(rootPath);
  const markdownPaths = collectMarkdownPaths(tree, { includeSystemFiles: true });
  const rootIndex = await fs.readFile(path.join(rootPath, "index.md"), "utf8").catch(() => undefined);
  const declaredVersion = declaredOkfVersion(rootIndex);
  return {
    rootPath,
    name: path.basename(rootPath),
    okfVersion: declaredVersion,
    declaredOkfVersion: declaredVersion,
    okfCapabilities: OKF_CAPABILITIES,
    markdownCount: markdownPaths.length,
    ignoredNames: [...IGNORED_NAMES].sort(),
    auditLog: AGENT_AUDIT_LOG,
  };
}

export async function listBundleTree(root, options = {}) {
  const rootPath = await ensureRoot(root);
  const rootName = path.basename(rootPath);
  const rootEntry = await listEntry(rootPath, rootPath, rootName, "", options);
  return rootEntry ?? { name: rootName, path: "", kind: "folder", reserved: false, children: [] };
}

export async function validateBundle(root) {
  const rootPath = await ensureRoot(root);
  const tree = await listBundleTree(rootPath, { includeOtherFiles: false });
  const markdownPaths = collectMarkdownPaths(tree, { includeSystemFiles: true });
  const knownPaths = new Set(markdownPaths);
  const documents = [];
  const diagnostics = [];
  for (const relativePath of markdownPaths) {
    const contents = await readText(rootPath, relativePath);
    const result = validateOkfText(relativePath, contents, knownPaths);
    documents.push({ path: relativePath, ...result });
    diagnostics.push(...result.errors, ...result.warnings, ...result.notices);
  }
  return {
    ok: diagnostics.every((diagnostic) => diagnostic.severity !== "error"),
    rootPath,
    documentCount: markdownPaths.length,
    diagnostics,
    documents,
  };
}

export async function changesSince(root, since) {
  const rootPath = await ensureRoot(root);
  try {
    return await queryRecordedChanges(rootPath, since);
  } catch (error) {
    if (error && typeof error.code === "string") {
      throw new OnyxCoreError(error.code, error instanceof Error ? error.message : String(error), error.details ?? {});
    }
    throw error;
  }
}

export async function impactSince(root, since) {
  const changes = await changesSince(root, since);
  const graph = await graphSummary(root);
  return joinCurrentImpact(changes, graph);
}

export async function readDocument(root, relativePath) {
  const rootPath = await ensureRoot(root);
  const cleanPath = requireMarkdownPath(relativePath, { allowReserved: true });
  const absolutePath = await resolveExistingPath(rootPath, cleanPath);
  const contents = await fs.readFile(absolutePath, "utf8");
  const stat = await fs.stat(absolutePath);
  const result = {
    path: cleanPath,
    contents,
    hash: hashText(contents),
    mtimeMs: stat.mtimeMs,
  };
  try {
    return { ...result, frontmatter: parseDocument(cleanPath, contents).frontmatter };
  } catch (error) {
    const parseError = error instanceof OnyxCoreError && error.code === "parse"
      ? error
      : new OnyxCoreError("parse", error instanceof Error ? error.message : String(error), { path: cleanPath });
    return {
      ...result,
      frontmatter: null,
      frontmatterError: { code: "parse", message: parseError.message },
    };
  }
}

export async function createDocument(root, relativePath, options = {}) {
  const rootPath = await ensureRoot(root);
  const event = auditEvent(options, "document.create", auditPathHint(relativePath));
  let createdPath = "";
  return runAuditedMutation(rootPath, event, async ({ actor }) => {
    const cleanPath = requireMarkdownPath(relativePath, { allowReserved: false });
    event.path = cleanPath;
    const absolutePath = await resolveNewPath(rootPath, cleanPath);
    const exists = await pathExists(absolutePath);
    if (exists) throw new OnyxCoreError("exists", `Document already exists: ${cleanPath}`, { path: cleanPath });
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    let contents = ensureConceptDocument(cleanPath, options.contents ?? "", {
      type: options.type ?? "note",
      title: options.title ?? markdownTitleFallback(cleanPath),
    });
    // A bundle with no root index is about to get one declaring OKF_AUTHOR_VERSION (refreshManagedIndexes below),
    // so its first document is authored at that version rather than born unstamped.
    const declaredVersion = (await pathExists(path.join(rootPath, "index.md"))) ? await bundleDeclaredVersion(rootPath) : OKF_AUTHOR_VERSION;
    assertAuthorableVersion(declaredVersion, cleanPath);
    if (isGovernedOkfVersion(declaredVersion)) contents = prepareStandaloneV02Document(cleanPath, contents, { ...options, actor });
    await atomicWriteText(absolutePath, contents);
    createdPath = absolutePath;
    await refreshManagedIndexes(rootPath, { actor, caller: "core" });
    const written = await readDocument(rootPath, cleanPath);
    return { ok: true, document: written };
  }, {
    onAuditFailure: async () => {
      if (!createdPath) return false;
      await fs.rm(createdPath, { force: true });
      await refreshManagedIndexes(rootPath, { audit: false });
      return true;
    },
  });
}

export async function updateDocument(root, relativePath, contents, options = {}) {
  const rootPath = await ensureRoot(root);
  const event = auditEvent(options, "document.update", auditPathHint(relativePath));
  let rollback;
  return runAuditedMutation(rootPath, event, async ({ actor }) => {
    const cleanPath = requireMarkdownPath(relativePath, { allowReserved: false });
    event.path = cleanPath;
    const current = await readDocument(rootPath, cleanPath);
    assertWritePrecondition(current, options);
    const supplied = String(contents ?? "");
    const suppliedHasFrontmatter = supplied.replace(/\r\n/g, "\n").startsWith("---\n");
    let nextContents = suppliedHasFrontmatter
      ? ensureConceptDocument(cleanPath, supplied, { type: options.type ?? "note", title: options.title ?? markdownTitleFallback(cleanPath) })
      : replaceStandaloneDocumentBody(current.contents, supplied);
    const declaredVersion = await bundleDeclaredVersion(rootPath);
    assertAuthorableVersion(declaredVersion, cleanPath);
    let unsetFields = [];
    if (isGovernedOkfVersion(declaredVersion)) {
      const incomingFrontmatter = suppliedHasFrontmatter ? parseDocument(cleanPath, nextContents).frontmatter : undefined;
      unsetFields = validateUnsetFields(cleanPath, options, incomingFrontmatter);
      if (suppliedHasFrontmatter) nextContents = preserveManagedFrontmatter(cleanPath, current.contents, nextContents, incomingFrontmatter);
      nextContents = prepareStandaloneV02Document(cleanPath, nextContents, { ...options, actor, unsetFields });
    }
    event.removedFields = unsetFields.length ? unsetFields : undefined;
    const absolutePath = await resolveExistingPath(rootPath, cleanPath);
    await atomicWriteText(absolutePath, nextContents);
    rollback = async () => {
      await atomicWriteText(absolutePath, current.contents);
      await refreshManagedIndexes(rootPath, { audit: false });
      return true;
    };
    await refreshManagedIndexes(rootPath, { actor, caller: "core" });
    return { ok: true, document: await readDocument(rootPath, cleanPath) };
  }, { onAuditFailure: async () => rollback ? rollback() : false });
}

export async function deletePath(root, relativePath, options = {}) {
  const rootPath = await ensureRoot(root);
  const event = auditEvent(options, "path.delete", auditPathHint(relativePath));
  return runAuditedMutation(rootPath, event, async ({ actor }) => {
    const cleanPath = normalizeWorkspacePath(relativePath);
    event.path = cleanPath;
    if (!cleanPath) throw new OnyxCoreError("unsafe_path", "Bundle root cannot be deleted.");
    if (isReservedMarkdown(cleanPath)) throw new OnyxCoreError("reserved", "Reserved system files cannot be deleted.", { path: cleanPath });
    const absolutePath = await resolveExistingPath(rootPath, cleanPath);
    await fs.rm(absolutePath, { recursive: true, force: false });
    await refreshManagedIndexes(rootPath, { actor, caller: "core" });
    return { ok: true, path: cleanPath };
  });
}

export async function movePath(root, fromPath, toPath, options = {}) {
  const rootPath = await ensureRoot(root);
  const event = auditEvent(options, options.operation ?? "path.move", auditPathHint(fromPath), auditPathHint(toPath));
  return runAuditedMutation(rootPath, event, async ({ actor }) => performMove(rootPath, fromPath, toPath, actor, event));
}

export async function renamePath(root, relativePath, newName, options = {}) {
  const rootPath = await ensureRoot(root);
  const event = auditEvent(options, "path.rename", auditPathHint(relativePath));
  return runAuditedMutation(rootPath, event, async ({ actor }) => {
    const cleanPath = normalizeWorkspacePath(relativePath);
    event.path = cleanPath;
    const safeName = String(newName ?? "").trim();
    if (!safeName || safeName.includes("/") || safeName.includes("\\")) {
      throw new OnyxCoreError("unsafe_path", "New name must be a single path segment.");
    }
    const target = normalizeWorkspacePath([...cleanPath.split("/").slice(0, -1), safeName].filter(Boolean).join("/"));
    return performMove(rootPath, cleanPath, target, actor, event);
  });
}

async function performMove(rootPath, fromPath, toPath, actor, event) {
  const cleanFrom = normalizeWorkspacePath(fromPath);
  const cleanTo = normalizeWorkspacePath(toPath);
  event.path = cleanFrom;
  event.targetPath = cleanTo;
  if (!cleanFrom || !cleanTo) throw new OnyxCoreError("unsafe_path", "Move paths must be inside the bundle.");
  if (cleanTo.startsWith(`${cleanFrom}/`)) throw new OnyxCoreError("unsafe_path", "Cannot move an item into itself.", { from: cleanFrom, to: cleanTo });
  if (isReservedMarkdown(cleanFrom) || isReservedMarkdown(cleanTo)) {
    throw new OnyxCoreError("reserved", "Reserved system files cannot be moved or renamed.", { from: cleanFrom, to: cleanTo });
  }
  const sourceAbsolute = await resolveExistingPath(rootPath, cleanFrom);
  const targetAbsolute = await resolveNewPath(rootPath, cleanTo);
  if (await pathExists(targetAbsolute)) throw new OnyxCoreError("exists", `Target already exists: ${cleanTo}`, { path: cleanTo });
  const movedMarkdown = await movedMarkdownPaths(rootPath, cleanFrom, cleanTo);
  await fs.mkdir(path.dirname(targetAbsolute), { recursive: true });
  await fs.rename(sourceAbsolute, targetAbsolute);
  await repairLinksForMoves(rootPath, movedMarkdown);
  await refreshManagedIndexes(rootPath, { actor, caller: "core" });
  return { ok: true, from: cleanFrom, to: cleanTo, movedMarkdown };
}

export async function refreshManagedIndexes(root, options = {}) {
  const rootPath = await ensureRoot(root);
  if (options.audit === false) return writeManagedIndexes(rootPath);
  const event = auditEvent(options, "index.refresh", "");
  return runAuditedMutation(rootPath, event, async () => writeManagedIndexes(rootPath));
}

async function writeManagedIndexes(rootPath) {
  const tree = await listBundleTree(rootPath, { includeOtherFiles: false });
  // OKF v0.3 §3.2: dot-prefixed files and directories are not part of the bundle, so Onyx never writes an index
  // into one (for example .claude). Their validation scope is unchanged.
  const directories = collectDirectoryPaths(tree).filter((directoryPath) => !isDotPath(directoryPath));
  const metadata = await conceptIndexMetadata(rootPath, tree);
  for (const directoryPath of directories) {
    const indexPath = indexPathForDirectory(directoryPath);
    const absolutePath = await resolvePath(rootPath, indexPath);
    const managedBlock = generateDirectoryIndexBlock(tree, directoryPath, "Documents", metadata);
    const existing = (await pathExists(absolutePath)) ? await fs.readFile(absolutePath, "utf8") : defaultIndexContent(tree, directoryPath, metadata);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await atomicWriteText(absolutePath, updateManagedIndexContent(existing, managedBlock));
  }
  return { ok: true, indexCount: directories.length };
}

export async function checkLinks(root) {
  const rootPath = await ensureRoot(root);
  const tree = await listBundleTree(rootPath, { includeOtherFiles: false });
  const markdownPaths = collectMarkdownPaths(tree, { includeSystemFiles: true });
  const knownPaths = new Set(markdownPaths);
  const links = [];
  for (const relativePath of markdownPaths) {
    const contents = await readText(rootPath, relativePath);
    links.push(...indexDocumentLinks(relativePath, contents, knownPaths));
  }
  return {
    ok: links.every((link) => !link.broken),
    links,
    broken: links.filter((link) => link.broken),
  };
}

export async function graphSummary(root) {
  const rootPath = await ensureRoot(root);
  const tree = await listBundleTree(rootPath, { includeOtherFiles: false });
  const markdownPaths = collectMarkdownPaths(tree, { includeSystemFiles: true });
  const knownPaths = new Set(markdownPaths);
  const nodes = [];
  const edges = [];
  const nodeIds = new Set();
  const addNode = (id, payload) => {
    if (nodeIds.has(id)) return;
    nodeIds.add(id);
    nodes.push({ id, ...payload, inbound: 0, outbound: 0 });
  };
  addNode("root:/", { path: "", label: path.basename(rootPath), kind: "root" });
  for (const entry of flattenTree(tree, { includeSystemFiles: true })) {
    if (!entry.path) continue;
    const kind = entry.kind === "folder" ? "folder" : isReservedMarkdown(entry.path) ? "system" : isEditableMarkdown(entry.path) ? "document" : entry.fileType ?? "other";
    addNode(`${kind}:${entry.path}`, {
      path: entry.path,
      label: entry.kind === "file" ? markdownTitleFallback(entry.path) : entry.name,
      kind,
    });
    const parentPath = entry.path.split("/").slice(0, -1).join("/");
    const parentId = parentPath ? `folder:${parentPath}` : "root:/";
    edges.push({ id: `contains:${parentId}->${kind}:${entry.path}`, source: parentId, target: `${kind}:${entry.path}`, kind: "contains" });
  }
  for (const relativePath of markdownPaths) {
    const contents = await readText(rootPath, relativePath);
    for (const link of indexDocumentLinks(relativePath, contents, knownPaths)) {
      if (link.kind !== "internal") continue;
      const targetKind = link.broken ? "broken" : isReservedMarkdown(link.targetPath ?? "") ? "system" : "document";
      const targetId = `${targetKind}:${link.targetPath || link.href}`;
      if (link.broken) addNode(targetId, { path: link.targetPath ?? "", label: link.href, kind: "broken" });
      edges.push({
        id: `${link.broken ? "broken-link" : "link"}:${relativePath}->${link.targetPath || link.href}`,
        source: `${isReservedMarkdown(relativePath) ? "system" : "document"}:${relativePath}`,
        target: targetId,
        kind: link.broken ? "broken-link" : "link",
        label: link.label || link.href,
        broken: link.broken,
      });
    }
  }
  // OKF v0.3 §6.4: a path field that resolves to a concept in the bundle is a directed graph edge.
  for (const relativePath of markdownPaths) {
    if (isReservedMarkdown(relativePath)) continue;
    let frontmatter;
    try {
      frontmatter = parseDocument(relativePath, await readText(rootPath, relativePath)).frontmatter;
    } catch {
      continue;
    }
    for (const { field, value } of pathFieldValues(frontmatter)) {
      const targetPath = resolvePathField(value, relativePath);
      if (!targetPath || !knownPaths.has(targetPath) || isReservedMarkdown(targetPath)) continue;
      edges.push({ id: `path-field:${relativePath}->${targetPath}:${field}`, source: `document:${relativePath}`, target: `document:${targetPath}`, kind: "path-field", label: field, field });
    }
  }
  for (const edge of edges) {
    if (edge.kind === "contains") continue;
    const source = nodes.find((node) => node.id === edge.source);
    const target = nodes.find((node) => node.id === edge.target);
    if (source) source.outbound += 1;
    if (target) target.inbound += 1;
  }
  return { nodes, edges };
}

export async function importAsset(root, sourcePath, options = {}) {
  const rootPath = await ensureRoot(root);
  const event = auditEvent(options, "asset.import", "");
  return runAuditedMutation(rootPath, event, async () => {
    const sourceAbsolute = path.resolve(String(sourcePath ?? ""));
    const extension = path.extname(sourceAbsolute).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension)) throw new OnyxCoreError("unsupported_asset", "Only image assets are supported.", { sourcePath });
    const safeName = sanitizeAssetFilename(path.basename(sourceAbsolute));
    const relativePath = normalizeWorkspacePath(["assets", "images", safeName].join("/"));
    event.path = relativePath;
    const targetAbsolute = await resolveNewPath(rootPath, relativePath);
    await fs.mkdir(path.dirname(targetAbsolute), { recursive: true });
    await fs.copyFile(sourceAbsolute, targetAbsolute);
    return { ok: true, path: relativePath };
  });
}

export async function readAsset(root, relativePath) {
  const rootPath = await ensureRoot(root);
  const cleanPath = normalizeWorkspacePath(relativePath);
  if (!IMAGE_EXTENSIONS.has(path.extname(cleanPath).toLowerCase())) {
    throw new OnyxCoreError("unsupported_asset", "Only image assets can be read through this API.", { path: cleanPath });
  }
  const absolutePath = await resolveExistingPath(rootPath, cleanPath);
  const data = await fs.readFile(absolutePath);
  return { path: cleanPath, mimeType: mimeTypeForPath(cleanPath), data: [...data] };
}

export function normalizeWorkspacePath(input) {
  if (path.isAbsolute(String(input ?? ""))) throw new OnyxCoreError("unsafe_path", "Absolute paths are not allowed inside a bundle.", { path: input });
  const parts = [];
  for (const part of String(input ?? "").replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") throw new OnyxCoreError("unsafe_path", "Path traversal is not allowed.", { path: input });
    parts.push(part);
  }
  return parts.join("/");
}

export function hashText(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function isReservedMarkdown(relativePath) {
  const name = String(relativePath).split("/").pop();
  return name === "index.md" || name === "log.md";
}

export function isEditableMarkdown(relativePath) {
  return relativePath.endsWith(".md") && !isReservedMarkdown(relativePath);
}

export function markdownTitleFallback(relativePath) {
  const basename = String(relativePath).split("/").pop()?.replace(/\.md$/i, "") ?? String(relativePath);
  return basename.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

async function ensureRoot(root) {
  const rootPath = path.resolve(String(root ?? ""));
  if (!rootPath) throw new OnyxCoreError("root_required", "A bundle root is required.");
  const stat = await fs.stat(rootPath).catch(() => null);
  if (!stat || !stat.isDirectory()) throw new OnyxCoreError("root_missing", `Bundle root does not exist: ${rootPath}`, { root: rootPath });
  return fs.realpath(rootPath);
}

async function listEntry(rootPath, absolutePath, name, relativePath, options) {
  if (relativePath && shouldIgnore(relativePath)) return null;
  const stat = await fs.stat(absolutePath);
  if (stat.isDirectory()) {
    const children = [];
    for (const childName of await fs.readdir(absolutePath)) {
      if (IGNORED_NAMES.has(childName)) continue;
      const childRelativePath = normalizeWorkspacePath([relativePath, childName].filter(Boolean).join("/"));
      const child = await listEntry(rootPath, path.join(absolutePath, childName), childName, childRelativePath, options).catch(() => null);
      if (child) children.push(child);
    }
    children.sort(sortEntries);
    return { name, path: relativePath, kind: "folder", reserved: false, children };
  }
  const fileType = fileTypeForPath(relativePath);
  if (!options.includeOtherFiles && fileType === "other") return null;
  return { name, path: relativePath, kind: "file", fileType, reserved: isReservedMarkdown(relativePath), children: [] };
}

function flattenTree(tree, options = {}) {
  const nodes = [];
  const visit = (entry, depth) => {
    if (!entry) return;
    if (entry.kind === "file" && entry.reserved && !options.includeSystemFiles) return;
    nodes.push({ ...entry, depth });
    for (const child of entry.children ?? []) visit(child, depth + 1);
  };
  visit(tree, 0);
  return nodes;
}

function collectMarkdownPaths(tree, options = {}) {
  return flattenTree(tree, options)
    .filter((entry) => entry.kind === "file" && entry.fileType === "markdown")
    .map((entry) => entry.path);
}

function collectDirectoryPaths(tree) {
  return flattenTree(tree, { includeSystemFiles: true })
    .filter((entry) => entry.kind === "folder")
    .map((entry) => entry.path);
}

function sortEntries(a, b) {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

function isDotPath(relativePath) {
  return String(relativePath).split("/").some((part) => part.startsWith("."));
}

/** Frontmatter title and description for each concept, for index entries (OKF v0.3 §8). Unparseable files fall back to the filename. */
async function conceptIndexMetadata(rootPath, tree) {
  const metadata = new Map();
  for (const relativePath of collectMarkdownPaths(tree, { includeSystemFiles: false })) {
    if (isDotPath(relativePath) || !isEditableMarkdown(relativePath)) continue;
    try {
      const { frontmatter } = parseDocument(relativePath, await readText(rootPath, relativePath));
      metadata.set(relativePath, {
        title: typeof frontmatter.title === "string" ? frontmatter.title : undefined,
        description: typeof frontmatter.description === "string" ? frontmatter.description : undefined,
      });
    } catch {
      metadata.set(relativePath, {});
    }
  }
  return metadata;
}

/** One managed index entry. Mirrors indexEntryLine in src/lib/workspace/indexManager.ts. */
function indexEntryLine(title, href, description) {
  const label = String(title).replace(/\s+/g, " ").trim().replace(/([\\[\]])/g, "\\$1");
  const summary = typeof description === "string" ? description.replace(/\s+/g, " ").trim() : "";
  return `* [${label}](${href})${summary ? ` - ${summary}` : ""}`;
}

function shouldIgnore(relativePath) {
  return relativePath.split("/").some((part) => IGNORED_NAMES.has(part));
}

function fileTypeForPath(relativePath) {
  const extension = path.extname(relativePath).toLowerCase();
  if (extension === ".md") return "markdown";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  return "other";
}

async function readText(rootPath, relativePath) {
  return fs.readFile(await resolveExistingPath(rootPath, relativePath), "utf8");
}

async function resolvePath(rootPath, relativePath) {
  const cleanPath = normalizeWorkspacePath(relativePath);
  const absolutePath = path.resolve(rootPath, cleanPath);
  const relative = path.relative(rootPath, absolutePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new OnyxCoreError("unsafe_path", "Resolved path escapes the bundle root.", { path: relativePath });
  }
  return absolutePath;
}

async function resolveExistingPath(rootPath, relativePath) {
  const absolutePath = await resolvePath(rootPath, relativePath);
  const realRoot = await fs.realpath(rootPath);
  const realPath = await fs.realpath(absolutePath);
  const relative = path.relative(realRoot, realPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new OnyxCoreError("unsafe_path", "Resolved path escapes the bundle root.", { path: relativePath });
  }
  return realPath;
}

async function resolveNewPath(rootPath, relativePath) {
  const absolutePath = await resolvePath(rootPath, relativePath);
  const parent = path.dirname(absolutePath);
  const realRoot = await fs.realpath(rootPath);
  const realParent = await fs.realpath(parent).catch(async () => {
    await fs.mkdir(parent, { recursive: true });
    return fs.realpath(parent);
  });
  const relative = path.relative(realRoot, realParent);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new OnyxCoreError("unsafe_path", "Resolved parent escapes the bundle root.", { path: relativePath });
  }
  return absolutePath;
}

function requireMarkdownPath(relativePath, options = {}) {
  const cleanPath = normalizeWorkspacePath(relativePath);
  if (!cleanPath.endsWith(".md")) throw new OnyxCoreError("unsupported_path", "Markdown document paths must end in .md.", { path: cleanPath });
  if (!options.allowReserved && isReservedMarkdown(cleanPath)) throw new OnyxCoreError("reserved", "Reserved system files cannot be mutated through document tools.", { path: cleanPath });
  return cleanPath;
}

async function pathExists(absolutePath) {
  return fs.access(absolutePath).then(() => true, () => false);
}

async function atomicWriteText(absolutePath, contents) {
  const tempPath = `${absolutePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tempPath, contents, "utf8");
  await fs.rename(tempPath, absolutePath);
}

function assertWritePrecondition(current, options) {
  if (options.expectedHash && options.expectedHash !== current.hash) {
    throw new OnyxCoreError("conflict", "Document hash does not match current file contents.", {
      path: current.path,
      expectedHash: options.expectedHash,
      actualHash: current.hash,
    });
  }
  if (options.expectedMtimeMs !== undefined && Number(options.expectedMtimeMs) !== current.mtimeMs) {
    throw new OnyxCoreError("conflict", "Document modified time does not match current file state.", {
      path: current.path,
      expectedMtimeMs: Number(options.expectedMtimeMs),
      actualMtimeMs: current.mtimeMs,
    });
  }
}

function ensureConceptDocument(relativePath, contents, defaults) {
  const normalized = String(contents ?? "").replace(/\r\n/g, "\n");
  if (normalized.startsWith("---\n")) return normalized.endsWith("\n") ? normalized : `${normalized}\n`;
  const heading = firstHeading(normalized) || defaults.title || markdownTitleFallback(relativePath);
  const body = normalized.trim() ? normalized.trimStart() : `# ${heading}\n`;
  const frontmatter = YAML.stringify({ type: defaults.type || "note", title: heading }).trimEnd();
  return `---\n${frontmatter}\n---\n\n${body.endsWith("\n") ? body : `${body}\n`}`;
}

export function prepareStandaloneV02Document(relativePath, raw, options = {}) {
  if (documentKindForPath(relativePath) !== "concept") return String(raw);
  const actor = String(options.actor ?? options.generated?.by ?? "");
  if (!actor) throw new OnyxCoreError("actor_required", "An explicit OKF actor is required for v0.2 authoring.", { path: relativePath });
  if (!isActor(actor)) {
    throw new OnyxCoreError(
      "actor_invalid",
      `Actor ${JSON.stringify(actor)} is not valid. Use human:<name>, process:<name>, or <tool>/<version>.`,
      { path: relativePath, actor },
    );
  }
  if (options.actor && options.generated?.by && options.actor !== options.generated.by) {
    throw new OnyxCoreError("actor_mismatch", "actor and generated.by must identify the same writer.", { path: relativePath });
  }
  const now = options.now ?? new Date().toISOString();
  if (!isIsoDateTime(now)) throw new OnyxCoreError("metadata_invalid", "generated.at must be an ISO 8601 datetime.", { path: relativePath });
  const changes = {
    ...(options.resource !== undefined ? { resource: options.resource } : {}),
    ...(options.tags !== undefined ? { tags: options.tags } : {}),
    generated: { by: actor, at: now },
    ...(options.verified !== undefined ? { verified: validateVerifiedForWrite(options.verified, relativePath) } : {}),
    ...(options.sources !== undefined ? { sources: validateSourcesForWrite(options.sources, relativePath) } : {}),
    ...(options.usageWindow !== undefined || options.usage_window !== undefined
      ? { usage_window: validateUsageWindowForWrite(options.usageWindow ?? options.usage_window, relativePath) }
      : {}),
    ...(options.status !== undefined ? { status: validateStatusForWrite(options.status, relativePath) } : {}),
    ...(options.staleAfter !== undefined || options.stale_after !== undefined
      ? { stale_after: validateDateForWrite(options.staleAfter ?? options.stale_after, "stale_after", relativePath) }
      : {}),
  };
  return patchStandaloneFrontmatterFields(relativePath, String(raw), changes, options.unsetFields ?? []);
}

function validateUnsetFields(relativePath, options, incomingFrontmatter) {
  if (options.unsetFields === undefined) return [];
  if (!Array.isArray(options.unsetFields)) {
    throw new OnyxCoreError("metadata_invalid", "unsetFields must be a list of managed frontmatter field names.", { path: relativePath });
  }
  const unsetFields = [];
  for (const value of options.unsetFields) {
    if (typeof value !== "string" || !MANAGED_FRONTMATTER_FIELD_SET.has(value)) {
      throw new OnyxCoreError(
        "metadata_invalid",
        `Cannot clear ${JSON.stringify(value)}. Clearable fields are: ${MANAGED_FRONTMATTER_FIELDS.join(", ")}.`,
        { path: relativePath, field: value },
      );
    }
    if (unsetFields.includes(value)) {
      throw new OnyxCoreError("metadata_invalid", `Cannot clear ${value} more than once.`, { path: relativePath, field: value });
    }
    unsetFields.push(value);
  }
  const suppliedFields = new Set();
  if (incomingFrontmatter) {
    for (const field of MANAGED_FRONTMATTER_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(incomingFrontmatter, field)) suppliedFields.add(field);
    }
  }
  const optionFields = [
    ["resource", options.resource],
    ["tags", options.tags],
    ["verified", options.verified],
    ["sources", options.sources],
    ["usage_window", options.usageWindow !== undefined ? options.usageWindow : options.usage_window],
    ["status", options.status],
    ["stale_after", options.staleAfter !== undefined ? options.staleAfter : options.stale_after],
  ];
  for (const [field, value] of optionFields) {
    if (value !== undefined) suppliedFields.add(field);
  }
  const overlaps = unsetFields.filter((field) => suppliedFields.has(field)).sort();
  if (overlaps.length) {
    throw new OnyxCoreError(
      "metadata_invalid",
      `Cannot both supply and clear managed frontmatter field${overlaps.length === 1 ? "" : "s"}: ${overlaps.join(", ")}.`,
      { path: relativePath, fields: overlaps },
    );
  }
  return unsetFields.sort();
}

function preserveManagedFrontmatter(relativePath, currentRaw, incomingRaw, incomingFrontmatter) {
  let currentFrontmatter;
  try {
    currentFrontmatter = parseDocument(relativePath, currentRaw).frontmatter;
  } catch (error) {
    if (error instanceof OnyxCoreError && error.code === "parse") return incomingRaw;
    throw error;
  }
  const preserved = {};
  for (const field of MANAGED_FRONTMATTER_FIELDS) {
    if (
      Object.prototype.hasOwnProperty.call(currentFrontmatter, field)
      && !Object.prototype.hasOwnProperty.call(incomingFrontmatter, field)
    ) {
      preserved[field] = currentFrontmatter[field];
    }
  }
  return Object.keys(preserved).length
    ? patchStandaloneFrontmatterFields(relativePath, incomingRaw, preserved)
    : incomingRaw;
}

export function replaceStandaloneDocumentBody(currentRaw, nextBody) {
  const boundary = standaloneFrontmatterBoundary(String(currentRaw));
  const body = String(nextBody).endsWith("\n") ? String(nextBody) : `${String(nextBody)}\n`;
  if (!boundary) return body;
  return `${String(currentRaw).slice(0, boundary.bodyStart)}${body}`;
}

export function patchStandaloneFrontmatterFields(relativePath, raw, changes, deletions = []) {
  const boundary = standaloneFrontmatterBoundary(raw);
  if (!boundary) throw new OnyxCoreError("parse", "Concept documents require YAML frontmatter.", { path: relativePath });
  let original;
  try {
    original = YAML.parse(boundary.source) ?? {};
  } catch (error) {
    throw new OnyxCoreError("parse", `Invalid YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`, { path: relativePath });
  }
  if (!isPlainMapping(original)) throw new OnyxCoreError("parse", "Frontmatter must be a YAML mapping.", { path: relativePath });
  const next = { ...original, ...changes };
  for (const key of deletions) delete next[key];
  const patched = patchStandaloneYamlSource(boundary.source, original, next, boundary.eol);
  return `${raw.slice(0, boundary.contentStart)}${patched}${raw.slice(boundary.closingIndex)}`;
}

function standaloneFrontmatterBoundary(raw) {
  const opening = raw.match(/^---(\r?\n)/);
  if (!opening) return undefined;
  const contentStart = opening[0].length;
  const delimiter = /^(---)[ \t]*(?:\r?\n|$)/gm;
  delimiter.lastIndex = contentStart;
  const closing = delimiter.exec(raw);
  if (!closing) throw new OnyxCoreError("parse", "Unterminated YAML frontmatter block.");
  let bodyStart = closing.index + closing[0].length;
  if (raw.slice(bodyStart).startsWith("\r\n")) bodyStart += 2;
  else if (raw[bodyStart] === "\n") bodyStart += 1;
  return {
    contentStart,
    closingIndex: closing.index,
    bodyStart,
    source: raw.slice(contentStart, closing.index).replace(/\r?\n$/, ""),
    eol: opening[1],
  };
}

function patchStandaloneYamlSource(source, original, next, eol) {
  const changed = new Set([...Object.keys(original), ...Object.keys(next)].filter((key) => JSON.stringify(original[key]) !== JSON.stringify(next[key])));
  const matches = [...source.matchAll(/^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]|$)/gm)];
  let output = "";
  let cursor = 0;
  const emitted = new Set();
  matches.forEach((match, index) => {
    const start = match.index ?? 0;
    const end = matches[index + 1]?.index ?? source.length;
    const key = match[1];
    output += source.slice(cursor, start);
    if (!changed.has(key)) output += source.slice(start, end);
    else if (Object.prototype.hasOwnProperty.call(next, key)) {
      const trailing = source.slice(start, end).match(/(?:\r?\n)+$/)?.[0] ?? (end < source.length ? eol : "");
      output += `${YAML.stringify({ [key]: next[key] }, { lineWidth: 0 }).trimEnd().replace(/\n/g, eol)}${trailing}`;
      emitted.add(key);
    }
    cursor = end;
  });
  output += source.slice(cursor);
  for (const key of changed) {
    if (emitted.has(key) || !Object.prototype.hasOwnProperty.call(next, key)) continue;
    if (output && !output.endsWith("\n") && !output.endsWith("\r\n")) output += eol;
    output += YAML.stringify({ [key]: next[key] }, { lineWidth: 0 }).trimEnd().replace(/\n/g, eol);
  }
  return output.replace(/(?:\r?\n)+$/, "") + eol;
}

function validateVerifiedForWrite(value, relativePath) {
  const entries = normalizeVerified(value);
  const rawEntries = Array.isArray(value) ? value : [value];
  if (!rawEntries.length || entries.length !== rawEntries.length || entries.some((entry) => !isActor(entry.by) || !entry.at || !isIsoDateTime(entry.at))) {
    throw new OnyxCoreError("metadata_invalid", "verified must contain actor and ISO datetime events.", { path: relativePath });
  }
  return entries;
}

function validateSourcesForWrite(value, relativePath) {
  if (!Array.isArray(value) || value.some((source) => !isPlainMapping(source) || !stringValue(source.resource))) {
    throw new OnyxCoreError("metadata_invalid", "sources must be a list whose entries require resource.", { path: relativePath });
  }
  return value;
}

function validateUsageWindowForWrite(value, relativePath) {
  if (!isPlainMapping(value) || !isIsoDate(value.from) || !isIsoDate(value.to)) {
    throw new OnyxCoreError("metadata_invalid", "usage_window requires YYYY-MM-DD from and to values.", { path: relativePath });
  }
  return value;
}

function validateStatusForWrite(value, relativePath) {
  if (!["draft", "stable", "deprecated"].includes(value)) throw new OnyxCoreError("metadata_invalid", "status must be draft, stable, or deprecated.", { path: relativePath });
  return value;
}

function validateDateForWrite(value, label, relativePath) {
  if (!isIsoDate(value)) throw new OnyxCoreError("metadata_invalid", `${label} must use YYYY-MM-DD.`, { path: relativePath });
  return value;
}

async function bundleDeclaredVersion(rootPath) {
  const rootIndex = await fs.readFile(path.join(rootPath, "index.md"), "utf8").catch(() => undefined);
  return declaredOkfVersion(rootIndex);
}

function firstHeading(markdown) {
  return markdown.split("\n").find((line) => /^# [^#]/.test(line))?.replace(/^# /, "").trim();
}

function parseDocument(relativePath, raw) {
  const normalized = raw.replace(/\r\n/g, "\n");
  const kind = documentKindForPath(relativePath);
  if (!normalized.startsWith("---\n")) {
    return { path: relativePath, kind, hasFrontmatter: false, frontmatter: {}, body: normalized };
  }
  const closeIndex = normalized.indexOf("\n---", 4);
  if (closeIndex === -1) throw new OnyxCoreError("parse", "Unterminated YAML frontmatter block.", { path: relativePath });
  const frontmatterText = normalized.slice(4, closeIndex);
  let frontmatter;
  try {
    frontmatter = YAML.parse(frontmatterText) ?? {};
  } catch (error) {
    throw new OnyxCoreError("parse", `Invalid YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`, { path: relativePath });
  }
  if (typeof frontmatter !== "object" || frontmatter === null || Array.isArray(frontmatter)) {
    throw new OnyxCoreError("parse", "Frontmatter must be a YAML mapping.", { path: relativePath });
  }
  let body = normalized.slice(closeIndex + "\n---".length);
  if (body.startsWith("\n")) body = body.slice(1);
  return { path: relativePath, kind, hasFrontmatter: true, frontmatter, body };
}

function documentKindForPath(relativePath) {
  const name = relativePath.split("/").pop() ?? "";
  if (name === "index.md") return "index";
  if (name === "log.md") return "log";
  return "concept";
}

export function validateOkfText(relativePath, raw, knownPaths = new Set()) {
  try {
    const document = parseDocument(relativePath, raw);
    const errors = [];
    const warnings = [];
    const notices = [];
    const name = relativePath.split("/").pop() ?? relativePath;
    if (document.kind === "concept") {
      if (!document.hasFrontmatter) errors.push(diagnostic("error", "frontmatter.missing", "Concept documents require YAML frontmatter.", relativePath));
      if (!stringValue(document.frontmatter.type)) errors.push(diagnostic("error", "frontmatter.type.required", "Concept frontmatter must include a non-empty type field.", relativePath));
      for (const key of ["title", "description", "resource"]) {
        if (!stringValue(document.frontmatter[key])) warnings.push(diagnostic("warning", `frontmatter.${key}.recommended`, `${key} is recommended for authoring quality.`, relativePath));
      }
      if (document.frontmatter.tags === undefined) {
        warnings.push(diagnostic("warning", "frontmatter.tags.recommended", "tags is recommended for authoring quality.", relativePath));
      } else if (!Array.isArray(document.frontmatter.tags) || document.frontmatter.tags.some((tag) => !stringValue(tag))) {
        warnings.push(diagnostic("warning", "frontmatter.tags.shape", "tags should be a YAML list of short strings.", relativePath));
      }
      validateV02Families(document, errors, warnings, knownPaths);
    }
    if (document.kind === "index") {
      const isRootIndex = relativePath === "index.md";
      if (document.hasFrontmatter && !isRootIndex) errors.push(diagnostic("error", "index.frontmatter", "Only the bundle-root index.md may declare frontmatter.", relativePath));
      if (isRootIndex && document.hasFrontmatter && document.frontmatter.okf_version && !OKF_READ_VERSIONS.includes(String(document.frontmatter.okf_version))) {
        warnings.push(diagnostic("warning", "index.okf_version.unknown", "Unknown OKF version; attempting best-effort consumption.", relativePath));
      }
      if (isRootIndex) {
        const metadata = document.hasFrontmatter ? document.frontmatter : {};
        if (!metadata.okf_version) warnings.push(diagnostic("warning", "index.okf_version.recommended", "The bundle-root index.md should declare okf_version (OKF v0.3 §8.1).", relativePath));
        if (!stringValue(metadata.title) || !stringValue(metadata.description)) {
          warnings.push(diagnostic("warning", "index.metadata.recommended", "The bundle-root index.md should declare title and description (OKF v0.3 §8.1).", relativePath));
        }
      }
    }
    if (document.kind === "log" && document.hasFrontmatter) errors.push(diagnostic("error", "log.frontmatter", "log.md files do not support frontmatter.", relativePath));
    if (name === "log.md") {
      for (const line of document.body.split("\n")) {
        if (/^## /.test(line) && !/^## \d{4}-\d{2}-\d{2}$/.test(line.trim())) {
          errors.push(diagnostic("error", "log.date", "log.md date headings must use YYYY-MM-DD.", relativePath));
        }
      }
    }
    for (const link of indexDocumentLinks(relativePath, document.body, knownPaths)) {
      if (link.broken) warnings.push(diagnostic("warning", "link.broken", `Internal link target is not present: ${link.href}`, relativePath));
    }
    for (const wikilink of scanMarkdownLinks(document.body).wikilinks) {
      warnings.push(diagnostic("warning", "link.wikilink", `[[${wikilink.text}]] is not a link in OKF; write [text](target).`, relativePath));
    }
    return { errors, warnings, notices };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { errors: [diagnostic("error", "parse", message, relativePath)], warnings: [], notices: [] };
  }
}

export function declaredOkfVersion(rawRootIndex) {
  if (!rawRootIndex) return "undeclared";
  const match = String(rawRootIndex).match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return "undeclared";
  const version = match[1].match(/^okf_version:\s*["']?([^\s"']+)["']?\s*$/m)?.[1];
  if (!version) return "undeclared";
  return OKF_READ_VERSIONS.includes(version) ? version : "unknown";
}

export function normalizeVerified(value) {
  if (value === undefined || value === null) return [];
  const entries = Array.isArray(value) ? value : [value];
  return entries.filter(isPlainMapping).map((entry) => ({
    by: typeof entry.by === "string" ? entry.by : "",
    ...(typeof entry.at === "string" ? { at: entry.at } : {}),
  }));
}

function validateV02Families(document, errors, warnings, knownPaths = new Set()) {
  const value = document.frontmatter;
  if (value.generated === undefined) {
    warnings.push(diagnostic("warning", "frontmatter.generated.recommended", "generated is recommended for v0.2 authoring quality.", document.path));
  } else if (!isPlainMapping(value.generated)) {
    errors.push(diagnostic("error", "frontmatter.generated.shape", "generated must be a mapping with by and optional at.", document.path));
  } else {
    if (!isActor(value.generated.by)) errors.push(diagnostic("error", "frontmatter.generated.by.required", "generated.by must identify an explicit OKF actor.", document.path));
    if (value.generated.at === undefined) warnings.push(diagnostic("warning", "frontmatter.generated.at.recommended", "generated.at is recommended for freshness decisions.", document.path));
    else if (!isIsoDateTime(value.generated.at)) errors.push(diagnostic("error", "frontmatter.generated.at.shape", "generated.at must be an ISO 8601 datetime.", document.path));
  }
  if (value.verified !== undefined) {
    const rawEntries = Array.isArray(value.verified) ? value.verified : [value.verified];
    const entries = normalizeVerified(value.verified);
    if (!rawEntries.length || entries.length !== rawEntries.length) {
      errors.push(diagnostic("error", "frontmatter.verified.shape", "verified must be a mapping or list of mappings.", document.path));
    } else {
      entries.forEach((entry, index) => {
        if (!isActor(entry.by)) errors.push(diagnostic("error", "frontmatter.verified.by.required", `verified[${index}].by must identify an OKF actor.`, document.path));
        if (!entry.at || !isIsoDateTime(entry.at)) errors.push(diagnostic("error", "frontmatter.verified.at.required", `verified[${index}].at must be an ISO 8601 datetime.`, document.path));
      });
    }
  }
  if (value.sources !== undefined) {
    if (!Array.isArray(value.sources)) errors.push(diagnostic("error", "frontmatter.sources.shape", "sources must be a list.", document.path));
    else value.sources.forEach((source, index) => {
      if (!isPlainMapping(source) || !stringValue(source.resource)) {
        errors.push(diagnostic("error", "frontmatter.sources.resource.required", `sources[${index}].resource is required.`, document.path));
        return;
      }
      if (source.usage_count !== undefined && (typeof source.usage_count !== "number" || source.usage_count < 0)) errors.push(diagnostic("error", "frontmatter.sources.usage_count.shape", `sources[${index}].usage_count must be a non-negative number.`, document.path));
      if (source.last_modified !== undefined && !isIsoDate(source.last_modified)) errors.push(diagnostic("error", "frontmatter.sources.last_modified.shape", `sources[${index}].last_modified must use YYYY-MM-DD.`, document.path));
      validateUsageWindow(source.usage_window, `sources[${index}].usage_window`, document.path, errors);
    });
  }
  validateUsageWindow(value.usage_window, "usage_window", document.path, errors);
  if (value.status !== undefined && !["draft", "stable", "deprecated"].includes(value.status)) errors.push(diagnostic("error", "frontmatter.status.shape", "status must be draft, stable, or deprecated.", document.path));
  if (value.stale_after !== undefined && !isIsoDate(value.stale_after)) errors.push(diagnostic("error", "frontmatter.stale_after.shape", "stale_after must use YYYY-MM-DD.", document.path));
  validateSupersededBy(document, errors, warnings, knownPaths);
}

// OKF v0.3 §5.4: superseded_by is one path, meaningful only with status: deprecated. Mirrors src/lib/okf/validator.ts.
function validateSupersededBy(document, errors, warnings, knownPaths) {
  const value = document.frontmatter;
  if (!("superseded_by" in value)) return;
  const supersededBy = value.superseded_by;
  if (typeof supersededBy !== "string" || !supersededBy.trim()) {
    errors.push(diagnostic("error", "frontmatter.superseded_by.shape", "superseded_by must be one path to the replacing concept.", document.path));
    return;
  }
  if (value.status !== "deprecated") errors.push(diagnostic("error", "frontmatter.superseded_by.status", "superseded_by is meaningful only with status: deprecated.", document.path));
  const target = resolvePathField(supersededBy, document.path);
  if (knownPaths.size > 0 && (!target || !knownPaths.has(target))) {
    warnings.push(diagnostic("warning", "frontmatter.superseded_by.unresolved", `superseded_by does not resolve to a concept in the bundle: ${supersededBy}`, document.path));
  }
}

/** Every path-field value in a concept's frontmatter (OKF v0.3 §6.2). Mirrors pathFieldValues in src/lib/okf/v02.ts. */
export function pathFieldValues(frontmatter) {
  const values = [];
  const add = (field, value) => {
    if (typeof value === "string" && value.trim()) values.push({ field, value: value.trim() });
  };
  add("resource", frontmatter.resource);
  if (Array.isArray(frontmatter.sources)) {
    for (const source of frontmatter.sources) if (isPlainMapping(source)) add("sources[].resource", source.resource);
  }
  add("superseded_by", frontmatter.superseded_by);
  add("computation", frontmatter.computation);
  if (isPlainMapping(frontmatter.executor)) add("executor.resource", frontmatter.executor.resource);
  if (isPlainMapping(frontmatter.attester)) add("attester.resource", frontmatter.attester.resource);
  return values;
}

/** Resolve a path-field value with the link rules (§6); URIs, prose scope descriptors, and out-of-root targets return undefined. */
export function resolvePathField(value, fromPath) {
  if (classifyDestination(value) === "external") return undefined;
  return resolveInternalLink(value, fromPath)?.split("#")[0];
}

function validateUsageWindow(value, label, diagnosticPath, errors) {
  if (value === undefined) return;
  if (!isPlainMapping(value) || !isIsoDate(value.from) || !isIsoDate(value.to)) errors.push(diagnostic("error", "frontmatter.usage_window.shape", `${label} must contain absolute from and to dates.`, diagnosticPath));
}

function isPlainMapping(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isActor(value) {
  return typeof value === "string" && value.trim() === value && /^(?:human:[^\s:]+|process:[^\s:]+|[^\s/:]+\/[^\s/]+)$/.test(value);
}

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function isIsoDateTime(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value));
}

function diagnostic(severity, code, message, diagnosticPath) {
  return { severity, code, message, path: diagnosticPath };
}

function stringValue(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// ── shared link scanner ─────────────────────────────────────────────────────────────────────────────
// OKF v0.3 §6 link extraction and resolution over the CommonMark body dialect (§4.2).
// ⚠️ Line-for-line JavaScript mirror of src/lib/okf/links.ts (desktop). Change both together;
// tests/okf-v03-links.test.ts asserts the two runtimes produce identical link sets.
const FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const LIST_MARKER_RE = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
const HEADING_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const DEFINITION_RE = /^ {0,3}\[((?:[^\]\\]|\\.)+)\]:[ \t]*(<[^<>\n]*>|\S+)(?:[ \t]+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*$/;
const ESCAPABLE_RE = /\\([!-/:-@[-`{-~])/g;
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export function scanMarkdownLinks(markdown) {
  const lines = [];
  let position = 0;
  for (;;) {
    const newline = markdown.indexOf("\n", position);
    const end = newline === -1 ? markdown.length : newline;
    let text = markdown.slice(position, end);
    if (text.endsWith("\r")) text = text.slice(0, -1);
    lines.push({ start: position, end: position + text.length, text });
    if (newline === -1) break;
    position = newline + 1;
  }

  const definitions = new Map();
  const destinations = [];
  const blocks = [];
  let block = null;
  let fence = null;
  let previousBlank = true;
  let previousCode = false;
  let inList = false;
  const flush = () => {
    if (block) blocks.push(block);
    block = null;
  };

  for (const line of lines) {
    const text = line.text;
    if (fence) {
      if (closesFence(text, fence)) fence = null;
      continue;
    }
    if (/^\s*$/.test(text)) {
      flush();
      previousBlank = true;
      continue;
    }
    const indent = leadingIndent(text);
    const open = FENCE_OPEN_RE.exec(text);
    if (open && (indent <= 3 || inList) && !(open[2][0] === "`" && open[3].includes("`"))) {
      flush();
      fence = { char: open[2][0], length: open[2].length };
      previousBlank = false;
      previousCode = false;
      continue;
    }
    if (indent >= 4 && !inList && !block && (previousBlank || previousCode)) {
      previousCode = true;
      previousBlank = false;
      continue;
    }
    previousCode = false;
    if (LIST_MARKER_RE.test(text)) inList = true;
    else if (indent === 0 && previousBlank) inList = false;
    if (!block) {
      const definition = DEFINITION_RE.exec(text);
      if (definition && !definition[1].startsWith("^")) {
        const rawDestination = definition[2];
        const angle = rawDestination.startsWith("<");
        const destinationIndex = text.indexOf(rawDestination, text.indexOf("]:") + 2);
        const start = line.start + destinationIndex + (angle ? 1 : 0);
        const href = angle ? rawDestination.slice(1, -1) : rawDestination;
        const key = normalizeLabel(definition[1]);
        if (key && !definitions.has(key)) definitions.set(key, { href, start, end: start + href.length, angle });
        destinations.push({ href, start, end: start + href.length, angle, form: "definition" });
        previousBlank = false;
        continue;
      }
    }
    if (!block) block = { start: line.start, end: line.end };
    else block.end = line.end;
    if (HEADING_RE.test(text)) flush();
    previousBlank = false;
  }
  flush();

  const links = [];
  const wikilinks = [];
  for (const { start, end } of blocks) scanInline(markdown.slice(start, end), start, definitions, links, destinations, wikilinks);
  destinations.sort((left, right) => left.start - right.start);
  return { links, destinations, wikilinks };
}

function scanInline(source, base, definitions, links, destinations, wikilinks) {
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`") {
      index = skipCodeSpan(source, index);
      continue;
    }
    if (char === "<") {
      const autolink = /^<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>/.exec(source.slice(index));
      if (autolink) {
        index += autolink[0].length;
        continue;
      }
    }
    if (char === "[" && source[index + 1] === "[") {
      const close = source.indexOf("]]", index + 2);
      const inner = close === -1 ? "" : source.slice(index + 2, close);
      if (close !== -1 && inner.trim() && !inner.includes("[") && !inner.includes("\n")) {
        wikilinks.push({ text: inner, offset: base + index });
        index = close + 2;
        continue;
      }
    }
    const image = char === "!" && source[index + 1] === "[";
    if (char === "[" || image) {
      const labelStart = image ? index + 1 : index;
      const parsed = parseLinkAt(source, labelStart, definitions);
      if (parsed) {
        if (!image) {
          links.push({ label: parsed.label, href: parsed.href, form: parsed.form, offset: base + index });
          if (parsed.form === "inline") {
            destinations.push({ href: parsed.href, start: base + parsed.destinationStart, end: base + parsed.destinationEnd, angle: parsed.angle, form: "inline" });
          }
        }
        index = parsed.end;
        continue;
      }
      index = labelStart + 1;
      continue;
    }
    index += 1;
  }
}

function parseLinkAt(source, labelStart, definitions) {
  const labelEnd = findLabelEnd(source, labelStart);
  if (labelEnd === -1) return null;
  const label = source.slice(labelStart + 1, labelEnd);
  const after = labelEnd + 1;
  if (source[after] === "(") {
    const destination = parseInlineDestination(source, after + 1);
    if (destination) {
      const href = source.slice(destination.start, destination.end);
      return { label, href, form: "inline", end: destination.close, destinationStart: destination.start, destinationEnd: destination.end, angle: destination.angle };
    }
  }
  if (label.startsWith("^")) return null;
  if (source[after] === "[") {
    const referenceEnd = findLabelEnd(source, after);
    if (referenceEnd !== -1) {
      const reference = source.slice(after + 1, referenceEnd);
      const definition = definitions.get(normalizeLabel(reference || label));
      if (definition) return { label, href: definition.href, form: "reference", end: referenceEnd + 1, destinationStart: -1, destinationEnd: -1, angle: definition.angle };
      return null;
    }
  }
  const definition = definitions.get(normalizeLabel(label));
  if (definition) return { label, href: definition.href, form: "reference", end: labelEnd + 1, destinationStart: -1, destinationEnd: -1, angle: definition.angle };
  return null;
}

function findLabelEnd(source, open) {
  let depth = 0;
  let index = open;
  while (index < source.length && index - open < 1000) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`") {
      index = skipCodeSpan(source, index);
      continue;
    }
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function parseInlineDestination(source, open) {
  let index = skipInlineSpace(source, open);
  let start;
  let end;
  let angle = false;
  if (source[index] === "<") {
    angle = true;
    let cursor = index + 1;
    while (cursor < source.length && source[cursor] !== ">" && source[cursor] !== "\n" && source[cursor] !== "<") {
      cursor += source[cursor] === "\\" ? 2 : 1;
    }
    if (source[cursor] !== ">") return null;
    start = index + 1;
    end = cursor;
    index = cursor + 1;
  } else {
    start = index;
    let depth = 0;
    while (index < source.length) {
      const char = source[index];
      if (char === "\\" && index + 1 < source.length) {
        index += 2;
        continue;
      }
      if (char <= " ") break;
      if (char === "(") depth += 1;
      else if (char === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
      index += 1;
    }
    end = index;
    if (depth !== 0) return null;
  }
  const beforeTitle = index;
  index = skipInlineSpace(source, index);
  const opener = source[index];
  if ((opener === '"' || opener === "'" || opener === "(") && (index > beforeTitle || start === end)) {
    const closer = opener === "(" ? ")" : opener;
    let cursor = index + 1;
    while (cursor < source.length && source[cursor] !== closer) cursor += source[cursor] === "\\" ? 2 : 1;
    if (source[cursor] !== closer) return null;
    index = skipInlineSpace(source, cursor + 1);
  }
  if (source[index] !== ")") return null;
  return { start, end, close: index + 1, angle };
}

function skipInlineSpace(source, index) {
  let cursor = index;
  let newlines = 0;
  while (cursor < source.length && (source[cursor] === " " || source[cursor] === "\t" || source[cursor] === "\n" || source[cursor] === "\r")) {
    if (source[cursor] === "\n") {
      newlines += 1;
      if (newlines > 1) break;
    }
    cursor += 1;
  }
  return cursor;
}

function skipCodeSpan(source, open) {
  let length = 0;
  while (source[open + length] === "`") length += 1;
  let cursor = open + length;
  while (cursor < source.length) {
    if (source[cursor] === "`") {
      let run = 0;
      while (source[cursor + run] === "`") run += 1;
      if (run === length) return cursor + run;
      cursor += run;
    } else cursor += 1;
  }
  return open + length;
}

function closesFence(text, fence) {
  const match = /^\s*(`{3,}|~{3,})[ \t]*$/.exec(text);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
}

function leadingIndent(text) {
  let width = 0;
  for (const char of text) {
    if (char === " ") width += 1;
    else if (char === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

function normalizeLabel(label) {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Desktop-compatible destination kind: bundle-absolute | relative | external | anchor | other. */
function classifyDestination(href) {
  if (href.startsWith("//") || URI_SCHEME_RE.test(href)) return "external";
  if (href.startsWith("#")) return "anchor";
  if (href.startsWith("/")) return "bundle-absolute";
  const pathPart = decodeDestinationPath(href);
  if (href.startsWith("./") || href.startsWith("../") || pathPart.endsWith(".md")) return "relative";
  return "other";
}

/** Core link kind: internal | external | anchor | other. A target escaping the bundle root is external (§6). */
function classifyLink(href, fromPath = "") {
  const kind = classifyDestination(href);
  if (kind === "bundle-absolute") return "internal";
  if (kind === "relative") return resolveInternalLink(href, fromPath) === undefined ? "external" : "internal";
  return kind;
}

/**
 * Resolve an in-bundle link to a bundle-relative path (with any #fragment kept). Both in-bundle forms resolve;
 * percent-encoding and backslash escapes are decoded; a target that escapes the root is external (undefined).
 * Never throws: one link must not abort a whole-bundle check (v0.3 §6, §11.2).
 */
function resolveInternalLink(href, fromPath) {
  const kind = classifyDestination(href);
  if (kind !== "bundle-absolute" && kind !== "relative") return undefined;
  const hashIndex = href.indexOf("#");
  const hash = hashIndex === -1 ? "" : href.slice(hashIndex);
  const pathPart = decodeDestinationPath(href);
  const stack = kind === "bundle-absolute" ? [] : stripHash(fromPath).split("/").slice(0, -1);
  for (const part of pathPart.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!stack.length) return undefined;
      stack.pop();
    } else stack.push(part);
  }
  return `${stack.join("/")}${hash}`;
}

function encodeLinkPath(value) {
  return value.replace(/[%\s()<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

function decodeDestinationPath(href) {
  const withoutFragment = href.split("#")[0]?.split("?")[0] ?? "";
  return withoutFragment
    .replace(ESCAPABLE_RE, "$1")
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
// ── end shared link scanner ─────────────────────────────────────────────────────────────────────────

export function indexDocumentLinks(fromPath, markdown, knownPaths) {
  return scanMarkdownLinks(markdown).links.map(({ label, href }) => {
    const targetPath = resolveInternalLink(href, fromPath);
    const strippedTarget = targetPath ? stripHash(targetPath) : undefined;
    const classified = classifyLink(href, fromPath);
    const kind = targetPath ? "internal" : classified === "internal" ? "other" : classified;
    return {
      fromPath,
      href,
      label,
      targetPath: targetPath ? strippedTarget : undefined,
      kind,
      broken: Boolean(strippedTarget && !knownPaths.has(strippedTarget)),
    };
  });
}

function stripHash(value) {
  return String(value).split("#")[0] ?? String(value);
}

async function movedMarkdownPaths(rootPath, cleanFrom, cleanTo) {
  const sourceAbsolute = await resolveExistingPath(rootPath, cleanFrom);
  const stat = await fs.stat(sourceAbsolute);
  if (stat.isFile()) return cleanFrom.endsWith(".md") && !isReservedMarkdown(cleanFrom) ? [{ from: cleanFrom, to: cleanTo }] : [];
  const paths = [];
  const walk = async (absoluteDirectory, relativeDirectory) => {
    for (const entry of await fs.readdir(absoluteDirectory, { withFileTypes: true })) {
      if (IGNORED_NAMES.has(entry.name)) continue;
      const relative = normalizeWorkspacePath([relativeDirectory, entry.name].filter(Boolean).join("/"));
      const absolute = path.join(absoluteDirectory, entry.name);
      if (entry.isDirectory()) await walk(absolute, relative);
      if (entry.isFile() && relative.endsWith(".md") && !isReservedMarkdown(relative)) {
        paths.push({ from: relative, to: relative.replace(cleanFrom, cleanTo) });
      }
    }
  };
  await walk(sourceAbsolute, cleanFrom);
  return paths;
}

async function repairLinksForMoves(rootPath, movedPaths) {
  if (!movedPaths.length) return;
  const tree = await listBundleTree(rootPath, { includeOtherFiles: false });
  const markdownPaths = collectMarkdownPaths(tree, { includeSystemFiles: true });
  for (const relativePath of markdownPaths) {
    const absolutePath = await resolveExistingPath(rootPath, relativePath);
    const markdown = await fs.readFile(absolutePath, "utf8");
    const repaired = repairMovedLinks(markdown, relativePath, movedPaths);
    if (repaired !== markdown) await atomicWriteText(absolutePath, repaired);
  }
}

// Mirrors repairMovedLinksFrom in src/lib/workspace/linkRepair.ts: rewrites only scanner-found destinations
// (inline targets and reference definitions, never code) and preserves each link's form.
function repairMovedLinks(markdown, fromPath, movedPaths) {
  const edits = [];
  for (const destination of scanMarkdownLinks(markdown).destinations) {
    const { href } = destination;
    const kind = classifyDestination(href);
    if (kind !== "relative" && kind !== "bundle-absolute") continue;
    const resolved = resolveInternalLink(href, fromPath)?.split("#")[0];
    const move = movedPaths.find((candidate) => resolved === candidate.from);
    if (!move) continue;
    const hashIndex = href.indexOf("#");
    const hash = hashIndex === -1 ? "" : href.slice(hashIndex);
    const nextPath = kind === "bundle-absolute" ? `/${move.to}` : relativePathBetween(fromPath, move.to);
    const nextHref = `${destination.angle ? nextPath : encodeLinkPath(nextPath)}${hash}`;
    if (nextHref !== href) edits.push({ start: destination.start, end: destination.end, text: nextHref });
  }
  let repaired = markdown;
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    repaired = `${repaired.slice(0, edit.start)}${edit.text}${repaired.slice(edit.end)}`;
  }
  return repaired;
}

function relativePathBetween(fromFile, toFile) {
  const fromDir = fromFile.split("/").slice(0, -1);
  const toParts = toFile.split("/");
  while (fromDir.length && toParts.length && fromDir[0] === toParts[0]) {
    fromDir.shift();
    toParts.shift();
  }
  const prefix = fromDir.map(() => "..");
  return [...prefix, ...toParts].join("/") || toFile.split("/").pop() || toFile;
}

function generateDirectoryIndexBlock(tree, directoryPath = "", heading = "Documents", metadata = new Map()) {
  const directory = findDirectory(tree, directoryPath);
  const children = (directory?.children ?? []).filter((child) => !shouldIgnore(child.path) && !isDotPath(child.path));
  const folders = children
    .filter((child) => child.kind === "folder")
    .sort(sortEntries)
    .map((folder) => indexEntryLine(folder.name, encodeLinkPath(relativeIndexHref(directoryPath, `${folder.path}/index.md`))));
  const files = children
    .filter((child) => child.kind === "file" && isEditableMarkdown(child.path))
    .sort(sortEntries)
    .map((file) => {
      const entry = metadata.get(file.path) ?? {};
      const title = typeof entry.title === "string" && entry.title.trim() ? entry.title : markdownTitleFallback(file.path);
      return indexEntryLine(title, encodeLinkPath(relativeIndexHref(directoryPath, file.path)), entry.description);
    });
  const lines = [...folders, ...files];
  return [INDEX_MANAGED_START, `## ${heading}`, "", ...(lines.length ? lines : ["- No concept documents yet."]), INDEX_MANAGED_END].join("\n");
}

function updateManagedIndexContent(existing, managedBlock) {
  const normalized = existing.replace(/\r\n/g, "\n").trimEnd();
  const start = normalized.indexOf(INDEX_MANAGED_START);
  const end = normalized.indexOf(INDEX_MANAGED_END);
  if (start !== -1 && end !== -1 && end > start) {
    const before = normalized.slice(0, start).trimEnd();
    const after = normalized.slice(end + INDEX_MANAGED_END.length).trimStart();
    return [before, managedBlock, after].filter(Boolean).join("\n\n") + "\n";
  }
  return [normalized || "# Index", managedBlock].filter(Boolean).join("\n\n") + "\n";
}

function defaultIndexContent(tree, directoryPath = "", metadata = new Map()) {
  const normalized = directoryPath ? normalizeWorkspacePath(directoryPath) : "";
  const title = normalized ? markdownTitleFallback(normalized) : "Index";
  const frontmatter = normalized ? "" : `---\nokf_version: "${OKF_AUTHOR_VERSION}"\n---\n\n`;
  return `${frontmatter}# ${title}\n\n${generateDirectoryIndexBlock(tree, normalized, "Documents", metadata)}\n`;
}

function indexPathForDirectory(directoryPath = "") {
  const normalized = directoryPath ? normalizeWorkspacePath(directoryPath) : "";
  return normalized ? `${normalized}/index.md` : "index.md";
}

function findDirectory(tree, directoryPath) {
  const normalized = directoryPath ? normalizeWorkspacePath(directoryPath) : "";
  const visit = (entry) => {
    if (!entry) return null;
    if (entry.kind === "folder" && entry.path === normalized) return entry;
    for (const child of entry.children ?? []) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return visit(tree);
}

function relativeIndexHref(fromDirectoryPath, targetPath) {
  const normalizedFrom = fromDirectoryPath ? normalizeWorkspacePath(fromDirectoryPath) : "";
  const normalizedTarget = normalizeWorkspacePath(targetPath);
  if (!normalizedFrom) return normalizedTarget;
  const prefix = `${normalizedFrom}/`;
  return normalizedTarget.startsWith(prefix) ? normalizedTarget.slice(prefix.length) : normalizedTarget;
}

function sanitizeAssetFilename(filename) {
  const name = String(filename).split(/[\\/]/).pop()?.trim() || "image.png";
  const safe = name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return safe || "image.png";
}

function mimeTypeForPath(relativePath) {
  const extension = path.extname(relativePath).toLowerCase();
  if (extension === ".svg") return "image/svg+xml";
  if (extension === ".png") return "image/png";
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".gif") return "image/gif";
  if (extension === ".webp") return "image/webp";
  if (extension === ".bmp") return "image/bmp";
  return "application/octet-stream";
}

function auditEvent(options, operation, eventPath, targetPath) {
  return {
    caller: String(options.caller ?? "core"),
    actor: requireAuditActor(options.actor, eventPath),
    operation,
    path: eventPath,
    targetPath,
  };
}

function requireAuditActor(actor, eventPath) {
  const value = String(actor ?? "");
  if (!value) throw new OnyxCoreError("actor_required", "An explicit actor is required for governed writes.", { path: eventPath ?? "" });
  if (!isActor(value)) {
    throw new OnyxCoreError(
      "actor_invalid",
      `Actor ${JSON.stringify(value)} is not valid. Use human:<name>, process:<name>, or <tool>/<version>.`,
      { path: eventPath ?? "", actor: value },
    );
  }
  return value;
}

function auditPathHint(value) {
  try {
    return normalizeWorkspacePath(value);
  } catch {
    return "";
  }
}

async function runAuditedMutation(rootPath, event, operation, options = {}) {
  await ensureAuditWritable(rootPath, event);
  let result;
  try {
    result = await operation({ actor: event.actor, caller: event.caller });
  } catch (error) {
    if (error instanceof OnyxCoreError && error.code === "audit_failed") throw error;
    await appendAudit(rootPath, {
      ...event,
      result: "error",
      code: auditErrorCode(error),
      reason: sanitizedAuditReason(error),
    });
    throw error;
  }
  try {
    await appendAudit(rootPath, { ...event, result: "ok" });
  } catch (error) {
    let rolledBack = false;
    if (options.onAuditFailure) {
      try {
        rolledBack = await options.onAuditFailure() === true;
      } catch {
        rolledBack = false;
      }
    }
    throw new OnyxCoreError("audit_failed", "Unable to persist the required audit record.", {
      operation: event.operation,
      path: event.path ?? "",
      sideEffect: rolledBack ? "rolled_back" : "operation_may_have_completed",
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  return result;
}

async function ensureAuditWritable(rootPath, event) {
  try {
    const handle = await fs.open(path.join(rootPath, AGENT_AUDIT_LOG), "a");
    await handle.close();
  } catch (error) {
    throw new OnyxCoreError("audit_failed", "The required audit log is not appendable.", {
      operation: event.operation,
      path: event.path ?? "",
      sideEffect: "not_started",
      cause: error && typeof error.code === "string" ? error.code : "io_error",
    });
  }
}

function auditErrorCode(error) {
  if (error instanceof OnyxCoreError && error.code) return error.code;
  return "operation_failed";
}

function sanitizedAuditReason(error) {
  const reasons = {
    actor_mismatch: "Actor metadata did not match the acting identity.",
    conflict: "The write precondition did not match current file state.",
    exists: "The target already exists.",
    metadata_invalid: "The requested metadata mutation was invalid.",
    not_found: "The requested bundle path was not found.",
    parse: "The requested document could not be parsed.",
    reserved: "The requested operation is not allowed for a reserved path.",
    unsafe_path: "The requested path was outside the governed boundary.",
    unsupported_asset: "The requested asset type is not supported.",
  };
  return reasons[auditErrorCode(error)] ?? "The governed operation failed.";
}

async function appendAudit(rootPath, event) {
  const record = {
    timestamp: new Date().toISOString(),
    caller: event.caller,
    actor: event.actor,
    operation: event.operation,
    path: event.path ?? "",
    targetPath: event.targetPath,
    result: event.result ?? "ok",
    code: event.code,
    reason: event.reason,
    removedFields: event.removedFields,
  };
  try {
    await fs.appendFile(path.join(rootPath, AGENT_AUDIT_LOG), `${JSON.stringify(record)}\n`, "utf8");
  } catch (error) {
    throw new OnyxCoreError("audit_failed", "Unable to persist the required audit record.", {
      operation: event.operation,
      path: event.path ?? "",
      sideEffect: "operation_may_have_completed",
      cause: error && typeof error.code === "string" ? error.code : "io_error",
    });
  }
}

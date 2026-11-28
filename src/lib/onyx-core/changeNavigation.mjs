import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export const AGENT_AUDIT_LOG = ".onyx-agent-audit.jsonl";

export const CHANGE_CLASSIFICATIONS = Object.freeze({
  "index.refresh": "maintenance",
});

export const RELATION_NAMES = Object.freeze({
  link: "references",
  "broken-link": "references",
  contains: null,
});

const CURSOR_PREFIX = "onyx-change-v1.";
const CURSOR_FAMILY_PREFIX = "onyx-change-";
const CURSOR_VERSION = 1;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

export async function queryRecordedChanges(rootPath, since) {
  const auditPath = path.join(rootPath, AGENT_AUDIT_LOG);
  const bytes = await fs.readFile(auditPath).catch((error) => {
    if (error?.code === "ENOENT") return Buffer.alloc(0);
    throw error;
  });
  const start = parseSince(rootPath, bytes, since);
  const completeLength = lastCompleteRecordOffset(bytes, start.offset);
  const records = parseRecords(bytes, start.offset, completeLength);
  const selected = start.kind === "iso"
    ? records.filter(({ record }) => Date.parse(record.timestamp) > start.timestampMs)
    : records;
  const changes = selected
    .filter(({ record }) => record.result !== "error")
    .map(({ record }) => normalizeChange(record));
  const maintenance = changes.filter((change) => change.classification === "maintenance").length;
  return {
    ok: true,
    since: { kind: start.kind, value: String(since) },
    changes,
    counts: {
      total: changes.length,
      substantive: changes.length - maintenance,
      maintenance,
    },
    nextCursor: encodeCursor(rootPath, bytes, completeLength),
  };
}

export function joinCurrentImpact(changeResult, graph) {
  const nodes = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
  const dependencyEdges = (graph.edges ?? []).filter((edge) => RELATION_NAMES[edge.kind]);
  return {
    ...changeResult,
    changes: changeResult.changes.map((change) => ({
      ...change,
      inbound: inboundForChange(change, dependencyEdges, nodes),
    })),
    impactMode: "current-graph",
  };
}

function inboundForChange(change, edges, nodes) {
  const candidates = [...new Set([change.path, change.targetPath].filter(Boolean))];
  return edges.flatMap((edge) => {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target || !["document", "system"].includes(source.kind) || !target.path) return [];
    const matchedPath = candidates.find((candidate) => pathMatches(target.path, candidate));
    if (!matchedPath) return [];
    return [omitUndefined({
      sourcePath: source.path,
      sourceKind: source.kind,
      targetPath: target.path,
      relation: RELATION_NAMES[edge.kind],
      graphEdgeKind: edge.kind,
      matchedPath,
      label: edge.label,
      broken: edge.broken,
    })];
  }).sort(compareInbound);
}

function pathMatches(targetPath, changedPath) {
  return targetPath === changedPath || targetPath.startsWith(`${changedPath}/`);
}

function compareInbound(left, right) {
  return left.sourcePath.localeCompare(right.sourcePath)
    || left.targetPath.localeCompare(right.targetPath)
    || left.graphEdgeKind.localeCompare(right.graphEdgeKind)
    || left.matchedPath.localeCompare(right.matchedPath);
}

function parseSince(rootPath, bytes, since) {
  if (typeof since !== "string" || !since.trim()) {
    throw navigationError("since_invalid", "since must be a non-empty ISO datetime or Onyx cursor.");
  }
  if (since.startsWith(CURSOR_PREFIX)) return parseCursor(rootPath, bytes, since);
  if (since.startsWith(CURSOR_FAMILY_PREFIX)) {
    throw navigationError("cursor_invalid", "The Onyx change cursor is malformed or uses an unsupported version.");
  }
  if (!ISO_DATETIME_RE.test(since) || Number.isNaN(Date.parse(since))) {
    throw navigationError("since_invalid", "since must be a valid ISO datetime or Onyx cursor.", { since });
  }
  return { kind: "iso", offset: 0, timestampMs: Date.parse(since) };
}

function parseCursor(rootPath, bytes, cursor) {
  let payload;
  try {
    const encoded = cursor.slice(CURSOR_PREFIX.length);
    if (!encoded) throw new Error("empty payload");
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) throw new Error("non-canonical payload");
    payload = JSON.parse(decoded.toString("utf8"));
  } catch {
    throw navigationError("cursor_invalid", "The Onyx change cursor is malformed or uses an unsupported version.");
  }
  if (
    !payload || typeof payload !== "object" || Array.isArray(payload)
    || payload.version !== CURSOR_VERSION
    || !Number.isSafeInteger(payload.offset) || payload.offset < 0
    || typeof payload.rootHash !== "string" || !SHA256_RE.test(payload.rootHash)
    || typeof payload.prefixHash !== "string" || !SHA256_RE.test(payload.prefixHash)
  ) {
    throw navigationError("cursor_invalid", "The Onyx change cursor is malformed or uses an unsupported version.");
  }
  if (payload.rootHash !== hash(rootPath)) {
    throw navigationError("cursor_stale", "The Onyx change cursor belongs to a different bundle audit stream.");
  }
  if (payload.offset > bytes.length || (payload.offset > 0 && bytes[payload.offset - 1] !== 0x0a)) {
    throw navigationError("cursor_stale", "The bundle audit stream was truncated behind the supplied cursor.", {
      cursorOffset: payload.offset,
      auditBytes: bytes.length,
    });
  }
  if (hash(bytes.subarray(0, payload.offset)) !== payload.prefixHash) {
    throw navigationError("cursor_stale", "The bundle audit stream no longer matches the supplied cursor.", {
      cursorOffset: payload.offset,
    });
  }
  return { kind: "cursor", offset: payload.offset };
}

function lastCompleteRecordOffset(bytes, startOffset) {
  if (bytes.length === startOffset) return startOffset;
  const relative = bytes.subarray(startOffset).lastIndexOf(0x0a);
  return relative < 0 ? startOffset : startOffset + relative + 1;
}

function parseRecords(bytes, startOffset, endOffset) {
  if (startOffset === endOffset) return [];
  const records = [];
  let offset = startOffset;
  for (const line of bytes.subarray(startOffset, endOffset).toString("utf8").split("\n")) {
    if (!line) {
      offset += 1;
      continue;
    }
    const lineBytes = Buffer.byteLength(line, "utf8") + 1;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw navigationError("audit_malformed", "The bundle audit log contains malformed complete JSON.", {
        offset,
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    validateRecord(record, offset);
    records.push({ offset, nextOffset: offset + lineBytes, record });
    offset += lineBytes;
  }
  return records;
}

function validateRecord(record, offset) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw navigationError("audit_malformed", "The bundle audit log contains a non-object record.", { offset });
  }
  if (typeof record.timestamp !== "string" || !ISO_DATETIME_RE.test(record.timestamp) || Number.isNaN(Date.parse(record.timestamp))) {
    throw navigationError("audit_malformed", "The bundle audit record has an invalid timestamp.", { offset });
  }
  for (const field of ["caller", "operation", "path"]) {
    if (typeof record[field] !== "string") {
      throw navigationError("audit_malformed", `The bundle audit record requires string ${field}.`, { offset, field });
    }
  }
  if (record.targetPath !== undefined && typeof record.targetPath !== "string") {
    throw navigationError("audit_malformed", "The bundle audit record targetPath must be a string when present.", { offset, field: "targetPath" });
  }
  if (record.actor !== undefined && typeof record.actor !== "string") {
    throw navigationError("audit_malformed", "The bundle audit record actor must be a string when present.", { offset, field: "actor" });
  }
  if (record.result !== undefined && !["ok", "error"].includes(record.result)) {
    throw navigationError("audit_malformed", "The bundle audit record result must be ok or error when present.", { offset, field: "result" });
  }
}

function normalizeChange(record) {
  return omitUndefined({
    timestamp: record.timestamp,
    caller: record.caller,
    actor: typeof record.actor === "string" ? record.actor : null,
    actorSource: typeof record.actor === "string" ? "audit.actor" : "legacy-unavailable",
    operation: record.operation,
    path: record.path,
    targetPath: record.targetPath,
    classification: CHANGE_CLASSIFICATIONS[record.operation] ?? "substantive",
    result: record.result,
    code: record.code,
    removedFields: record.removedFields,
  });
}

function encodeCursor(rootPath, bytes, offset) {
  const payload = {
    version: CURSOR_VERSION,
    rootHash: hash(rootPath),
    offset,
    prefixHash: hash(bytes.subarray(0, offset)),
  };
  return `${CURSOR_PREFIX}${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function omitUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function navigationError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  return error;
}

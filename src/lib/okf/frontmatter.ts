import YAML from "yaml";
import type { Frontmatter, OkfDocument, OkfDocumentKind } from "./types";

const FRONTMATTER_DELIMITER = "---";
const PREFERRED_KEY_ORDER = [
  "type",
  "resource",
  "title",
  "description",
  "tags",
  "generated",
  "verified",
  "sources",
  "usage_window",
  "status",
  "stale_after",
  "timestamp",
];

export class OkfParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OkfParseError";
  }
}

export function documentKindForPath(path: string): OkfDocumentKind {
  const name = path.split("/").pop() ?? "";
  if (name === "index.md") return "index";
  if (name === "log.md") return "log";
  return "concept";
}

export function parseOkfDocument(path: string, raw: string): OkfDocument {
  const kind = documentKindForPath(path);
  const boundary = findFrontmatterBoundary(raw);
  if (!boundary) {
    return {
      path,
      kind,
      frontmatter: {},
      body: raw,
      raw,
      hasFrontmatter: false,
    };
  }
  const { frontmatterText, bodyStart, suffix, lineEnding } = boundary;
  let parsed: unknown;
  try {
    parsed = YAML.parse(frontmatterText) ?? {};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new OkfParseError(`Invalid YAML frontmatter: ${message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new OkfParseError("Frontmatter must be a YAML mapping");
  }

  return {
    path,
    kind,
    frontmatter: parsed as Frontmatter,
    body: raw.slice(bodyStart),
    raw,
    hasFrontmatter: true,
    frontmatterSource: frontmatterText,
    originalFrontmatter: structuredClone(parsed as Frontmatter),
    frontmatterSuffix: suffix,
    lineEnding,
  };
}

export function serializeOkfDocument(
  document: Pick<OkfDocument, "frontmatter" | "body"> &
    Partial<Pick<OkfDocument, "frontmatterSource" | "originalFrontmatter" | "frontmatterSuffix" | "lineEnding" | "raw">>,
): string {
  if (
    document.raw !== undefined &&
    document.frontmatterSource !== undefined &&
    document.originalFrontmatter !== undefined &&
    deepEqual(document.frontmatter, document.originalFrontmatter) &&
    parseOkfDocument("roundtrip.md", document.raw).body === document.body
  ) {
    return document.raw;
  }

  const eol = document.lineEnding ?? "\n";
  const frontmatterText =
    document.frontmatterSource !== undefined && document.originalFrontmatter !== undefined
      ? patchFrontmatterSource(document.frontmatterSource, document.originalFrontmatter, document.frontmatter, eol)
      : YAML.stringify(orderFrontmatter(document.frontmatter), { lineWidth: 0 }).trimEnd().replace(/\n/g, eol);
  const suffix = document.frontmatterSuffix ?? `${eol}${eol}`;
  const body = document.body.endsWith("\n") || document.body.endsWith("\r\n") ? document.body : `${document.body}${eol}`;
  return `${FRONTMATTER_DELIMITER}${eol}${frontmatterText}${eol}${FRONTMATTER_DELIMITER}${suffix}${body}`;
}

export function replaceOkfDocumentBody(path: string, raw: string, body: string): string {
  const document = parseOkfDocument(path, raw);
  if (!document.hasFrontmatter) return body.endsWith("\n") ? body : `${body}\n`;
  return serializeOkfDocument({ ...document, body });
}

export function orderFrontmatter(frontmatter: Frontmatter): Frontmatter {
  const out: Frontmatter = {};
  for (const key of PREFERRED_KEY_ORDER) {
    if (Object.prototype.hasOwnProperty.call(frontmatter, key)) {
      out[key] = frontmatter[key];
    }
  }
  for (const [key, value] of Object.entries(frontmatter)) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = value;
    }
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface FrontmatterBoundary {
  frontmatterText: string;
  bodyStart: number;
  suffix: string;
  lineEnding: "\n" | "\r\n";
}

function findFrontmatterBoundary(raw: string): FrontmatterBoundary | undefined {
  const opening = raw.match(/^---(\r?\n)/);
  if (!opening) return undefined;
  const lineEnding = opening[1] as "\n" | "\r\n";
  const contentStart = opening[0].length;
  const delimiter = /^(---)[ \t]*(?:\r?\n|$)/gm;
  delimiter.lastIndex = contentStart;
  const closing = delimiter.exec(raw);
  if (!closing) throw new OkfParseError("Unterminated YAML frontmatter block");
  const closingLineEnd = closing.index + closing[0].length;
  let bodyStart = closingLineEnd;
  if (raw.slice(bodyStart).startsWith("\r\n")) bodyStart += 2;
  else if (raw[bodyStart] === "\n") bodyStart += 1;
  return {
    frontmatterText: raw.slice(contentStart, closing.index).replace(/\r?\n$/, ""),
    bodyStart,
    suffix: raw.slice(closing.index + FRONTMATTER_DELIMITER.length, bodyStart),
    lineEnding,
  };
}

function patchFrontmatterSource(source: string, original: Frontmatter, next: Frontmatter, eol: "\n" | "\r\n"): string {
  const changedKeys = new Set([...Object.keys(original), ...Object.keys(next)].filter((key) => !deepEqual(original[key], next[key])));
  if (!changedKeys.size) return source;

  const blocks = topLevelBlocks(source);
  let output = "";
  let cursor = 0;
  const emitted = new Set<string>();
  for (const block of blocks) {
    output += source.slice(cursor, block.start);
    if (!changedKeys.has(block.key)) {
      output += source.slice(block.start, block.end);
    } else if (Object.prototype.hasOwnProperty.call(next, block.key)) {
      const originalBlock = source.slice(block.start, block.end);
      const trailingLines = originalBlock.match(/(?:\r?\n)+$/)?.[0] ?? (block.end < source.length ? eol : "");
      output += `${yamlForKey(block.key, next[block.key], eol)}${trailingLines}`;
      emitted.add(block.key);
    }
    cursor = block.end;
  }
  output += source.slice(cursor);

  for (const key of changedKeys) {
    if (emitted.has(key) || !Object.prototype.hasOwnProperty.call(next, key)) continue;
    if (output && !output.endsWith("\n") && !output.endsWith("\r\n")) output += eol;
    output += yamlForKey(key, next[key], eol);
  }
  return output.replace(/(?:\r?\n)+$/, "");
}

function topLevelBlocks(source: string): Array<{ key: string; start: number; end: number }> {
  const matches = [...source.matchAll(/^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]|$)/gm)];
  return matches.map((match, index) => ({
    key: match[1],
    start: match.index ?? 0,
    end: matches[index + 1]?.index ?? source.length,
  }));
}

function yamlForKey(key: string, value: Frontmatter[string], eol: "\n" | "\r\n"): string {
  return YAML.stringify({ [key]: value }, { lineWidth: 0 }).trimEnd().replace(/\n/g, eol);
}

function deepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

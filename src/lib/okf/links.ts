import type { OkfLink } from "./types";

// OKF v0.3 §6 link extraction and resolution over the CommonMark body dialect (§4.2).
// ⚠️ The Node core carries a line-for-line JavaScript mirror of the scanner and resolver in
// src/lib/onyx-core/nodeRuntime.mjs (the "shared link scanner" block). Change both together;
// tests/okf-v03-links.test.ts asserts the two runtimes produce identical link sets.

/** One link (inline or reference-style) found outside code. */
export interface MarkdownLinkOccurrence {
  label: string;
  /** Destination as written, without angle brackets. */
  href: string;
  form: "inline" | "reference";
  offset: number;
}

/** A rewritable destination: an inline link target or a reference definition target. */
export interface MarkdownDestination {
  href: string;
  start: number;
  end: number;
  angle: boolean;
  form: "inline" | "definition";
}

export interface MarkdownLinkScan {
  links: MarkdownLinkOccurrence[];
  destinations: MarkdownDestination[];
  wikilinks: Array<{ text: string; offset: number }>;
}

interface ReferenceDefinition {
  href: string;
  start: number;
  end: number;
  angle: boolean;
}

const FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const LIST_MARKER_RE = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
const HEADING_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const DEFINITION_RE = /^ {0,3}\[((?:[^\]\\]|\\.)+)\]:[ \t]*(<[^<>\n]*>|\S+)(?:[ \t]+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*$/;
const ESCAPABLE_RE = /\\([!-/:-@[-`{-~])/g;
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export function scanMarkdownLinks(markdown: string): MarkdownLinkScan {
  const lines: Array<{ start: number; end: number; text: string }> = [];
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

  const definitions = new Map<string, ReferenceDefinition>();
  const destinations: MarkdownDestination[] = [];
  const blocks: Array<{ start: number; end: number }> = [];
  let block: { start: number; end: number } | null = null;
  let fence: { char: string; length: number } | null = null;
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

  const links: MarkdownLinkOccurrence[] = [];
  const wikilinks: Array<{ text: string; offset: number }> = [];
  for (const { start, end } of blocks) scanInline(markdown.slice(start, end), start, definitions, links, destinations, wikilinks);
  destinations.sort((left, right) => left.start - right.start);
  return { links, destinations, wikilinks };
}

function scanInline(
  source: string,
  base: number,
  definitions: Map<string, ReferenceDefinition>,
  links: MarkdownLinkOccurrence[],
  destinations: MarkdownDestination[],
  wikilinks: Array<{ text: string; offset: number }>,
): void {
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

function parseLinkAt(
  source: string,
  labelStart: number,
  definitions: Map<string, ReferenceDefinition>,
): { label: string; href: string; form: "inline" | "reference"; end: number; destinationStart: number; destinationEnd: number; angle: boolean } | null {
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

function findLabelEnd(source: string, open: number): number {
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

function parseInlineDestination(source: string, open: number): { start: number; end: number; close: number; angle: boolean } | null {
  let index = skipInlineSpace(source, open);
  let start: number;
  let end: number;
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

function skipInlineSpace(source: string, index: number): number {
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

function skipCodeSpan(source: string, open: number): number {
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

function closesFence(text: string, fence: { char: string; length: number }): boolean {
  const match = /^\s*(`{3,}|~{3,})[ \t]*$/.exec(text);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
}

function leadingIndent(text: string): number {
  let width = 0;
  for (const char of text) {
    if (char === " ") width += 1;
    else if (char === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

export function extractMarkdownLinks(markdown: string, fromPath: string, knownPaths: Set<string> = new Set()): OkfLink[] {
  return scanMarkdownLinks(markdown).links.map(({ label, href }) => {
    const kind = linkKind(href, fromPath);
    const targetPath = resolveInternalLink(href, fromPath);
    const broken = targetPath ? knownPaths.size > 0 && !knownPaths.has(stripHash(targetPath)) : false;
    return { label, href, kind, targetPath, broken };
  });
}

/** `[[…]]` occurrences outside code. They are not links in OKF (v0.3 §6.1). */
export function findWikilinks(markdown: string): Array<{ text: string; offset: number }> {
  return scanMarkdownLinks(markdown).wikilinks;
}

export function classifyLink(href: string): OkfLink["kind"] {
  if (href.startsWith("//") || URI_SCHEME_RE.test(href)) return "external";
  if (href.startsWith("#")) return "anchor";
  if (href.startsWith("/")) return "bundle-absolute";
  const pathPart = decodeDestinationPath(href);
  if (href.startsWith("./") || href.startsWith("../") || pathPart.endsWith(".md")) return "relative";
  return "other";
}

/** Like classifyLink, but a relative target that resolves outside the bundle root is external (§6). */
function linkKind(href: string, fromPath: string): OkfLink["kind"] {
  const kind = classifyLink(href);
  if (kind === "relative" && resolveInternalLink(href, fromPath) === undefined) return "external";
  return kind;
}

export function isOpenableExternalHref(href: string): boolean {
  return normalizeOpenableExternalHref(href) !== undefined;
}

export function normalizeOpenableExternalHref(href: string): string | undefined {
  try {
    const url = new URL(href);
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:") return url.href;
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve an in-bundle link to a bundle-relative path (with any #fragment kept).
 * Root-relative (`/x.md`) and relative (`x.md`, `../x.md`) forms both resolve (§6). Percent-encoding and
 * backslash escapes are decoded. A target that escapes the bundle root is external: returns undefined.
 */
export function resolveInternalLink(href: string, fromPath: string): string | undefined {
  const kind = classifyLink(href);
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

/** Encode a bundle path for use as a Markdown link destination (spaces and delimiters percent-encoded). */
export function encodeLinkPath(value: string): string {
  return value.replace(/[%\s()<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

function decodeDestinationPath(href: string): string {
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

export function relativeMarkdownHref(fromPath: string, targetPath: string): string {
  const fromParts = stripHash(fromPath).split("/").filter(Boolean).slice(0, -1);
  const targetParts = stripHash(targetPath).split("/").filter(Boolean);
  let common = 0;
  while (common < fromParts.length && common < targetParts.length && fromParts[common] === targetParts[common]) {
    common += 1;
  }
  const upward = fromParts.slice(common).map(() => "..");
  const downward = targetParts.slice(common);
  const href = [...upward, ...downward].join("/");
  return href || targetParts.at(-1) || targetPath;
}

export function conceptIdFromPath(path: string): string {
  return stripHash(path).replace(/\.md$/, "");
}

function stripHash(value: string): string {
  return value.split("#")[0] ?? value;
}

import { classifyLink, encodeLinkPath, resolveInternalLink, scanMarkdownLinks } from "../okf/links";
import type { PathMove } from "./mutations";

// Move/rename link repair. It rewrites only link destinations found by the OKF scanner (inline targets and
// reference definitions, never code), and it preserves each link's form: root-relative stays root-relative,
// relative stays relative, and an angle-bracket destination stays in angle brackets.
// ⚠️ Mirrored by repairMovedLinks in src/lib/onyx-core/nodeRuntime.mjs; keep both in step.

export function repairRelativeLinks(markdown: string, fromPath: string, movedFrom: string, movedTo: string): string {
  return repairMovedLinks(markdown, fromPath, [{ from: movedFrom, to: movedTo }]);
}

export function repairMovedLinks(markdown: string, fromPath: string, movedPaths: PathMove[]): string {
  return repairMovedLinksFrom(markdown, fromPath, fromPath, movedPaths);
}

export function repairMovedLinksFrom(markdown: string, oldFromPath: string, newFromPath: string, movedPaths: PathMove[]): string {
  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (const destination of scanMarkdownLinks(markdown).destinations) {
    const { href } = destination;
    const kind = classifyLink(href);
    if (kind !== "relative" && kind !== "bundle-absolute") continue;
    const resolved = resolveInternalLink(href, oldFromPath)?.split("#")[0];
    const move = movedPaths.find((candidate) => resolved === candidate.from);
    if (!move) continue;
    const hashIndex = href.indexOf("#");
    const hash = hashIndex === -1 ? "" : href.slice(hashIndex);
    const nextPath = kind === "bundle-absolute" ? `/${move.to}` : relativePathBetween(newFromPath, move.to);
    const nextHref = `${destination.angle ? nextPath : encodeLinkPath(nextPath)}${hash}`;
    if (nextHref !== href) edits.push({ start: destination.start, end: destination.end, text: nextHref });
  }
  let repaired = markdown;
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    repaired = `${repaired.slice(0, edit.start)}${edit.text}${repaired.slice(edit.end)}`;
  }
  return repaired;
}

export function relativePathBetween(fromFile: string, toFile: string): string {
  const fromDir = fromFile.split("/").slice(0, -1);
  const toParts = toFile.split("/");
  while (fromDir.length && toParts.length && fromDir[0] === toParts[0]) {
    fromDir.shift();
    toParts.shift();
  }
  const prefix = fromDir.map(() => "..");
  return [...prefix, ...toParts].join("/") || toFile.split("/").pop() || toFile;
}

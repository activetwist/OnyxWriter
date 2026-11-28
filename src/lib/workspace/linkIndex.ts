import { extractMarkdownLinks } from "../okf/links";

export interface IndexedDocumentLink {
  fromPath: string;
  href: string;
  label: string;
  targetPath?: string;
  kind: "internal" | "external" | "anchor" | "other";
  broken: boolean;
}

export function indexDocumentLinks(fromPath: string, markdown: string, knownPaths: Set<string>): IndexedDocumentLink[] {
  // The scanner skips images and code itself (OKF v0.3 §4.2, §6), so the source is passed through unchanged.
  return extractMarkdownLinks(markdown, fromPath, knownPaths).map((link) => {
    const kind = link.targetPath ? "internal" : link.kind === "external" ? "external" : link.kind === "anchor" ? "anchor" : "other";
    return {
      fromPath,
      href: link.href,
      label: link.label,
      targetPath: link.targetPath ? stripHash(link.targetPath) : undefined,
      kind,
      broken: Boolean(link.broken),
    };
  });
}

function stripHash(value: string): string {
  return value.split("#")[0] ?? value;
}

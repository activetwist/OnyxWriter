import { cp, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs so CLI/MCP can run without a TypeScript loader.
import * as core from "../src/lib/onyx-core/nodeRuntime.mjs";
import { findWikilinks, scanMarkdownLinks } from "../src/lib/okf/links";
import { validateOkfText } from "../src/lib/okf/validator";
import { indexDocumentLinks as desktopIndexDocumentLinks } from "../src/lib/workspace/linkIndex";
import { repairMovedLinksFrom } from "../src/lib/workspace/linkRepair";

// ROU-078-003: link extraction and resolution conform to OKF v0.3 §6 and the CommonMark body dialect (§4.2).

const FIXTURE = path.join(process.cwd(), "tests/fixtures/okf-v03/links");
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

type Link = { href: string; label: string; targetPath?: string; kind: string; broken: boolean };
const pick = (links: Link[]) => links.map(({ href, label, targetPath, kind, broken }) => ({ href, label, targetPath, kind, broken }));

describe("OKF v0.3 links", () => {
  it("extracts every link form and nothing inside code, images, escapes, or footnotes", async () => {
    const forms = await readFile(path.join(FIXTURE, "forms.md"), "utf8");
    const known = new Set(["ok.md", "my concept.md", "sub/sibling.md", "sub/inner.md", "forms.md", "index.md"]);
    const links = pick(core.indexDocumentLinks("forms.md", forms, known));
    expect(links).toEqual([
      { href: "ok.md", label: "rel", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "/ok.md", label: "root", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "ok.md", label: "titled", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "ok.md#section", label: "frag", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "my%20concept.md", label: "pct", targetPath: "my concept.md", kind: "internal", broken: false },
      { href: "my concept.md", label: "angle", targetPath: "my concept.md", kind: "internal", broken: false },
      { href: "ok.md", label: "paren", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "/missing.md", label: "gone", targetPath: "missing.md", kind: "internal", broken: true },
      { href: "ok.md", label: "full", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "/my concept.md", label: "r2", targetPath: "my concept.md", kind: "internal", broken: false },
      { href: "/sub/sibling.md", label: "r3", targetPath: "sub/sibling.md", kind: "internal", broken: false },
      { href: "ok.md", label: "CASE", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "https://example.com/x.md", label: "ext", targetPath: undefined, kind: "external", broken: false },
      { href: "urn:isbn:1", label: "urn", targetPath: undefined, kind: "external", broken: false },
      { href: "ok.md", label: "listed", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "/ok.md", label: "nested", targetPath: "ok.md", kind: "internal", broken: false },
    ]);
    const text = JSON.stringify(links);
    for (const excluded of ["code-span", "fenced", "indented", "nope", "^f", "img", "not"]) expect(text).not.toContain(`"label":"${excluded}"`);
  });

  it("resolves ../ inside the bundle and treats targets outside the root as external, without aborting", async () => {
    const root = await copyFixture();
    const inner = pick(core.indexDocumentLinks("sub/inner.md", await readFile(path.join(root, "sub/inner.md"), "utf8"), new Set(["ok.md", "sub/sibling.md"])));
    expect(inner).toEqual([
      { href: "../ok.md", label: "ok", targetPath: "ok.md", kind: "internal", broken: false },
      { href: "./sibling.md", label: "sib", targetPath: "sub/sibling.md", kind: "internal", broken: false },
      { href: "../../outside.md", label: "away", targetPath: undefined, kind: "external", broken: false },
    ]);
    const links = await core.checkLinks(root);
    expect(links.broken.map((link: Link) => link.href)).toEqual(["/missing.md"]);
    const graph = await core.graphSummary(root);
    expect(graph.edges.some((edge: { kind: string; source: string; target: string }) => edge.kind === "link" && edge.source === "document:sub/inner.md" && edge.target === "document:ok.md")).toBe(true);
    const validation = await core.validateBundle(root);
    expect(validation.diagnostics.filter((diagnostic: { code: string }) => diagnostic.code === "parse")).toEqual([]);
  });

  it("warns on wikilinks outside code in both validators, and never makes them edges", async () => {
    const forms = await readFile(path.join(FIXTURE, "forms.md"), "utf8");
    expect(findWikilinks(forms).map((wikilink) => wikilink.text)).toEqual(["ok"]);
    const desktop = validateOkfText("forms.md", forms, new Set(["ok.md", "my concept.md", "sub/sibling.md"]));
    expect(desktop.warnings.filter((warning) => warning.code === "link.wikilink")).toHaveLength(1);
    const coreResult = core.validateOkfText("forms.md", forms, new Set(["ok.md", "my concept.md", "sub/sibling.md"]));
    expect(coreResult.warnings.filter((warning: { code: string }) => warning.code === "link.wikilink")).toHaveLength(1);
    const root = await copyFixture();
    const graph = await core.graphSummary(root);
    expect(JSON.stringify(graph.edges)).not.toContain("[[");
  });

  it("repairs moves while preserving each link's form, in core and desktop alike", async () => {
    const root = await copyFixture();
    await core.movePath(root, "ok.md", "archive/ok.md", { actor: "process:test", caller: "test" });
    const forms = await readFile(path.join(root, "forms.md"), "utf8");
    expect(forms).toContain("[rel](archive/ok.md)");
    expect(forms).toContain("[root](/archive/ok.md)");
    expect(forms).toContain('[titled](archive/ok.md "A title")');
    expect(forms).toContain("[frag](archive/ok.md#section)");
    expect(forms).toContain("[r1]: archive/ok.md");
    expect(forms).toContain("[nested](/archive/ok.md)");
    expect(forms).toContain("`[code](/code-span.md)`");
    expect(forms).toContain("[fenced](/fenced.md)");
    const inner = await readFile(path.join(root, "sub/inner.md"), "utf8");
    expect(inner).toContain("[ok](../archive/ok.md)");
    expect(inner).toContain("[away](../../outside.md)");
    expect((await core.checkLinks(root)).broken.map((link: Link) => link.href)).toEqual(["/missing.md"]);

    const original = await readFile(path.join(FIXTURE, "forms.md"), "utf8");
    const moves = [
      { from: "ok.md", to: "archive/ok.md" },
      { from: "my concept.md", to: "spaced/my concept.md" },
    ];
    const desktop = repairMovedLinksFrom(original, "forms.md", "forms.md", moves);
    expect(desktop).toContain("[pct](spaced/my%20concept.md)");
    expect(desktop).toContain("[angle](<spaced/my concept.md>)");
    expect(desktop).toContain('[r2]: </spaced/my concept.md> "Angle definition"');
    expect(desktop.split("[rel](archive/ok.md)")).toHaveLength(2);
  });

  it("produces identical link sets and wikilinks in core and desktop for every fixture document", async () => {
    const files = await markdownFiles(FIXTURE);
    const known = new Set(files);
    for (const relativePath of files) {
      const markdown = await readFile(path.join(FIXTURE, relativePath), "utf8");
      expect(pick(desktopIndexDocumentLinks(relativePath, markdown, known)), relativePath).toEqual(pick(core.indexDocumentLinks(relativePath, markdown, known)));
      expect(scanMarkdownLinks(markdown), relativePath).toEqual(core.scanMarkdownLinks(markdown));
    }
  });
});

async function copyFixture(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "onyx-v03-links-"));
  roots.push(root);
  await cp(FIXTURE, root, { recursive: true });
  return root;
}

async function markdownFiles(directory: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await markdownFiles(path.join(directory, entry.name), relative)));
    else if (entry.name.endsWith(".md")) files.push(relative);
  }
  return files.sort();
}

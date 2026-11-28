import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs so CLI/MCP can run without a TypeScript loader.
import * as core from "../src/lib/onyx-core/nodeRuntime.mjs";
import { validateOkfText } from "../src/lib/okf/validator";
import { buildDrawerGraph } from "../src/lib/workspace/graph";
import type { WorkspaceEntry } from "../src/lib/workspace/types";

// ROU-078-004: strict-side OKF v0.3 lifecycle rules and path-field graph edges. No existing check is relaxed.

const FIXTURE = path.join(process.cwd(), "tests/fixtures/okf-v03/lifecycle");
type Diagnostic = { severity: string; code: string; path: string };

describe("OKF v0.3 lifecycle and path fields", () => {
  it("enforces superseded_by shape and status, and warns on unresolved targets, in both validators", async () => {
    const validation = await core.validateBundle(FIXTURE);
    const byPath = (file: string) => validation.diagnostics.filter((diagnostic: Diagnostic) => diagnostic.path === file && diagnostic.code.startsWith("frontmatter.superseded_by"));
    expect(byPath("old.md")).toEqual([]);
    expect(byPath("sub/old-relative.md")).toEqual([]);
    expect(byPath("list.md")).toEqual([expect.objectContaining({ severity: "error", code: "frontmatter.superseded_by.shape" })]);
    expect(byPath("nodep.md")).toEqual([expect.objectContaining({ severity: "error", code: "frontmatter.superseded_by.status" })]);
    expect(byPath("dangling.md")).toEqual([expect.objectContaining({ severity: "warning", code: "frontmatter.superseded_by.unresolved" })]);
    expect(validation.ok).toBe(false);

    const known = new Set(await markdownFiles(FIXTURE));
    for (const file of ["old.md", "sub/old-relative.md", "list.md", "nodep.md", "dangling.md"]) {
      const raw = await readFile(path.join(FIXTURE, file), "utf8");
      const desktop = validateOkfText(file, raw, known);
      const desktopCodes = [...desktop.errors, ...desktop.warnings].filter((diagnostic) => diagnostic.code.startsWith("frontmatter.superseded_by")).map((diagnostic) => `${diagnostic.severity}:${diagnostic.code}`);
      const coreCodes = byPath(file).map((diagnostic: Diagnostic) => `${diagnostic.severity}:${diagnostic.code}`);
      expect(desktopCodes, file).toEqual(coreCodes);
    }
  });

  it("warns when the bundle-root index lacks okf_version, title, or description", () => {
    for (const validate of [core.validateOkfText, validateOkfText]) {
      const bare = validate("index.md", "# Index\n", new Set());
      expect(bare.warnings.map((warning: Diagnostic) => warning.code)).toEqual(expect.arrayContaining(["index.okf_version.recommended", "index.metadata.recommended"]));
      const versionOnly = validate("index.md", '---\nokf_version: "0.3"\n---\n\n# Index\n', new Set());
      expect(versionOnly.warnings.map((warning: Diagnostic) => warning.code)).toEqual(["index.metadata.recommended"]);
      const complete = validate("index.md", '---\nokf_version: "0.3"\ntitle: T\ndescription: D.\n---\n\n# Index\n', new Set());
      expect(complete.warnings).toEqual([]);
      const subdirectory = validate("sub/index.md", "# Sub\n", new Set());
      expect(subdirectory.warnings).toEqual([]);
    }
  });

  it("turns path fields that resolve to concepts into labeled graph edges, in core and desktop", async () => {
    const graph = await core.graphSummary(FIXTURE);
    const pathEdges = graph.edges
      .filter((edge: { kind: string }) => edge.kind === "path-field")
      .map((edge: { source: string; target: string; field: string }) => `${edge.source} ${edge.field} ${edge.target}`)
      .sort();
    expect(pathEdges).toEqual([
      "document:old.md superseded_by document:replacement.md",
      "document:resourced.md attester.resource document:replacement.md",
      "document:resourced.md computation document:replacement.md",
      "document:resourced.md executor.resource document:replacement.md",
      "document:resourced.md resource document:replacement.md",
      "document:resourced.md sources[].resource document:replacement.md",
      "document:sub/old-relative.md superseded_by document:replacement.md",
      "document:nodep.md superseded_by document:replacement.md",
    ].sort());

    const files = await markdownFiles(FIXTURE);
    const documents = Object.fromEntries(await Promise.all(files.map(async (file) => [file, await readFile(path.join(FIXTURE, file), "utf8")] as const)));
    const desktop = buildDrawerGraph(treeFor(files), documents, { includeSystemFiles: true });
    const desktopEdges = desktop.edges
      .filter((edge) => edge.kind === "path-field")
      .map((edge) => `${edge.source} ${edge.field} ${edge.target}`)
      .sort();
    expect(desktopEdges).toEqual(pathEdges);
  });

  it("still emits every 0.1.21 error code at error severity (no check relaxed)", () => {
    const cases: Array<[string, string, string]> = [
      ["concept.md", "# No frontmatter\n", "frontmatter.missing"],
      ["concept.md", "---\ntitle: T\n---\n", "frontmatter.type.required"],
      ["concept.md", "---\ntype: [broken\n---\n", "parse"],
      ["sub/index.md", "---\ntitle: T\n---\n# Sub\n", "index.frontmatter"],
      ["log.md", "---\ntitle: T\n---\n# Log\n", "log.frontmatter"],
      ["log.md", "# Log\n\n## Yesterday\n", "log.date"],
      ["concept.md", "---\ntype: note\ngenerated: nope\n---\n", "frontmatter.generated.shape"],
      ["concept.md", "---\ntype: note\ngenerated: { by: nobody }\n---\n", "frontmatter.generated.by.required"],
      ["concept.md", "---\ntype: note\ngenerated: { by: \"process:x\", at: \"2026-06-20\" }\n---\n", "frontmatter.generated.at.shape"],
      ["concept.md", "---\ntype: note\nverified: [1]\n---\n", "frontmatter.verified.shape"],
      ["concept.md", "---\ntype: note\nverified: { by: \"team:x\", at: \"2026-06-20T00:00:00Z\" }\n---\n", "frontmatter.verified.by.required"],
      ["concept.md", "---\ntype: note\nverified: { by: \"process:x\" }\n---\n", "frontmatter.verified.at.required"],
      ["concept.md", "---\ntype: note\nsources: { resource: x }\n---\n", "frontmatter.sources.shape"],
      ["concept.md", "---\ntype: note\nsources: [{ title: x }]\n---\n", "frontmatter.sources.resource.required"],
      ["concept.md", "---\ntype: note\nsources: [{ resource: x, usage_count: -1 }]\n---\n", "frontmatter.sources.usage_count.shape"],
      ["concept.md", "---\ntype: note\nsources: [{ resource: x, last_modified: \"2026-05-30T00:00:00Z\" }]\n---\n", "frontmatter.sources.last_modified.shape"],
      ["concept.md", "---\ntype: note\nusage_window: { from: \"2026-06-01T00:00:00Z\", to: \"2026-06-30\" }\n---\n", "frontmatter.usage_window.shape"],
      ["concept.md", "---\ntype: note\nstatus: provisional\n---\n", "frontmatter.status.shape"],
      ["concept.md", "---\ntype: note\nstatus:\n---\n", "frontmatter.status.shape"],
      ["concept.md", "---\ntype: note\nstale_after: \"2026-09-23T00:00:00Z\"\n---\n", "frontmatter.stale_after.shape"],
    ];
    for (const [file, raw, code] of cases) {
      const coreErrors = core.validateOkfText(file, raw, new Set()).errors.map((diagnostic: Diagnostic) => diagnostic.code);
      expect(coreErrors, `core ${code}`).toContain(code);
      if (code === "parse") continue;
      const desktopErrors = validateOkfText(file, raw, new Set()).errors.map((diagnostic) => diagnostic.code);
      expect(desktopErrors, `desktop ${code}`).toContain(code);
    }
  });
});

async function markdownFiles(directory: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await markdownFiles(path.join(directory, entry.name), relative)));
    else if (entry.name.endsWith(".md")) files.push(relative);
  }
  return files.sort();
}

function treeFor(files: string[]): WorkspaceEntry {
  const root: WorkspaceEntry = { name: "lifecycle", path: "", kind: "folder", reserved: false, children: [] };
  for (const file of files) {
    const parts = file.split("/");
    let directory = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const folderPath = parts.slice(0, index + 1).join("/");
      let next = directory.children.find((child) => child.path === folderPath);
      if (!next) {
        next = { name: parts[index], path: folderPath, kind: "folder", reserved: false, children: [] };
        directory.children.push(next);
      }
      directory = next;
    }
    const name = parts.at(-1) ?? file;
    directory.children.push({ name, path: file, kind: "file", reserved: name === "index.md" || name === "log.md", children: [] });
  }
  return root;
}

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs so CLI/MCP can run without a TypeScript loader.
import * as core from "../../onyx-core/nodeRuntime.mjs";
import { defaultIndexContent, generateDirectoryIndexBlock, generateIndexBlock, indexPathForDirectory, indexableDirectoryPaths, updateManagedIndexContent, type IndexEntryMetadata } from "../indexManager";
import type { WorkspaceEntry } from "../types";

const tree: WorkspaceEntry = {
  name: "root",
  path: "",
  kind: "folder",
  reserved: false,
  children: [
    { name: "index.md", path: "index.md", kind: "file", reserved: true, children: [] },
    {
      name: "tables",
      path: "tables",
      kind: "folder",
      reserved: false,
      children: [
        { name: "index.md", path: "tables/index.md", kind: "file", reserved: true, children: [] },
        { name: "orders.md", path: "tables/orders.md", kind: "file", reserved: false, children: [] },
      ],
    },
    {
      name: "dist",
      path: "dist",
      kind: "folder",
      reserved: false,
      children: [{ name: "generated.md", path: "dist/generated.md", kind: "file", reserved: false, children: [] }],
    },
  ],
};

describe("index manager", () => {
  it("generates links for editable concept documents only", () => {
    const block = generateIndexBlock(tree);
    expect(block).toContain("[Orders](tables/orders.md)");
    expect(block).not.toContain("index.md");
  });

  it("replaces only the managed block", () => {
    const existing = "# Index\n\nKeep this prose.\n\n<!-- onyxwriter:index:start -->\nold\n<!-- onyxwriter:index:end -->\n\nKeep this too.\n";
    const next = updateManagedIndexContent(existing, generateIndexBlock(tree));
    expect(next).toContain("Keep this prose.");
    expect(next).toContain("Keep this too.");
    expect(next).toContain("[Orders](tables/orders.md)");
    expect(next).not.toContain("\nold\n");
  });

  it("generates directory-local index links", () => {
    expect(indexableDirectoryPaths(tree)).toEqual(["", "tables"]);
    expect(indexPathForDirectory("tables")).toBe("tables/index.md");
    const rootBlock = generateDirectoryIndexBlock(tree, "");
    const nestedBlock = generateDirectoryIndexBlock(tree, "tables");
    expect(rootBlock).toContain("[tables](tables/index.md)");
    expect(rootBlock).not.toContain("dist");
    expect(nestedBlock).toContain("[Orders](orders.md)");
  });

  it("keeps frontmatter root-only in default index content", () => {
    expect(defaultIndexContent(tree, "")).toContain('okf_version: "0.3"');
    expect(defaultIndexContent(tree, "tables")).not.toContain("okf_version");
  });

  // ROU-078-005: index writes stay out of dot directories, and entries carry frontmatter title and description.
  describe("OKF v0.3 index writes", () => {
    const roots: string[] = [];
    afterEach(async () => {
      await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
    });

    const ROOT_INDEX = '---\nokf_version: "0.3"\ntitle: Probe\ndescription: Probe bundle.\nx-probe-owner: keep-me\n---\n\n# Probe\n\nHand-written prose before the block.\n\n<!-- onyxwriter:index:start -->\nstale\n<!-- onyxwriter:index:end -->\n\nHand-written prose after the block.\n';

    async function probeBundle(): Promise<string> {
      const root = await mkdtemp(path.join(tmpdir(), "onyx-index-v03-"));
      roots.push(root);
      await writeFile(path.join(root, "index.md"), ROOT_INDEX, "utf8");
      await mkdir(path.join(root, "notes"), { recursive: true });
      await writeFile(path.join(root, "notes", "alpha.md"), "---\ntype: note\ntitle: Alpha [draft]\ndescription: The first\n  probe concept.\n---\n\n# Alpha\n", "utf8");
      await writeFile(path.join(root, "notes", "beta-two.md"), "---\ntype: note\n---\n\n# Beta\n", "utf8");
      await writeFile(path.join(root, "notes", "my spaced.md"), "---\ntype: note\ntitle: Spaced\ndescription: Has a space.\n---\n", "utf8");
      for (const dot of [".claude", ".documentation", ".recall"]) {
        await mkdir(path.join(root, dot), { recursive: true });
        await writeFile(path.join(root, dot, "notes.md"), "---\ntitle: no type here\n---\n", "utf8");
      }
      return root;
    }

    it("never writes an index into a dot-prefixed directory, on any surface", async () => {
      const root = await probeBundle();
      await core.refreshManagedIndexes(root, { actor: "process:test", caller: "test" });
      await core.createDocument(root, "notes/gamma.md", { type: "note", title: "Gamma", actor: "process:test", caller: "test" });
      for (const dot of [".claude", ".documentation", ".recall"]) {
        await expect(stat(path.join(root, dot, "index.md"))).rejects.toThrow();
      }
      const rootIndex = await readFile(path.join(root, "index.md"), "utf8");
      expect(rootIndex).not.toMatch(/\]\(\.(claude|documentation|recall)/);
      const desktopTree: WorkspaceEntry = {
        name: "probe", path: "", kind: "folder", reserved: false,
        children: [
          { name: ".claude", path: ".claude", kind: "folder", reserved: false, children: [{ name: "notes.md", path: ".claude/notes.md", kind: "file", reserved: false, children: [] }] },
          { name: "notes", path: "notes", kind: "folder", reserved: false, children: [] },
        ],
      };
      expect(indexableDirectoryPaths(desktopTree)).toEqual(["", "notes"]);
      expect(generateDirectoryIndexBlock(desktopTree, "")).not.toContain(".claude");
    });

    it("writes * entries with frontmatter title and description, identically in core and desktop", async () => {
      const root = await probeBundle();
      await core.refreshManagedIndexes(root, { actor: "process:test", caller: "test" });
      const notesIndex = await readFile(path.join(root, "notes", "index.md"), "utf8");
      expect(notesIndex).toContain("* [Alpha \\[draft\\]](alpha.md) - The first probe concept.");
      expect(notesIndex).toContain("* [Beta Two](beta-two.md)\n");
      expect(notesIndex).toContain("* [Spaced](my%20spaced.md) - Has a space.");
      const rootIndex = await readFile(path.join(root, "index.md"), "utf8");
      expect(rootIndex).toContain("* [notes](notes/index.md)");
      expect(rootIndex).not.toMatch(/^- \[/m);

      const desktopTree: WorkspaceEntry = {
        name: "probe", path: "", kind: "folder", reserved: false,
        children: [
          { name: "index.md", path: "index.md", kind: "file", reserved: true, children: [] },
          {
            name: "notes", path: "notes", kind: "folder", reserved: false,
            children: ["alpha.md", "beta-two.md", "index.md", "my spaced.md"].map((name) => ({ name, path: `notes/${name}`, kind: "file" as const, reserved: name === "index.md", children: [] })),
          },
        ],
      };
      const metadata: IndexEntryMetadata = new Map([
        ["notes/alpha.md", { title: "Alpha [draft]", description: "The first probe concept." }],
        ["notes/beta-two.md", {}],
        ["notes/my spaced.md", { title: "Spaced", description: "Has a space." }],
      ]);
      const desktopBlock = generateDirectoryIndexBlock(desktopTree, "notes", "Documents", metadata);
      const coreBlock = notesIndex.slice(notesIndex.indexOf("<!-- onyxwriter:index:start -->"), notesIndex.indexOf("<!-- onyxwriter:index:end -->") + "<!-- onyxwriter:index:end -->".length);
      expect(desktopBlock).toBe(coreBlock);
      expect(core.checkLinks(root)).resolves.toMatchObject({ ok: true });
    });

    it("keeps prose outside the markers and the root frontmatter byte-identical", async () => {
      const root = await probeBundle();
      await core.refreshManagedIndexes(root, { actor: "process:test", caller: "test" });
      const rootIndex = await readFile(path.join(root, "index.md"), "utf8");
      const before = ROOT_INDEX.slice(0, ROOT_INDEX.indexOf("<!-- onyxwriter:index:start -->"));
      const after = ROOT_INDEX.slice(ROOT_INDEX.indexOf("<!-- onyxwriter:index:end -->") + "<!-- onyxwriter:index:end -->".length);
      expect(rootIndex.startsWith(before)).toBe(true);
      expect(rootIndex.endsWith(after)).toBe(true);
      expect(rootIndex).not.toContain("\nstale\n");
    });

    it("leaves validation of dot-directory files unchanged (pending ruling)", async () => {
      const root = await probeBundle();
      const validation = await core.validateBundle(root);
      const dotErrors = validation.diagnostics.filter((diagnostic: { path: string; severity: string }) => diagnostic.path.startsWith(".") && diagnostic.severity === "error");
      expect(dotErrors.map((diagnostic: { path: string }) => diagnostic.path).sort()).toEqual([".claude/notes.md", ".documentation/notes.md", ".recall/notes.md"]);
    });

    it("does not refresh indexes on read-only operations", async () => {
      const root = await probeBundle();
      await core.bundleInfo(root);
      await core.validateBundle(root);
      await core.checkLinks(root);
      await core.graphSummary(root);
      await core.readDocument(root, "notes/alpha.md");
      expect(await readFile(path.join(root, "index.md"), "utf8")).toBe(ROOT_INDEX);
      await expect(stat(path.join(root, "notes", "index.md"))).rejects.toThrow();
    });
  });
});

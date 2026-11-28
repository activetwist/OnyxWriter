import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs so CLI/MCP can run without a TypeScript loader.
import * as core from "../src/lib/onyx-core/nodeRuntime.mjs";
// @ts-expect-error Storage runtimes are .mjs for the standalone sidecars.
import { initializeEncryptedFolder, readEncryptedDocument, writeEncryptedDocument } from "../src/lib/storage/encryptedFolder.mjs";
// @ts-expect-error Storage runtimes are .mjs for the standalone sidecars.
import { sealDirectoryBundle, updateSealedDocument } from "../src/lib/storage/sealedBundle.mjs";
import * as desktop from "../src/lib/okf/capabilities";

// ROU-078-002: read and author OKF 0.3 without silent upgrades.

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const CONCEPT = "---\ntype: note\ntitle: Probe\nstatus: draft\nresource: urn:keep\nx-test-extension: keep\n---\n\n# Probe\n";

describe("OKF version plumbing", () => {
  it("keeps the desktop and Node-core version constants identical", () => {
    expect([...core.OKF_READ_VERSIONS]).toEqual([...desktop.OKF_READ_VERSIONS]);
    expect(core.OKF_AUTHOR_VERSION).toBe(desktop.OKF_AUTHOR_VERSION);
    expect([...core.OKF_GOVERNED_VERSIONS]).toEqual([...desktop.OKF_GOVERNED_VERSIONS]);
    expect([...core.OKF_READ_VERSIONS]).toEqual(["0.1", "0.2", "0.3"]);
    expect(core.OKF_AUTHOR_VERSION).toBe("0.3");
  });

  it("resolves a declared 0.3 without the unknown-version warning", async () => {
    const root = await bundle("0.3");
    expect(core.declaredOkfVersion(await readFile(path.join(root, "index.md"), "utf8"))).toBe("0.3");
    expect(desktop.declaredOkfVersion('---\nokf_version: "0.3"\n---\n')).toBe("0.3");
    expect((await core.bundleInfo(root)).declaredOkfVersion).toBe("0.3");
    const validation = await core.validateBundle(root);
    expect(JSON.stringify(validation)).not.toContain("index.okf_version.unknown");
  });

  it.each(["0.2", "0.3"])("applies governed authoring to declared %s and never rewrites the declaration", async (version) => {
    const root = await bundle(version);
    const indexBefore = await readFile(path.join(root, "index.md"), "utf8");
    await core.createDocument(root, "probe.md", { contents: CONCEPT, actor: "process:probe", caller: "test", now: "2026-11-27T10:00:00Z" });
    const created = await core.readDocument(root, "probe.md");
    expect(created.frontmatter.generated).toMatchObject({ by: "process:probe" });

    // Body-only update keeps managed fields; full update with --unset is validated.
    await core.updateDocument(root, "probe.md", "# Probe\n\nBody only.\n", { actor: "process:probe-2", caller: "test", now: "2026-11-27T11:00:00Z" });
    const bodyOnly = await core.readDocument(root, "probe.md");
    expect(bodyOnly.frontmatter).toMatchObject({ status: "draft", resource: "urn:keep", "x-test-extension": "keep", generated: { by: "process:probe-2", at: "2026-11-27T11:00:00Z" } });
    await expect(core.updateDocument(root, "probe.md", "# Probe\n", { actor: "process:probe-3", caller: "test", unsetFields: ["not_a_managed_field"] })).rejects.toMatchObject({ code: expect.any(String) });

    const indexAfter = await readFile(path.join(root, "index.md"), "utf8");
    expect(core.declaredOkfVersion(indexAfter)).toBe(version);
    expect(indexAfter.split("\n").slice(0, 3)).toEqual(indexBefore.split("\n").slice(0, 3));
  });

  it.each([["0.1"], [undefined]])("leaves declared %s and undeclared bundles unstamped as before", async (version) => {
    const root = await bundle(version);
    await core.createDocument(root, "legacy.md", { contents: CONCEPT, actor: "process:probe", caller: "test" });
    const created = await core.readDocument(root, "legacy.md");
    expect(created.frontmatter.generated).toBeUndefined();
  });

  it("refuses and audits provenance-bearing writes into an unknown declared version", async () => {
    const root = await bundle("0.4");
    const validation = await core.validateBundle(root);
    expect(JSON.stringify(validation)).toContain("index.okf_version.unknown");
    await expect(core.createDocument(root, "future.md", { contents: CONCEPT, actor: "process:probe", caller: "test" })).rejects.toMatchObject({ code: "version_unsupported" });
    await expect(readFile(path.join(root, "future.md"), "utf8")).rejects.toThrow();
    const audit = (await readFile(path.join(root, core.AGENT_AUDIT_LOG), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(audit.at(-1)).toMatchObject({ actor: "process:probe", operation: "document.create", result: "error", code: "version_unsupported" });

    await writeFile(path.join(root, "existing.md"), CONCEPT, "utf8");
    await expect(core.updateDocument(root, "existing.md", "# Changed\n", { actor: "process:probe", caller: "test" })).rejects.toMatchObject({ code: "version_unsupported" });
    expect(await readFile(path.join(root, "existing.md"), "utf8")).toBe(CONCEPT);
  });

  it("declares the author version in new bundles created by the CLI and encrypted storage", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "onyx-v03-new-"));
    roots.push(root);
    const created = await cli(["doc", "create", "--root", root, "--path", "a.md", "--type", "note", "--title", "A", "--actor", "process:probe", "--json"]);
    expect(created.status).toBe(0);
    expect(core.declaredOkfVersion(await readFile(path.join(root, "index.md"), "utf8"))).toBe("0.3");
    expect((await core.readDocument(root, "a.md")).frontmatter.generated).toMatchObject({ by: "process:probe" });

    const encrypted = await mkdtemp(path.join(tmpdir(), "onyx-v03-enc-"));
    roots.push(encrypted);
    await initializeEncryptedFolder(encrypted, "correct horse battery staple", { name: "Probe" });
    const index = await readEncryptedDocument(encrypted, "correct horse battery staple", "index.md");
    expect(core.declaredOkfVersion(index.contents)).toBe("0.3");
    await writeEncryptedDocument(encrypted, "correct horse battery staple", "probe.md", CONCEPT, { actor: "process:probe" });
    const written = await readEncryptedDocument(encrypted, "correct horse battery staple", "probe.md");
    expect(written.contents).toContain("generated:");
  });

  it("refuses sealed-bundle writes into an unknown declared version", async () => {
    const source = await bundle("0.4");
    const target = path.join(await mkdtemp(path.join(tmpdir(), "onyx-v03-sealed-")), "probe.onyxsealed");
    roots.push(path.dirname(target));
    await sealDirectoryBundle(source, target, "correct horse battery staple");
    await expect(updateSealedDocument(target, "correct horse battery staple", "probe.md", CONCEPT, { actor: "process:probe" })).rejects.toMatchObject({ code: "version_unsupported" });
  });
});

async function bundle(version?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "onyx-v03-"));
  roots.push(root);
  const frontmatter = version ? `---\nokf_version: "${version}"\n---\n\n` : "";
  await writeFile(path.join(root, "index.md"), `${frontmatter}# Index\n`, "utf8");
  return root;
}

async function cli(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, ["bin/onyx.mjs", ...args], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => (stdout += chunk));
    proc.stderr.on("data", (chunk) => (stderr += chunk));
    proc.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

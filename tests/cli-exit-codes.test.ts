import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// ROU-078-001: verdict commands must be able to fail, so scripted verification can trust exit 0.

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const CLEAN_CONCEPT =
  "---\ntype: note\ntitle: Clean\ndescription: A complete concept.\nresource: https://example.com/clean\ntags: [test]\ngenerated: { by: \"process:test\", at: \"2026-11-27T00:00:00Z\" }\n---\n\n# Clean\n";

describe("verdict exit codes", () => {
  it("exits 0 for a passing validate and links check", async () => {
    const root = await bundle({ "clean.md": CLEAN_CONCEPT, "linker.md": CLEAN_CONCEPT.replace("# Clean\n", "# Linker\n\nSee [clean](clean.md).\n") });
    const validate = await cli(["bundle", "validate", "--root", root, "--json"]);
    expect(validate.status).toBe(0);
    expect(JSON.parse(validate.stdout).ok).toBe(true);
    const links = await cli(["links", "check", "--root", root, "--json"]);
    expect(links.status).toBe(0);
    expect(JSON.parse(links.stdout)).toMatchObject({ ok: true, broken: [] });
  });

  it("keeps exit 0 when validation has warnings only", async () => {
    const root = await bundle({ "bare.md": "---\ntype: note\n---\n\n# Bare\n" });
    const validate = await cli(["bundle", "validate", "--root", root, "--json"]);
    const payload = JSON.parse(validate.stdout);
    expect(payload.ok).toBe(true);
    expect(payload.diagnostics.some((diagnostic: { severity: string }) => diagnostic.severity === "warning")).toBe(true);
    expect(payload.diagnostics.some((diagnostic: { severity: string }) => diagnostic.severity === "error")).toBe(false);
    expect(validate.status).toBe(0);
  });

  it("exits 65 when validation reports an error, with an unchanged body", async () => {
    const root = await bundle({ "untyped.md": "---\ntitle: Untyped\n---\n\n# Untyped\n" });
    const json = await cli(["bundle", "validate", "--root", root, "--json"]);
    expect(json.status).toBe(65);
    const payload = JSON.parse(json.stdout);
    expect(payload.ok).toBe(false);
    expect(payload.diagnostics).toContainEqual(expect.objectContaining({ severity: "error", code: "frontmatter.type.required", path: "untyped.md" }));
    expect(json.stderr).toBe("");
    const plain = await cli(["bundle", "validate", "--root", root]);
    expect(plain.status).toBe(65);
    expect(plain.stdout).toBe(json.stdout);
  });

  it("exits 65 when links check finds a broken link, with an unchanged body", async () => {
    const root = await bundle({ "linker.md": CLEAN_CONCEPT.replace("# Clean\n", "# Linker\n\nSee [missing](missing.md).\n") });
    const json = await cli(["links", "check", "--root", root, "--json"]);
    expect(json.status).toBe(65);
    const payload = JSON.parse(json.stdout);
    expect(payload.ok).toBe(false);
    expect(payload.broken).toHaveLength(1);
    expect(payload.broken[0]).toMatchObject({ fromPath: "linker.md", href: "missing.md", broken: true });
    const plain = await cli(["links", "check", "--root", root]);
    expect(plain.status).toBe(65);
    expect(plain.stdout).toBe(json.stdout);
  });

  it("keeps existing codes for usage and unsafe-path errors", async () => {
    const usage = await cli(["bundle", "validate", "--json"]);
    expect(usage.status).toBe(64);
    expect(JSON.parse(usage.stderr)).toMatchObject({ ok: false, code: "usage" });
    const root = await bundle({});
    const unsafe = await cli(["doc", "read", "--root", root, "--path", "../outside.md", "--json"]);
    expect(unsafe.status).toBe(65);
    expect(JSON.parse(unsafe.stderr)).toMatchObject({ ok: false, code: "unsafe_path" });
  });

  it("does not apply verdict exit codes to non-verdict commands", async () => {
    const root = await bundle({ "untyped.md": "---\ntitle: Untyped\n---\n\n# Untyped\n" });
    const info = await cli(["bundle", "info", "--root", root, "--json"]);
    expect(info.status).toBe(0);
    const graph = await cli(["graph", "export", "--root", root, "--json"]);
    expect(graph.status).toBe(0);
  });
});

async function bundle(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "onyx-exit-"));
  roots.push(root);
  await writeFile(path.join(root, "index.md"), "---\nokf_version: \"0.2\"\n---\n\n# Index\n", "utf8");
  for (const [relativePath, contents] of Object.entries(files)) await writeFile(path.join(root, relativePath), contents, "utf8");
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

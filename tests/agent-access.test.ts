import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs so CLI/MCP can run without a TypeScript loader.
import { bundleInfo, checkLinks, createDocument, deletePath, movePath, OnyxCoreError, readDocument, refreshManagedIndexes, updateDocument, validateBundle } from "../src/lib/onyx-core/nodeRuntime.mjs";
// @ts-expect-error Version metadata is shared by the source and compiled agent entrypoints.
import { ONYX_VERSION } from "../src/lib/onyx-core/version.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("governed Onyx agent access", () => {
  it("creates, validates, updates, moves, repairs links, and refreshes indexes", async () => {
    const root = await tempBundle();
    await createDocument(root, "alpha.md", { title: "Alpha", type: "note", caller: "test" });
    await createDocument(root, "beta.md", {
      title: "Beta",
      type: "note",
      contents: "---\ntype: note\ntitle: Beta\n---\n\n# Beta\n\nSee [Alpha](alpha.md).\n",
      caller: "test",
    });

    const validation = await validateBundle(root);
    expect(validation.ok).toBe(true);

    const alpha = await readDocument(root, "alpha.md");
    await expect(updateDocument(root, "alpha.md", "# Broken stale write\n", { expectedHash: "bad", caller: "test" })).rejects.toMatchObject({
      code: "conflict",
    } satisfies Partial<OnyxCoreError>);
    await updateDocument(root, "alpha.md", "# Alpha\n\nUpdated.\n", { expectedHash: alpha.hash, caller: "test" });

    await movePath(root, "alpha.md", "notes/alpha.md", { caller: "test" });

    const beta = await readFile(path.join(root, "beta.md"), "utf8");
    expect(beta).toContain("[Alpha](notes/alpha.md)");
    const links = await checkLinks(root);
    expect(links.ok).toBe(true);

    await refreshManagedIndexes(root, { caller: "test" });
    const index = await readFile(path.join(root, "index.md"), "utf8");
    expect(index).toContain("<!-- onyxwriter:index:start -->");
    expect(index).toContain("notes/index.md");
  });

  it("exposes deterministic JSON through the CLI", async () => {
    const root = await tempBundle();
    const result = await runNode(["bin/onyx.mjs", "doc", "create", "--root", root, "--path", "notes/cli.md", "--title", "CLI", "--type", "note", "--json"]);
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.ok).toBe(true);

    const validate = await runNode(["bin/onyx.mjs", "bundle", "validate", "--root", root, "--json"]);
    expect(validate.status).toBe(0);
    expect(JSON.parse(validate.stdout).ok).toBe(true);
  });

  it("reports the application version through the CLI", async () => {
    const result = await runNode(["bin/onyx.mjs", "--version"]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(ONYX_VERSION);
  });

  it("reports a stable machine application version and OKF surface matrix", async () => {
    const result = await runNode(["bin/onyx.mjs", "version", "--json"]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: true,
      application: { name: "Onyx Writer", version: "0.1.18" },
      okf: { reads: ["0.1", "0.2"], authors: "0.2", preservesUnknownFrontmatter: true, explicitActorRequired: true },
    });
  });

  it("reports the bundle's declared OKF version instead of synthesizing one", async () => {
    const root = await tempBundle();
    expect((await bundleInfo(root)).declaredOkfVersion).toBe("0.1");
    await writeFile(path.join(root, "index.md"), "# Undeclared\n", "utf8");
    expect((await bundleInfo(root)).declaredOkfVersion).toBe("undeclared");
    await writeFile(path.join(root, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n', "utf8");
    expect((await bundleInfo(root)).declaredOkfVersion).toBe("0.2");
  });

  it("requires explicit actor-aware v0.2 creates and updates without upgrading legacy bundles", async () => {
    const root = await tempBundle("0.2");
    await expect(createDocument(root, "anonymous.md", { type: "Reference" })).rejects.toMatchObject({ code: "actor_required" });
    await createDocument(root, "authored.md", {
      type: "Reference",
      title: "Authored",
      actor: "human:test",
      resource: "urn:test:authored",
      tags: ["test"],
      verified: { by: "process:review", at: "2026-08-07T20:00:00Z" },
      sources: [{ resource: "https://example.com/source", id: "source" }],
      usageWindow: { from: "2026-08-01", to: "2026-08-07" },
      status: "draft",
      staleAfter: "2027-01-01",
      now: "2026-08-07T19:00:00Z",
    });
    const first = await readDocument(root, "authored.md");
    expect(first.contents).toContain("generated:");
    expect(first.contents).toContain("human:test");
    expect(first.contents).toContain("sources:");
    await updateDocument(root, "authored.md", "# Body only\n", { actor: "process:updater", now: "2026-08-07T21:00:00Z" });
    const updated = await readDocument(root, "authored.md");
    expect(updated.contents).toContain("process:updater");
    expect(updated.contents).toContain("urn:test:authored");

    const legacy = await tempBundle("0.1");
    await createDocument(legacy, "legacy.md", { type: "Reference", contents: "---\ntype: Reference\ntimestamp: 2026-01-01T00:00:00Z\n---\n\n# Legacy\n" });
    expect((await readDocument(legacy, "legacy.md")).contents).not.toContain("generated:");
  });

  it("distinguishes missing actors from malformed actors without writing documents", async () => {
    const root = await tempBundle("0.2");
    const requiredMessage = "An explicit OKF actor is required for v0.2 authoring.";
    const invalidActors = ["Claude-Project-Manager", "alex", "human:", "agent/", "human: alex", " process:x", "process:x ", "a:b:c"];

    await expect(createDocument(root, "missing.md", { type: "Reference" })).rejects.toMatchObject({
      code: "actor_required",
      message: requiredMessage,
      details: { path: "missing.md" },
    });
    await expect(access(path.join(root, "missing.md"))).rejects.toThrow();

    for (const actor of invalidActors) {
      await expect(createDocument(root, "invalid.md", { type: "Reference", actor })).rejects.toMatchObject({
        code: "actor_invalid",
        message: `Actor ${JSON.stringify(actor)} is not valid. Use human:<name>, process:<name>, or <tool>/<version>.`,
        details: { path: "invalid.md", actor },
      });
      await expect(access(path.join(root, "invalid.md"))).rejects.toThrow();
    }

    await createDocument(root, "authored.md", { type: "Reference", actor: "human:test" });
    const before = await readDocument(root, "authored.md");
    await expect(updateDocument(root, "authored.md", "# Must not write\n", { actor: "process: invalid" })).rejects.toMatchObject({
      code: "actor_invalid",
      details: { path: "authored.md", actor: "process: invalid" },
    });
    expect((await readDocument(root, "authored.md")).contents).toBe(before.contents);

    const cliMissing = await runNode(["bin/onyx.mjs", "doc", "create", "--root", root, "--path", "cli-missing.md", "--type", "Reference", "--json"]);
    expect(cliMissing.status).toBe(1);
    expect(JSON.parse(cliMissing.stderr)).toMatchObject({ ok: false, code: "actor_required", message: requiredMessage, details: { path: "cli-missing.md" } });
    await expect(access(path.join(root, "cli-missing.md"))).rejects.toThrow();

    const cliActor = "Claude-Project-Manager";
    const cliInvalid = await runNode(["bin/onyx.mjs", "doc", "create", "--root", root, "--path", "cli-invalid.md", "--type", "Reference", "--actor", cliActor, "--json"]);
    expect(cliInvalid.status).toBe(1);
    expect(JSON.parse(cliInvalid.stderr)).toMatchObject({
      ok: false,
      code: "actor_invalid",
      message: `Actor ${JSON.stringify(cliActor)} is not valid. Use human:<name>, process:<name>, or <tool>/<version>.`,
      details: { path: "cli-invalid.md", actor: cliActor },
    });
    await expect(access(path.join(root, "cli-invalid.md"))).rejects.toThrow();
  });

  it("returns explicit reserved delete errors without removing the file", async () => {
    const root = await tempBundle();
    await expect(deletePath(root, "index.md", { caller: "test" })).rejects.toMatchObject({ code: "reserved" });
    await expect(access(path.join(root, "index.md"))).resolves.toBeUndefined();
    const cli = await runNode(["bin/onyx.mjs", "doc", "delete", "--root", root, "--path", "index.md", "--json"]);
    expect(cli.status).toBe(65);
    expect(JSON.parse(cli.stderr)).toMatchObject({ ok: false, code: "reserved" });
  });

  it("serves MCP stdio tool calls without opening a server", async () => {
    const root = await tempBundle();
    const proc = spawn(process.execPath, ["src/mcp/onyx-mcp.mjs", "--root", root], {
      cwd: process.cwd(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses: unknown[] = [];
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      for (const line of chunk.split("\n").filter(Boolean)) responses.push(JSON.parse(line));
    });

    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "mcp.md", type: "note", title: "MCP" } } })}\n`);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "onyx.bundle.validate", arguments: {} } })}\n`);

    await waitFor(() => responses.length >= 3);
    proc.kill();

    expect(responses).toHaveLength(3);
    expect((responses[0] as { result?: { serverInfo?: { version?: string } } }).result?.serverInfo?.version).toBe(ONYX_VERSION);
    expect((responses[0] as { result?: { capabilities?: { okf?: { authors?: string } } } }).result?.capabilities?.okf?.authors).toBe("0.2");
    const createPayload = parseMcpText(responses[1]);
    const validatePayload = parseMcpText(responses[2]);
    expect(JSON.stringify(createPayload)).toContain("mcp.md");
    expect(validatePayload.ok).toBe(true);
  });
});

async function tempBundle(version = "0.1"): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "onyx-agent-"));
  roots.push(root);
  await writeFile(path.join(root, "index.md"), `---\nokf_version: "${version}"\n---\n\n# Index\n`, "utf8");
  return root;
}

async function runNode(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, args, { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => (stdout += chunk));
    proc.stderr.on("data", (chunk) => (stderr += chunk));
    proc.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > 3000) throw new Error("Timed out waiting for MCP response.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function parseMcpText(response: unknown): Record<string, unknown> {
  const result = (response as { result?: { content?: Array<{ text?: string }> } }).result;
  return JSON.parse(result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

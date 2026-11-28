import { spawn } from "node:child_process";
import { access, appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs so CLI/MCP can run without a TypeScript loader.
import { bundleInfo, checkLinks, createDocument, deletePath, importAsset, movePath, OnyxCoreError, readDocument, refreshManagedIndexes, renamePath, updateDocument, validateBundle } from "../src/lib/onyx-core/nodeRuntime.mjs";
// @ts-expect-error Version metadata is shared by the source and compiled agent entrypoints.
import { ONYX_VERSION } from "../src/lib/onyx-core/version.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("governed Onyx agent access", () => {
  it("creates, validates, updates, moves, repairs links, and refreshes indexes", async () => {
    const root = await tempBundle();
    await createDocument(root, "alpha.md", { title: "Alpha", type: "note", actor: "process:test", caller: "test" });
    await createDocument(root, "beta.md", {
      title: "Beta",
      type: "note",
      contents: "---\ntype: note\ntitle: Beta\n---\n\n# Beta\n\nSee [Alpha](alpha.md).\n",
      actor: "process:test",
      caller: "test",
    });

    const validation = await validateBundle(root);
    expect(validation.ok).toBe(true);

    const alpha = await readDocument(root, "alpha.md");
    await expect(updateDocument(root, "alpha.md", "# Broken stale write\n", { actor: "process:test", expectedHash: "bad", caller: "test" })).rejects.toMatchObject({
      code: "conflict",
    } satisfies Partial<OnyxCoreError>);
    await updateDocument(root, "alpha.md", "# Alpha\n\nUpdated.\n", { actor: "process:test", expectedHash: alpha.hash, caller: "test" });

    await movePath(root, "alpha.md", "notes/alpha.md", { actor: "process:test", caller: "test" });

    const beta = await readFile(path.join(root, "beta.md"), "utf8");
    expect(beta).toContain("[Alpha](notes/alpha.md)");
    const links = await checkLinks(root);
    expect(links.ok).toBe(true);

    await refreshManagedIndexes(root, { actor: "process:test", caller: "test" });
    const index = await readFile(path.join(root, "index.md"), "utf8");
    expect(index).toContain("<!-- onyxwriter:index:start -->");
    expect(index).toContain("notes/index.md");
  });

  it("exposes deterministic JSON through the CLI", async () => {
    const root = await tempBundle();
    const result = await runNode(["bin/onyx.mjs", "doc", "create", "--root", root, "--path", "notes/cli.md", "--title", "CLI", "--type", "note", "--actor", "process:test", "--json"]);
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.ok).toBe(true);

    const validate = await runNode(["bin/onyx.mjs", "bundle", "validate", "--root", root, "--json"]);
    expect(validate.status).toBe(0);
    expect(JSON.parse(validate.stdout).ok).toBe(true);
  });

  it("carries actor identity through every standard mutation family", async () => {
    const root = await tempBundle();
    const actor = "process:mutation-test";
    await createDocument(root, "a.md", { actor, caller: "test", title: "A" });
    await movePath(root, "a.md", "notes/a.md", { actor, caller: "test" });
    await renamePath(root, "notes/a.md", "renamed.md", { actor, caller: "test" });
    const source = path.join(root, ".source.svg");
    await writeFile(source, '<svg xmlns="http://www.w3.org/2000/svg"/>', "utf8");
    await importAsset(root, source, { actor, caller: "test" });
    await refreshManagedIndexes(root, { actor, caller: "test" });
    await expect(renamePath(root, "notes/renamed.md", "bad/name.md", { actor, caller: "test" })).rejects.toMatchObject({ code: "unsafe_path" });
    await deletePath(root, "notes/renamed.md", { actor, caller: "test" });

    const records = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line));
    for (const operation of ["document.create", "path.move", "path.rename", "asset.import", "path.delete"]) {
      expect(records.find((record) => record.operation === operation)).toMatchObject({ actor, caller: "test", result: "ok" });
    }
    expect(records.filter((record) => record.operation === "index.refresh").every((record) => record.actor === actor)).toBe(true);
    expect(records.find((record) => record.operation === "path.rename" && record.result === "error")).toMatchObject({
      actor,
      caller: "test",
      code: "unsafe_path",
      reason: "The requested path was outside the governed boundary.",
    });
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
      application: { name: "Onyx Writer", version: "0.1.22" },
      okf: { reads: ["0.1", "0.2", "0.3"], authors: "0.3", preservesUnknownFrontmatter: true, explicitActorRequired: true },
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

  it("preserves, overrides, clears, audits, and reads managed frontmatter through the CLI", async () => {
    const root = await tempBundle("0.2");
    const probeA = "---\ntype: Reference\ntitle: Probe A\ndescription: Resource and tags\n---\n\n# Probe A\n";
    const probeB = "---\ntype: Reference\ntitle: Probe B\ndescription: Provenance and trust\nstatus: stable\n---\n\n# Probe B\n";
    const probeAFile = path.join(root, ".probe-a-input.txt");
    const probeBFile = path.join(root, ".probe-b-input.txt");
    await writeFile(probeAFile, probeA, "utf8");
    await writeFile(probeBFile, probeB, "utf8");

    const createA = await runNode([
      "bin/onyx.mjs", "doc", "create", "--root", root, "--path", "probe-a.md", "--content-file", probeAFile,
      "--actor", "human:author", "--resource", "atcg:probe/field-survival", "--tags-json", '["alpha","beta"]', "--json",
    ]);
    expect(createA.status).toBe(0);
    const updateA = await runNode([
      "bin/onyx.mjs", "doc", "update", "--root", root, "--path", "probe-a.md", "--content-file", probeAFile,
      "--actor", "process:cli-update", "--json",
    ]);
    expect(updateA.status).toBe(0);
    const readA = JSON.parse((await runNode(["bin/onyx.mjs", "doc", "read", "--root", root, "--path", "probe-a.md", "--json"])).stdout);
    expect(readA.frontmatter).toMatchObject({
      resource: "atcg:probe/field-survival",
      tags: ["alpha", "beta"],
      generated: { by: "process:cli-update" },
    });

    const verified = '[{"by":"human:stanton","at":"2026-08-10T12:00:00Z"}]';
    const sources = '[{"resource":"https://example.com/source","title":"A source"}]';
    expect((await runNode([
      "bin/onyx.mjs", "doc", "create", "--root", root, "--path", "probe-b.md", "--content-file", probeBFile,
      "--actor", "human:author", "--verified-json", verified, "--sources-json", sources,
      "--usage-window-json", '{"from":"2026-01-01","to":"2026-12-31"}', "--stale-after", "2027-01-01", "--json",
    ])).status).toBe(0);
    expect((await runNode([
      "bin/onyx.mjs", "doc", "update", "--root", root, "--path", "probe-b.md", "--content-file", probeBFile,
      "--actor", "process:cli-update", "--json",
    ])).status).toBe(0);
    const readB = JSON.parse((await runNode(["bin/onyx.mjs", "doc", "read", "--root", root, "--path", "probe-b.md", "--json"])).stdout);
    expect(readB.frontmatter).toMatchObject({
      verified: [{ by: "human:stanton", at: "2026-08-10T12:00:00Z" }],
      sources: [{ resource: "https://example.com/source", title: "A source" }],
      status: "stable",
      usage_window: { from: "2026-01-01", to: "2026-12-31" },
      stale_after: "2027-01-01",
      generated: { by: "process:cli-update" },
    });

    expect((await runNode([
      "bin/onyx.mjs", "doc", "update", "--root", root, "--path", "probe-a.md", "--content-file", probeAFile,
      "--actor", "process:cli-update", "--tags-json", '["override"]', "--json",
    ])).status).toBe(0);
    const clear = await runNode([
      "bin/onyx.mjs", "doc", "update", "--root", root, "--path", "probe-a.md", "--content-file", probeAFile,
      "--actor", "process:cli-update", "--unset", "tags", "--unset=resource", "--json",
    ]);
    expect(clear.status).toBe(0);
    expect(JSON.parse(clear.stdout).document.frontmatter).not.toHaveProperty("resource");
    expect(JSON.parse(clear.stdout).document.frontmatter).not.toHaveProperty("tags");
    const clearRecord = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line))
      .filter((record: { operation?: string }) => record.operation === "document.update")
      .at(-1);
    expect(clearRecord.removedFields).toEqual(["resource", "tags"]);

    const beforeInvalidDocument = await readFile(path.join(root, "probe-a.md"), "utf8");
    const beforeInvalidAuditCount = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8")).trim().split("\n").length;
    const invalidClears = [
      ["--unset", "generated"],
      ["--unset", "unknown"],
      ["--unset", "tags", "--unset", "tags"],
      ["--unset", "tags", "--tags-json", '["overlap"]'],
    ];
    for (const [index, invalidArgs] of invalidClears.entries()) {
      const invalid = await runNode([
        "bin/onyx.mjs", "doc", "update", "--root", root, "--path", "probe-a.md", "--content-file", probeAFile,
        "--actor", "process:cli-update", ...invalidArgs, "--json",
      ]);
      expect(invalid.status).toBe(1);
      expect(JSON.parse(invalid.stderr)).toMatchObject({ ok: false, code: "metadata_invalid" });
      expect(await readFile(path.join(root, "probe-a.md"), "utf8")).toBe(beforeInvalidDocument);
      const records = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
      expect(records).toHaveLength(beforeInvalidAuditCount + index + 1);
      expect(records.at(-1)).toMatchObject({ actor: "process:cli-update", caller: "cli", result: "error", code: "metadata_invalid" });
    }

    await writeFile(path.join(root, "malformed.md"), "---\ntype: [broken\n---\n\n# Broken\n", "utf8");
    const malformed = await runNode(["bin/onyx.mjs", "doc", "read", "--root", root, "--path", "malformed.md", "--json"]);
    expect(malformed.status).toBe(0);
    expect(JSON.parse(malformed.stdout)).toMatchObject({
      contents: expect.any(String),
      frontmatter: null,
      frontmatterError: { code: "parse", message: expect.any(String) },
    });

    const help = await runNode(["bin/onyx.mjs", "help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("--unset FIELD");
    for (const field of ["resource", "tags", "verified", "sources", "usage_window", "status", "stale_after"]) {
      expect(help.stdout).toContain(field);
    }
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
    await createDocument(legacy, "legacy.md", { type: "Reference", actor: "process:test", contents: "---\ntype: Reference\ntimestamp: 2026-01-01T00:00:00Z\n---\n\n# Legacy\n" });
    expect((await readDocument(legacy, "legacy.md")).contents).not.toContain("generated:");
  });

  it("distinguishes missing actors from malformed actors without writing documents", async () => {
    const root = await tempBundle("0.2");
    const requiredMessage = "An explicit actor is required for governed writes.";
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
    await expect(deletePath(root, "index.md", { actor: "process:test", caller: "test" })).rejects.toMatchObject({ code: "reserved" });
    await expect(access(path.join(root, "index.md"))).resolves.toBeUndefined();
    const cli = await runNode(["bin/onyx.mjs", "doc", "delete", "--root", root, "--path", "index.md", "--actor", "process:test", "--json"]);
    expect(cli.status).toBe(65);
    expect(JSON.parse(cli.stderr)).toMatchObject({ ok: false, code: "reserved" });
  });

  it("marks failed MCP verdicts as tool errors with the full verdict body", async () => {
    const root = await tempBundle("0.2");
    await writeFile(path.join(root, "clean.md"), "---\ntype: note\ntitle: Clean\n---\n\n# Clean\n", "utf8");
    const passing = await runMcp(root, [
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "onyx.bundle.validate", arguments: {} } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "onyx.links.check", arguments: {} } },
    ]);
    for (const response of passing) {
      expect((response as { result: { isError?: boolean } }).result.isError).toBeUndefined();
      expect(parseMcpText(response).ok).toBe(true);
    }

    await writeFile(path.join(root, "untyped.md"), "---\ntitle: Untyped\n---\n\nSee [missing](missing.md).\n", "utf8");
    const failing = await runMcp(root, [
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "onyx.bundle.validate", arguments: {} } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "onyx.links.check", arguments: {} } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "onyx.bundle.info", arguments: {} } },
    ]);
    const byId = new Map(failing.map((response) => [(response as { id: number }).id, response]));
    const validate = byId.get(3) as { result: { isError?: boolean } };
    expect(validate.result.isError).toBe(true);
    expect(parseMcpText(validate)).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "frontmatter.type.required" })]) });
    const links = byId.get(4) as { result: { isError?: boolean } };
    expect(links.result.isError).toBe(true);
    expect(parseMcpText(links)).toMatchObject({ ok: false, broken: [expect.objectContaining({ href: "missing.md" })] });
    expect((byId.get(5) as { result: { isError?: boolean } }).result.isError).toBeUndefined();
  });

  it("returns identical change navigation JSON through CLI and MCP with interoperable cursors", async () => {
    const root = await tempBundle();
    await writeFile(path.join(root, "target.md"), "---\ntype: note\ntitle: Target\n---\n\n# Target\n", "utf8");
    await writeFile(path.join(root, "ref.md"), "---\ntype: note\ntitle: Ref\n---\n\n# Ref\n\nSee [Target](target.md).\n", "utf8");
    await writeFile(path.join(root, ".onyx-agent-audit.jsonl"), [
      { timestamp: "2026-08-19T10:00:00.000Z", caller: "core", operation: "index.refresh", path: "", result: "ok" },
      { timestamp: "2026-08-19T10:00:00.000Z", caller: "cli", operation: "document.update", path: "target.md", result: "ok" },
      { timestamp: "2026-08-19T10:00:01.000Z", caller: "mcp", operation: "path.move", path: "old.md", targetPath: "target.md", result: "ok" },
      { timestamp: "2026-08-19T10:00:02.000Z", caller: "cli", operation: "path.delete", path: "deleted.md", result: "ok" },
    ].map((record) => JSON.stringify(record)).join("\n") + "\n", "utf8");
    const since = "2026-08-19T09:00:00Z";

    const cliChanges = JSON.parse((await runNode(["bin/onyx.mjs", "changes", "--root", root, "--since", since, "--json"])).stdout);
    const cliImpact = JSON.parse((await runNode(["bin/onyx.mjs", "impact", "--root", root, "--since", since, "--json"])).stdout);
    const responses = await runMcp(root, [
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "onyx.changes", arguments: { since } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "onyx.impact", arguments: { since } } },
    ]);
    const listed = (responses[0] as { result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> } }).result.tools;
    expect(listed).toHaveLength(15);
    for (const name of ["onyx.changes", "onyx.impact"]) {
      expect(listed.find((tool) => tool.name === name)?.inputSchema).toMatchObject({
        required: ["since"],
        additionalProperties: false,
        properties: { since: { type: "string" } },
      });
    }
    for (const name of ["onyx.document.create", "onyx.document.update", "onyx.document.move", "onyx.document.rename", "onyx.document.delete", "onyx.asset.import", "onyx.index.refresh"]) {
      expect(listed.find((tool) => tool.name === name)?.inputSchema.required).toContain("actor");
    }
    expect(parseMcpText(responses[1])).toEqual(cliChanges);
    expect(parseMcpText(responses[2])).toEqual(cliImpact);
    expect(cliChanges.counts).toEqual({ total: 4, substantive: 3, maintenance: 1 });
    expect(cliImpact.changes.find((change: { operation: string }) => change.operation === "path.move").inbound).toEqual([
      expect.objectContaining({ sourcePath: "ref.md", matchedPath: "target.md", relation: "references" }),
    ]);

    await appendFile(path.join(root, ".onyx-agent-audit.jsonl"), `${JSON.stringify({
      timestamp: "2026-08-19T10:00:03.000Z", caller: "mcp", operation: "document.update", path: "target.md", result: "ok",
    })}\n`, "utf8");
    const nextCli = JSON.parse((await runNode(["bin/onyx.mjs", "changes", "--root", root, "--since", cliChanges.nextCursor, "--json"])).stdout);
    const nextMcp = await runMcp(root, [
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "onyx.changes", arguments: { since: cliChanges.nextCursor } } },
    ]);
    expect(parseMcpText(nextMcp[0])).toEqual(nextCli);
    expect(nextCli.changes.map((change: { operation: string }) => change.operation)).toEqual(["document.update"]);
  });

  it("requires --since and reports typed invalid change-navigation input", async () => {
    const root = await tempBundle();
    const missing = await runNode(["bin/onyx.mjs", "changes", "--root", root, "--json"]);
    expect(missing.status).toBe(64);
    expect(JSON.parse(missing.stderr)).toMatchObject({ code: "usage" });
    const invalid = await runNode(["bin/onyx.mjs", "impact", "--root", root, "--since", "not-a-date", "--json"]);
    expect(invalid.status).toBe(1);
    expect(JSON.parse(invalid.stderr)).toMatchObject({ code: "since_invalid" });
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
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "mcp.md", type: "note", title: "MCP", actor: "process:test" } } })}\n`);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "onyx.bundle.validate", arguments: {} } })}\n`);

    await waitFor(() => responses.length >= 3);
    proc.kill();

    expect(responses).toHaveLength(3);
    expect((responses[0] as { result?: { serverInfo?: { version?: string } } }).result?.serverInfo?.version).toBe(ONYX_VERSION);
    expect((responses[0] as { result?: { capabilities?: { okf?: { authors?: string } } } }).result?.capabilities?.okf?.authors).toBe("0.3");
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

async function runMcp(root: string, requests: unknown[]): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["src/mcp/onyx-mcp.mjs", "--root", root], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    const responses: unknown[] = [];
    let stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      for (const line of String(chunk).split("\n").filter(Boolean)) responses.push(JSON.parse(line));
      if (responses.length === requests.length) {
        proc.kill();
        resolve(responses);
      }
    });
    proc.stderr.on("data", (chunk) => (stderr += String(chunk)));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (responses.length < requests.length) reject(new Error(`MCP closed ${code}: ${stderr}`));
    });
    proc.stdin.end(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
  });
}

function parseMcpText(response: unknown): Record<string, unknown> {
  const result = (response as { result?: { content?: Array<{ text?: string }> } }).result;
  return JSON.parse(result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

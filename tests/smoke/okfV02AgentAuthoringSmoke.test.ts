import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe("standalone OKF v0.2 agent authoring smoke", () => {
  it("preserves and explicitly clears managed frontmatter through the complete MCP surface", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "onyx-v02-agent-"));
    roots.push(root);
    await writeFile(path.join(root, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n');
    await writeFile(path.join(root, "malformed.md"), "---\ntype: [broken\n---\n\n# Broken\n");
    const probeA = "---\ntype: Reference\ntitle: Probe A\ndescription: Resource and tags\n---\n\n# Probe A\n";
    const probeB = "---\ntype: Reference\ntitle: Probe B\ndescription: Provenance and trust\nstatus: stable\n---\n\n# Probe B\n";
    const responses = await mcp(root, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "anonymous.md", type: "Reference" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "invalid.md", type: "Reference", actor: "Claude-Project-Manager" } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "probe-a.md", contents: probeA, actor: "human:author", resource: "atcg:probe/field-survival", tags: ["alpha", "beta"] } } },
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-a.md", contents: probeA, actor: "process:mcp-update" } } },
      { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "onyx.document.read", arguments: { path: "probe-a.md" } } },
      { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "probe-b.md", contents: probeB, actor: "human:author", verified: [{ by: "human:stanton", at: "2026-08-10T12:00:00Z" }], sources: [{ resource: "https://example.com/source", title: "A source" }], usageWindow: { from: "2026-01-01", to: "2026-12-31" }, staleAfter: "2027-01-01" } } },
      { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-b.md", contents: probeB, actor: "process:mcp-update" } } },
      { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "onyx.document.read", arguments: { path: "probe-b.md" } } },
      { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-a.md", contents: probeA, actor: "process:mcp-update", tags: ["override"] } } },
      { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-a.md", contents: probeA, actor: "process:mcp-update", unset: ["tags", "resource"] } } },
      { jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "onyx.document.read", arguments: { path: "probe-a.md" } } },
      { jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-a.md", contents: probeA, actor: "process:mcp-update", unset: ["generated"] } } },
      { jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-a.md", contents: probeA, actor: "process:mcp-update", unset: ["unknown"] } } },
      { jsonrpc: "2.0", id: 16, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-a.md", contents: probeA, actor: "process:mcp-update", unset: ["tags", "tags"] } } },
      { jsonrpc: "2.0", id: 17, method: "tools/call", params: { name: "onyx.document.update", arguments: { path: "probe-a.md", contents: probeA, actor: "process:mcp-update", unset: ["tags"], tags: ["overlap"] } } },
      { jsonrpc: "2.0", id: 18, method: "tools/call", params: { name: "onyx.document.read", arguments: { path: "malformed.md" } } },
      { jsonrpc: "2.0", id: 19, method: "resources/read", params: { uri: "onyx://document/probe-a.md" } },
      { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "onyx.document.delete", arguments: { path: "index.md", actor: "process:mcp-update" } } },
    ]);
    expect(responses[0].result.serverInfo.version).toBe("0.1.22");
    expect(responses[0].result.capabilities.okf).toMatchObject({ reads: ["0.1", "0.2", "0.3"], authors: "0.3" });
    const tools = responses[1].result.tools as Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>;
    const create = tools.find((tool) => tool.name === "onyx.document.create");
    const update = tools.find((tool) => tool.name === "onyx.document.update");
    expect(tools).toHaveLength(15);
    expect(tools.find((tool) => tool.name === "onyx.changes")?.inputSchema).toMatchObject({ required: ["since"], additionalProperties: false });
    expect(tools.find((tool) => tool.name === "onyx.impact")?.inputSchema).toMatchObject({ required: ["since"], additionalProperties: false });
    expect(create?.inputSchema.properties).toEqual(expect.objectContaining({ actor: expect.anything(), generated: expect.anything(), verified: expect.anything(), sources: expect.anything(), usageWindow: expect.anything(), status: expect.anything(), staleAfter: expect.anything() }));
    expect(update?.inputSchema.properties.unset).toMatchObject({
      type: "array",
      uniqueItems: true,
      items: { enum: ["resource", "tags", "verified", "sources", "usage_window", "status", "stale_after"] },
    });
    expect(tools.some((tool) => /migrat/i.test(tool.name))).toBe(false);
    expect(responses[2].error.data.code).toBe("actor_required");
    expect(responses[2].error.message).toBe("An explicit actor is required for governed writes.");
    expect(responses[3].error).toMatchObject({
      code: -32000,
      message: 'Actor "Claude-Project-Manager" is not valid. Use human:<name>, process:<name>, or <tool>/<version>.',
      data: { code: "actor_invalid", path: "invalid.md", actor: "Claude-Project-Manager" },
    });
    const readA = mcpText(responses[6]);
    expect(readA.frontmatter).toMatchObject({
      resource: "atcg:probe/field-survival",
      tags: ["alpha", "beta"],
      generated: { by: "process:mcp-update" },
    });
    const readB = mcpText(responses[9]);
    expect(readB.frontmatter).toMatchObject({
      verified: [{ by: "human:stanton", at: "2026-08-10T12:00:00Z" }],
      sources: [{ resource: "https://example.com/source", title: "A source" }],
      status: "stable",
      usage_window: { from: "2026-01-01", to: "2026-12-31" },
      stale_after: "2027-01-01",
      generated: { by: "process:mcp-update" },
    });
    expect(mcpText(responses[10]).document.frontmatter.tags).toEqual(["override"]);
    const cleared = mcpText(responses[12]);
    expect(cleared.frontmatter).not.toHaveProperty("resource");
    expect(cleared.frontmatter).not.toHaveProperty("tags");
    for (const response of responses.slice(13, 17)) expect(response.error.data.code).toBe("metadata_invalid");
    expect(mcpText(responses[17])).toMatchObject({
      contents: expect.any(String),
      frontmatter: null,
      frontmatterError: { code: "parse", message: expect.any(String) },
    });
    expect(responses[18].result.contents[0]).toMatchObject({ mimeType: "text/markdown", text: expect.stringContaining("# Probe A") });
    expect(responses[19].error.data.code).toBe("reserved");

    const updateRecords = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line))
      .filter((record) => record.operation === "document.update" && record.result === "ok");
    expect(updateRecords).toHaveLength(4);
    expect(updateRecords.at(-1).removedFields).toEqual(["resource", "tags"]);
    const rejectedUpdates = (await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line))
      .filter((record) => record.operation === "document.update" && record.result === "error");
    expect(rejectedUpdates).toHaveLength(4);
    expect(rejectedUpdates.every((record) => record.actor === "process:mcp-update" && record.code === "metadata_invalid")).toBe(true);
  });
});

async function mcp(root: string, requests: unknown[]): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["src/mcp/onyx-mcp.mjs", "--root", root], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    const responses: any[] = [];
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      for (const line of String(chunk).split("\n").filter(Boolean)) responses.push(JSON.parse(line));
      if (responses.length === requests.length) {
        child.kill();
        resolve(responses);
      }
    });
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", reject);
    child.on("close", (code) => {
      if (responses.length < requests.length) reject(new Error(`MCP closed ${code}: ${stderr}`));
    });
    child.stdin.end(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
  });
}

function mcpText(response: any): any {
  return JSON.parse(response.result.content[0].text);
}

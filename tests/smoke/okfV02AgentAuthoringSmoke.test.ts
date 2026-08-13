import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe("standalone OKF v0.2 agent authoring smoke", () => {
  it("exposes complete schemas, refuses anonymous writes, and never exposes migration apply", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "onyx-v02-agent-"));
    roots.push(root);
    await writeFile(path.join(root, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n');
    const responses = await mcp(root, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "anonymous.md", type: "Reference" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "invalid.md", type: "Reference", actor: "Claude-Project-Manager" } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "onyx.document.create", arguments: { path: "authored.md", type: "Reference", actor: "human:test", sources: [{ resource: "urn:test" }], status: "stable" } } },
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "onyx.document.delete", arguments: { path: "index.md" } } },
    ]);
    expect(responses[0].result.capabilities.okf).toMatchObject({ reads: ["0.1", "0.2"], authors: "0.2" });
    const tools = responses[1].result.tools as Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>;
    const create = tools.find((tool) => tool.name === "onyx.document.create");
    expect(create?.inputSchema.properties).toEqual(expect.objectContaining({ actor: expect.anything(), generated: expect.anything(), verified: expect.anything(), sources: expect.anything(), usageWindow: expect.anything(), status: expect.anything(), staleAfter: expect.anything() }));
    expect(tools.some((tool) => /migrat/i.test(tool.name))).toBe(false);
    expect(responses[2].error.data.code).toBe("actor_required");
    expect(responses[2].error.message).toBe("An explicit OKF actor is required for v0.2 authoring.");
    expect(responses[3].error).toMatchObject({
      code: -32000,
      message: 'Actor "Claude-Project-Manager" is not valid. Use human:<name>, process:<name>, or <tool>/<version>.',
      data: { code: "actor_invalid", path: "invalid.md", actor: "Claude-Project-Manager" },
    });
    expect(JSON.parse(responses[4].result.content[0].text).ok).toBe(true);
    expect(responses[5].error.data.code).toBe("reserved");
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

// @ts-nocheck
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDocument, readDocument, updateDocument } from "../src/lib/onyx-core/nodeRuntime.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("actor-accurate audit records", () => {
  it("records transport and acting identity separately for success and maintenance", async () => {
    const root = await tempBundle();
    await createDocument(root, "notes/a.md", {
      actor: "process:angela",
      caller: "mcp",
      type: "note",
      title: "A",
    });

    const records = await auditRecords(root);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      caller: "core",
      actor: "process:angela",
      operation: "index.refresh",
      result: "ok",
    });
    expect(records[1]).toMatchObject({
      caller: "mcp",
      actor: "process:angela",
      operation: "document.create",
      path: "notes/a.md",
      result: "ok",
    });
  });

  it("records a typed sanitized refusal without changing the document", async () => {
    const root = await tempBundle();
    await createDocument(root, "a.md", { actor: "human:operator", caller: "cli", title: "A" });
    const current = await readDocument(root, "a.md");
    const before = current.contents;

    await expect(updateDocument(root, "a.md", "# rejected\n", {
      actor: "process:agent",
      caller: "mcp",
      expectedHash: "stale",
    })).rejects.toMatchObject({ code: "conflict" });

    expect((await readDocument(root, "a.md")).contents).toBe(before);
    expect((await auditRecords(root)).at(-1)).toMatchObject({
      caller: "mcp",
      actor: "process:agent",
      operation: "document.update",
      path: "a.md",
      result: "error",
      code: "conflict",
      reason: "The write precondition did not match current file state.",
    });
  });

  it("refuses to mutate when the required audit destination is unavailable", async () => {
    const root = await tempBundle();
    await mkdir(path.join(root, ".onyx-agent-audit.jsonl"));

    await expect(createDocument(root, "blocked.md", {
      actor: "process:agent",
      caller: "cli",
      title: "Blocked",
    })).rejects.toMatchObject({
      code: "audit_failed",
      details: { sideEffect: "not_started" },
    });
    await expect(access(path.join(root, "blocked.md"))).rejects.toThrow();
  });

  it("preserves every historical byte and appends only forward-looking actor records", async () => {
    const root = await tempBundle();
    const legacy = `${JSON.stringify({
      timestamp: "2026-08-08T00:00:00Z",
      caller: "mcp",
      operation: "document.update",
      path: "legacy.md",
      result: "ok",
    })}\n`;
    await writeFile(path.join(root, ".onyx-agent-audit.jsonl"), legacy, "utf8");

    await createDocument(root, "new.md", { actor: "process:new-agent", caller: "mcp", title: "New" });
    const after = await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8");
    expect(after.startsWith(legacy)).toBe(true);
    expect(Buffer.from(after).subarray(0, Buffer.byteLength(legacy)).toString("utf8")).toBe(legacy);
    expect((await auditRecords(root)).slice(1).every((record) => record.actor === "process:new-agent")).toBe(true);
  });
});

async function tempBundle(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "onyx-audit-records-"));
  roots.push(root);
  await writeFile(path.join(root, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n', "utf8");
  return root;
}

async function auditRecords(root: string): Promise<any[]> {
  const raw = await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8");
  return raw.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

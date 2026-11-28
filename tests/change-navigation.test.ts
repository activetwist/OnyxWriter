import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs for standalone CLI/MCP use.
import { changesSince, impactSince, OnyxCoreError } from "../src/lib/onyx-core/nodeRuntime.mjs";
// @ts-expect-error The standalone relation mapping is intentionally .mjs.
import { RELATION_NAMES } from "../src/lib/onyx-core/changeNavigation.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("change navigation audit feed", () => {
  it("returns ordered records after an ISO instant with distinct caller and actor provenance", async () => {
    const root = await tempBundle();
    await audit(root, [
      event("2026-08-19T10:00:00.000Z", "core", "index.refresh", ""),
      event("2026-08-19T10:00:00.000Z", "cli", "document.update", "notes/a.md"),
      event("2026-08-19T10:00:01.000Z", "mcp", "path.move", "notes/a.md", "archive/a.md"),
      event("2026-08-19T10:00:02.000Z", "cli", "path.delete", "archive/a.md"),
    ]);

    const result = await changesSince(root, "2026-08-19T09:59:59Z");
    expect(result.changes.map((change: { operation: string }) => change.operation)).toEqual([
      "index.refresh", "document.update", "path.move", "path.delete",
    ]);
    expect(result.changes[1]).toMatchObject({
      caller: "cli",
      actor: "process:test",
      actorSource: "audit.actor",
      classification: "substantive",
    });
    expect(result.changes[2]).toMatchObject({ path: "notes/a.md", targetPath: "archive/a.md" });
    expect(result.counts).toEqual({ total: 4, substantive: 3, maintenance: 1 });
  });

  it("marks legacy actor as unavailable instead of copying caller", async () => {
    const root = await tempBundle();
    await audit(root, [{
      timestamp: "2026-08-19T10:00:00.000Z",
      caller: "mcp",
      operation: "document.update",
      path: "notes/a.md",
      result: "ok",
    }]);

    const result = await changesSince(root, "2026-01-01T00:00:00Z");
    expect(result.changes[0]).toMatchObject({
      caller: "mcp",
      actor: null,
      actorSource: "legacy-unavailable",
    });
  });

  it("advances cursors across failures without counting them as changes", async () => {
    const root = await tempBundle();
    await audit(root, [
      event("2026-08-19T10:00:00.000Z", "cli", "document.create", "a.md"),
      { ...event("2026-08-19T10:00:01.000Z", "cli", "document.create", "a.md"), result: "error", code: "exists", reason: "The target already exists." },
      event("2026-08-19T10:00:02.000Z", "core", "index.refresh", ""),
    ]);

    const result = await changesSince(root, "2026-01-01T00:00:00Z");
    expect(result.changes.map((change: { operation: string }) => change.operation)).toEqual(["document.create", "index.refresh"]);
    expect(result.counts).toEqual({ total: 2, substantive: 1, maintenance: 1 });
    expect((await changesSince(root, result.nextCursor)).changes).toEqual([]);
  });

  it("uses the cursor rather than duplicate timestamps and lets consumers advance independently", async () => {
    const root = await tempBundle();
    await audit(root, [
      event("2026-08-19T10:00:00.000Z", "core", "index.refresh", ""),
      event("2026-08-19T10:00:00.000Z", "cli", "document.create", "a.md"),
    ]);
    const first = await changesSince(root, "2026-08-19T09:00:00Z");
    const consumerA = first.nextCursor;
    const consumerB = first.nextCursor;
    await appendAudit(root, event("2026-08-19T10:00:01.000Z", "cli", "document.update", "a.md"));

    const nextA = await changesSince(root, consumerA);
    expect(nextA.changes.map((change: { operation: string }) => change.operation)).toEqual(["document.update"]);
    expect((await changesSince(root, consumerA)).changes).toEqual(nextA.changes);
    expect((await changesSince(root, nextA.nextCursor)).changes).toEqual([]);
    expect((await changesSince(root, consumerB)).changes).toEqual(nextA.changes);
  });

  it("returns an empty cursor for a missing log and drains a later-created stream", async () => {
    const root = await tempBundle();
    const empty = await changesSince(root, "2026-01-01T00:00:00Z");
    expect(empty.changes).toEqual([]);
    await appendAudit(root, event("2026-08-19T10:00:00.000Z", "cli", "document.create", "a.md"));
    expect((await changesSince(root, empty.nextCursor)).changes).toHaveLength(1);
  });

  it("does not consume an incomplete trailing record", async () => {
    const root = await tempBundle();
    const complete = `${JSON.stringify(event("2026-08-19T10:00:00.000Z", "cli", "document.create", "a.md"))}\n`;
    const partialRecord = JSON.stringify(event("2026-08-19T10:00:01.000Z", "cli", "document.update", "a.md"));
    await writeFile(path.join(root, ".onyx-agent-audit.jsonl"), `${complete}${partialRecord.slice(0, 25)}`, "utf8");
    const first = await changesSince(root, "2026-01-01T00:00:00Z");
    expect(first.changes).toHaveLength(1);
    await writeFile(path.join(root, ".onyx-agent-audit.jsonl"), `${complete}${partialRecord}\n`, "utf8");
    const next = await changesSince(root, first.nextCursor);
    expect(next.changes.map((change: { operation: string }) => change.operation)).toEqual(["document.update"]);
  });

  it("returns typed errors for invalid input, malformed records, and stale cursors", async () => {
    const root = await tempBundle();
    await expect(changesSince(root, "not-a-date")).rejects.toMatchObject({ code: "since_invalid" } satisfies Partial<OnyxCoreError>);
    await expect(changesSince(root, "onyx-change-v1.garbage")).rejects.toMatchObject({ code: "cursor_invalid" } satisfies Partial<OnyxCoreError>);
    await writeFile(path.join(root, ".onyx-agent-audit.jsonl"), "{broken}\n", "utf8");
    await expect(changesSince(root, "2026-01-01T00:00:00Z")).rejects.toMatchObject({ code: "audit_malformed" } satisfies Partial<OnyxCoreError>);

    await audit(root, [event("2026-08-19T10:00:00.000Z", "cli", "document.create", "a.md")]);
    const cursor = (await changesSince(root, "2026-01-01T00:00:00Z")).nextCursor;
    await audit(root, [event("2026-08-19T10:00:00.000Z", "mcp", "document.create", "b.md")]);
    await expect(changesSince(root, cursor)).rejects.toMatchObject({ code: "cursor_stale" } satisfies Partial<OnyxCoreError>);
  });

  it("rejects a cursor from a different bundle and never writes during queries", async () => {
    const rootA = await tempBundle();
    const rootB = await tempBundle();
    await audit(rootA, [event("2026-08-19T10:00:00.000Z", "cli", "future.operation", "a.md")]);
    await audit(rootB, [event("2026-08-19T10:00:00.000Z", "cli", "future.operation", "a.md")]);
    const beforeAudit = await readFile(path.join(rootA, ".onyx-agent-audit.jsonl"));
    const beforeIndex = await readFile(path.join(rootA, "index.md"));
    const result = await changesSince(rootA, "2026-01-01T00:00:00Z");
    expect(result.changes[0]).toMatchObject({ operation: "future.operation", classification: "substantive" });
    expect(await readFile(path.join(rootA, ".onyx-agent-audit.jsonl"))).toEqual(beforeAudit);
    expect(await readFile(path.join(rootA, "index.md"))).toEqual(beforeIndex);
    await expect(changesSince(rootB, result.nextCursor)).rejects.toMatchObject({ code: "cursor_stale" } satisfies Partial<OnyxCoreError>);
  });
});

describe("current graph impact", () => {
  it("returns authored and system inbound links through the centralized relation mapping", async () => {
    const root = await tempBundle();
    await writeFile(path.join(root, "target.md"), document("Target"), "utf8");
    await writeFile(path.join(root, "ref-a.md"), document("Ref A", "See [Target](target.md)."), "utf8");
    await writeFile(path.join(root, "ref-b.md"), document("Ref B", "See [Target](target.md)."), "utf8");
    await writeFile(path.join(root, "index.md"), `${document("Index", "[Target](target.md)")}\n`, "utf8");
    await audit(root, [event("2026-08-19T10:00:00Z", "cli", "document.update", "target.md")]);

    const result = await impactSince(root, "2026-01-01T00:00:00Z");
    expect(result.impactMode).toBe("current-graph");
    expect(result.changes[0].inbound).toEqual([
      expect.objectContaining({ sourcePath: "index.md", sourceKind: "system", relation: "references", graphEdgeKind: "link" }),
      expect.objectContaining({ sourcePath: "ref-a.md", sourceKind: "document", relation: "references", graphEdgeKind: "link" }),
      expect.objectContaining({ sourcePath: "ref-b.md", sourceKind: "document", relation: "references", graphEdgeKind: "link" }),
    ]);
    expect(RELATION_NAMES).toEqual({ link: "references", "broken-link": "references", contains: null });
  });

  it("finds surviving broken inbound links for a deleted document", async () => {
    const root = await tempBundle();
    await writeFile(path.join(root, "ref.md"), document("Ref", "See [Deleted](deleted.md)."), "utf8");
    await audit(root, [event("2026-08-19T10:00:00Z", "cli", "path.delete", "deleted.md")]);

    const result = await impactSince(root, "2026-01-01T00:00:00Z");
    expect(result.changes[0].inbound).toEqual([
      expect.objectContaining({ sourcePath: "ref.md", targetPath: "deleted.md", graphEdgeKind: "broken-link", broken: true }),
    ]);
  });

  it("matches a moved document against its repaired target while retaining the origin", async () => {
    const root = await tempBundle();
    await writeFile(path.join(root, "archive.md"), document("Archive"), "utf8");
    await writeFile(path.join(root, "ref.md"), document("Ref", "See [Archive](archive.md)."), "utf8");
    await audit(root, [event("2026-08-19T10:00:00Z", "cli", "path.move", "notes/original.md", "archive.md")]);

    const result = await impactSince(root, "2026-01-01T00:00:00Z");
    expect(result.changes[0]).toMatchObject({ path: "notes/original.md", targetPath: "archive.md" });
    expect(result.changes[0].inbound).toEqual([
      expect.objectContaining({ sourcePath: "ref.md", targetPath: "archive.md", matchedPath: "archive.md" }),
    ]);
  });

  it("uses path-segment prefixes for folder changes without matching siblings", async () => {
    const root = await tempBundle();
    await writeFile(path.join(root, "ref.md"), document("Ref", "[Deleted](old/a.md) and [Sibling](older/a.md)."), "utf8");
    await audit(root, [event("2026-08-19T10:00:00Z", "cli", "path.delete", "old")]);

    const result = await impactSince(root, "2026-01-01T00:00:00Z");
    expect(result.changes[0].inbound).toEqual([
      expect.objectContaining({ sourcePath: "ref.md", targetPath: "old/a.md", matchedPath: "old" }),
    ]);
  });

  it("returns an empty inbound list and preserves cursor semantics when nothing points at a change", async () => {
    const root = await tempBundle();
    await audit(root, [event("2026-08-19T10:00:00Z", "core", "index.refresh", "")]);
    const first = await impactSince(root, "2026-01-01T00:00:00Z");
    expect(first.changes[0]).toMatchObject({ classification: "maintenance", inbound: [] });
    expect(first.counts).toEqual({ total: 1, substantive: 0, maintenance: 1 });
    expect((await impactSince(root, first.nextCursor)).changes).toEqual([]);
  });
});

async function tempBundle(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "onyx-change-navigation-"));
  roots.push(root);
  await writeFile(path.join(root, "index.md"), '---\nokf_version: "0.1"\n---\n\n# Index\n', "utf8");
  return root;
}

async function audit(root: string, records: unknown[]): Promise<void> {
  await writeFile(path.join(root, ".onyx-agent-audit.jsonl"), `${records.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");
}

async function appendAudit(root: string, record: unknown): Promise<void> {
  const current = await readFile(path.join(root, ".onyx-agent-audit.jsonl"), "utf8").catch(() => "");
  await writeFile(path.join(root, ".onyx-agent-audit.jsonl"), `${current}${JSON.stringify(record)}\n`, "utf8");
}

function event(timestamp: string, caller: string, operation: string, eventPath: string, targetPath?: string) {
  return { timestamp, caller, actor: "process:test", operation, path: eventPath, targetPath, result: "ok" };
}

function document(title: string, body = "") {
  return `---\ntype: note\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;
}

import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The governed Node runtime is intentionally .mjs so installed agent sidecars need no TypeScript loader.
import { AGENT_AUDIT_LOG, readDocument, updateDocument } from "../src/lib/onyx-core/nodeRuntime.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("managed OKF v0.2 frontmatter updates", () => {
  it("preserves managed values for body and full-document updates while keeping incoming fields authoritative", async () => {
    const root = await tempBundle();

    await updateDocument(root, "concept.md", "# Body only\n\nPreserved.\n", {
      actor: "process:body-update",
      now: "2026-08-10T20:00:00Z",
    });
    const bodyOnly = await readDocument(root, "concept.md");
    expect(bodyOnly.frontmatter).toMatchObject({
      resource: "urn:old",
      tags: ["old"],
      verified: [{ by: "human:reviewer", at: "2026-08-01T00:00:00Z" }],
      sources: [{ resource: "urn:source" }],
      usage_window: { from: "2026-01-01", to: "2026-12-31" },
      status: "draft",
      stale_after: "2027-01-01",
      old_extension: "keep-on-body-only",
      generated: { by: "process:body-update", at: "2026-08-10T20:00:00Z" },
    });

    await updateDocument(
      root,
      "concept.md",
      "---\ntype: Reference\ntitle: Incoming title\nresource: urn:incoming\nstatus: deprecated\nincoming_extension: incoming-only\n---\n\n# Incoming body\n",
      {
        actor: "process:full-update",
        resource: "urn:explicit",
        status: "stable",
        now: "2026-08-10T21:00:00Z",
      },
    );
    const full = await readDocument(root, "concept.md");
    expect(full.frontmatter).toMatchObject({
      type: "Reference",
      title: "Incoming title",
      resource: "urn:explicit",
      tags: ["old"],
      verified: [{ by: "human:reviewer", at: "2026-08-01T00:00:00Z" }],
      sources: [{ resource: "urn:source" }],
      usage_window: { from: "2026-01-01", to: "2026-12-31" },
      status: "stable",
      stale_after: "2027-01-01",
      incoming_extension: "incoming-only",
      generated: { by: "process:full-update", at: "2026-08-10T21:00:00Z" },
    });
    expect(full.frontmatter).not.toHaveProperty("description");
    expect(full.frontmatter).not.toHaveProperty("old_extension");
    expect(full.contents).toContain("# Incoming body");
  });

  it("clears only canonical managed fields and records sorted removedFields in the update audit", async () => {
    const root = await tempBundle();
    await updateDocument(root, "concept.md", "# Cleared\n", {
      actor: "process:clear",
      now: "2026-08-10T22:00:00Z",
      unsetFields: ["tags", "resource"],
    });

    const updated = await readDocument(root, "concept.md");
    expect(updated.frontmatter).not.toHaveProperty("resource");
    expect(updated.frontmatter).not.toHaveProperty("tags");
    expect(updated.frontmatter).toMatchObject({
      status: "draft",
      generated: { by: "process:clear", at: "2026-08-10T22:00:00Z" },
    });
    const records = (await readFile(path.join(root, AGENT_AUDIT_LOG), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((record) => record.operation === "document.update");
    expect(records).toEqual([
      expect.objectContaining({
        operation: "document.update",
        path: "concept.md",
        result: "ok",
        removedFields: ["resource", "tags"],
      }),
    ]);
  });

  it("rejects invalid clears before document mutation and records each refusal", async () => {
    const root = await tempBundle();
    const original = await readFile(path.join(root, "concept.md"), "utf8");
    const attempts = [
      () => updateDocument(root, "concept.md", "# Unknown\n", { actor: "process:test", unsetFields: ["unknown"] }),
      () => updateDocument(root, "concept.md", "# Generated\n", { actor: "process:test", unsetFields: ["generated"] }),
      () => updateDocument(root, "concept.md", "# Duplicate\n", { actor: "process:test", unsetFields: ["tags", "tags"] }),
      () => updateDocument(root, "concept.md", "# Option overlap\n", { actor: "process:test", tags: ["new"], unsetFields: ["tags"] }),
      () => updateDocument(
        root,
        "concept.md",
        "---\ntype: Reference\nresource: urn:incoming\n---\n\n# Incoming overlap\n",
        { actor: "process:test", unsetFields: ["resource"] },
      ),
    ];

    for (const [index, attempt] of attempts.entries()) {
      await expect(attempt()).rejects.toMatchObject({ code: "metadata_invalid" });
      expect(await readFile(path.join(root, "concept.md"), "utf8")).toBe(original);
      const records = (await readFile(path.join(root, AGENT_AUDIT_LOG), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
      expect(records).toHaveLength(index + 1);
      expect(records.at(-1)).toMatchObject({
        actor: "process:test",
        operation: "document.update",
        result: "error",
        code: "metadata_invalid",
        reason: "The requested metadata mutation was invalid.",
      });
    }
  });

  it("returns parsed, absent, and malformed frontmatter shapes without hiding raw document state", async () => {
    const root = await tempBundle();
    await writeFile(path.join(root, "plain.md"), "# Plain\n", "utf8");
    await writeFile(path.join(root, "invalid.md"), "---\ntype: [broken\n---\n\n# Invalid\n", "utf8");
    await writeFile(path.join(root, "unterminated.md"), "---\ntype: Reference\n# Missing close\n", "utf8");
    await writeFile(path.join(root, "sequence.md"), "---\n- one\n- two\n---\n\n# Sequence\n", "utf8");

    const valid = await readDocument(root, "concept.md");
    expect(valid.frontmatter).toMatchObject({ resource: "urn:old", status: "draft" });
    expect(valid).not.toHaveProperty("frontmatterError");

    const plain = await readDocument(root, "plain.md");
    expect(plain.frontmatter).toEqual({});
    expect(plain).not.toHaveProperty("frontmatterError");

    for (const filename of ["invalid.md", "unterminated.md", "sequence.md"]) {
      const malformed = await readDocument(root, filename);
      expect(malformed.frontmatter).toBeNull();
      expect(malformed.frontmatterError).toMatchObject({ code: "parse", message: expect.any(String) });
      expect(malformed.contents.length).toBeGreaterThan(0);
      expect(malformed.hash).toMatch(/^[a-f0-9]{64}$/);
      expect(malformed.mtimeMs).toBeGreaterThan(0);
    }
  });

  it("replaces malformed current frontmatter when supplied a valid complete document", async () => {
    const root = await tempBundle();
    await writeFile(path.join(root, "concept.md"), "---\ntype: [broken\n---\n\n# Broken\n", "utf8");

    await updateDocument(
      root,
      "concept.md",
      "---\ntype: Reference\ntitle: Recovered\nresource: urn:recovered\n---\n\n# Recovered\n",
      { actor: "process:recovery", now: "2026-08-10T23:00:00Z" },
    );

    const recovered = await readDocument(root, "concept.md");
    expect(recovered.frontmatter).toMatchObject({
      type: "Reference",
      title: "Recovered",
      resource: "urn:recovered",
      generated: { by: "process:recovery", at: "2026-08-10T23:00:00Z" },
    });
    expect(recovered).not.toHaveProperty("frontmatterError");
  });

  it("restores the original document and reports audit failure when a clear cannot be recorded", async () => {
    const root = await tempBundle();
    const original = await readFile(path.join(root, "concept.md"), "utf8");
    await mkdir(path.join(root, AGENT_AUDIT_LOG));

    await expect(updateDocument(root, "concept.md", "# Must roll back\n", {
      actor: "process:clear",
      unsetFields: ["resource"],
    })).rejects.toMatchObject({ code: "audit_failed" });

    expect(await readFile(path.join(root, "concept.md"), "utf8")).toBe(original);
  });
});

async function tempBundle(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "onyx-managed-frontmatter-"));
  roots.push(root);
  await writeFile(path.join(root, "index.md"), '---\nokf_version: "0.2"\n---\n\n# Index\n', "utf8");
  await writeFile(
    path.join(root, "concept.md"),
    `---
type: Note
title: Old title
description: Old description
resource: urn:old
tags:
  - old
verified:
  - by: human:reviewer
    at: 2026-08-01T00:00:00Z
sources:
  - resource: urn:source
usage_window:
  from: 2026-01-01
  to: 2026-12-31
status: draft
stale_after: 2027-01-01
generated:
  by: human:author
  at: 2026-08-01T00:00:00Z
old_extension: keep-on-body-only
---

# Old title
`,
    "utf8",
  );
  return root;
}

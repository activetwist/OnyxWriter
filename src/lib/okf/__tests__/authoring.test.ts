import { describe, expect, it } from "vitest";
import { applyV02Metadata, prepareDocumentForWrite } from "../authoring";
import { parseOkfDocument } from "../frontmatter";

const legacy = "---\ntype: Reference\ntitle: Legacy\ntimestamp: 2026-01-01T00:00:00Z\nCitations: keep this extension\n---\n\n# Legacy\n";

describe("OKF v0.2 authoring", () => {
  it("stamps meaningful v0.2 writes with an explicit actor", () => {
    const next = prepareDocumentForWrite("concept.md", "---\ntype: Reference\n---\n\n# New\n", "0.2", "human:alex", "2026-08-07T20:00:00Z");
    expect(parseOkfDocument("concept.md", next).frontmatter.generated).toEqual({ by: "human:alex", at: "2026-08-07T20:00:00Z" });
  });

  it("refuses anonymous v0.2 writes", () => {
    expect(() => prepareDocumentForWrite("concept.md", "---\ntype: Reference\n---\n", "0.2", "")).toThrow("explicit OKF actor");
  });

  it.each(["0.1", "undeclared"] as const)("does not upgrade or stamp %s content", (version) => {
    expect(prepareDocumentForWrite("legacy.md", legacy, version, "human:alex")).toBe(legacy);
  });

  it("authors every v0.2 metadata family while preserving legacy extensions", () => {
    const raw = "---\ntype: Reference\nCitations: preserve verbatim\n---\n\n# Body\n";
    const next = applyV02Metadata("concept.md", raw, "human:alex", {
      verified: [{ by: "process:nightly", at: "2026-08-07T21:00:00Z" }],
      sources: [{ resource: "https://example.com/source", id: "source" }],
      usageWindow: { from: "2026-08-01", to: "2026-08-07" },
      status: "draft",
      staleAfter: "2027-01-01",
    }, "2026-08-07T20:00:00Z");
    const frontmatter = parseOkfDocument("concept.md", next).frontmatter;
    expect(frontmatter).toMatchObject({
      generated: { by: "human:alex", at: "2026-08-07T20:00:00Z" },
      verified: [{ by: "process:nightly", at: "2026-08-07T21:00:00Z" }],
      sources: [{ resource: "https://example.com/source", id: "source" }],
      usage_window: { from: "2026-08-01", to: "2026-08-07" },
      status: "draft",
      stale_after: "2027-01-01",
      Citations: "preserve verbatim",
    });
  });
});

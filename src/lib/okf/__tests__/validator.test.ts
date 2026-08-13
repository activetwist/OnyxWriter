import { describe, expect, it } from "vitest";
import { validateOkfText } from "../validator";

describe("validator", () => {
  it("accepts minimal conformant concept and warns on recommended fields", () => {
    const result = validateOkfText("concept.md", "---\ntype: Concept\n---\n\nBody\n");
    expect(result.errors).toHaveLength(0);
    expect(result.warnings.map((warning) => warning.code)).toContain("frontmatter.title.recommended");
  });

  it("rejects a concept missing type", () => {
    const result = validateOkfText("concept.md", "---\ntitle: Missing Type\n---\n");
    expect(result.errors.map((error) => error.code)).toContain("frontmatter.type.required");
  });

  it("permits okf_version frontmatter only on root index", () => {
    expect(validateOkfText("index.md", "---\nokf_version: \"0.1\"\n---\n\n# Index\n").errors).toHaveLength(0);
    expect(validateOkfText("tables/index.md", "---\nokf_version: \"0.1\"\n---\n\n# Index\n").errors[0]?.code).toBe("index.frontmatter");
  });

  it("does not reject broken links", () => {
    const result = validateOkfText("tables/orders.md", "---\ntype: Table\n---\n\n[Missing](missing.md)\n", new Set(["tables/orders.md"]));
    expect(result.errors).toHaveLength(0);
    expect(result.warnings.map((warning) => warning.code)).toContain("link.broken");
  });

  it("accepts legacy timestamp without recommending it", () => {
    const result = validateOkfText("legacy.md", "---\ntype: Reference\ntimestamp: 2026-06-20T22:53:05Z\n---\n\nLegacy\n");
    expect(result.errors).toHaveLength(0);
    expect(result.warnings.map((warning) => warning.code)).toContain("frontmatter.generated.recommended");
    expect(result.warnings.map((warning) => warning.code)).not.toContain("frontmatter.timestamp.recommended");
  });

  it("validates v0.2 known families without rejecting unknown type or keys", () => {
    const raw = `---
type: Completely New Producer Type
resource: urn:example:item
tags: [one, two]
generated: { by: agent/example-1, at: 2026-08-07T20:00:00Z }
verified: { by: human:reviewer, at: 2026-08-07T21:00:00Z }
sources:
  - resource: /references/source.md
    usage_count: 12
    last_modified: 2026-08-07
usage_window: { from: 2026-08-01, to: 2026-08-07 }
status: draft
stale_after: 2027-01-01
producer_extension: keep
---

Body
`;
    expect(validateOkfText("concept.md", raw).errors).toHaveLength(0);
  });

  it("reports malformed v0.2 known fields", () => {
    const result = validateOkfText("concept.md", "---\ntype: Reference\ngenerated: { at: yesterday }\nverified: nope\nsources: [{ title: Missing resource }]\nstatus: retired\nstale_after: soon\n---\n");
    expect(result.errors.map((error) => error.code)).toEqual(expect.arrayContaining([
      "frontmatter.generated.by.required",
      "frontmatter.generated.at.shape",
      "frontmatter.verified.shape",
      "frontmatter.sources.resource.required",
      "frontmatter.status.shape",
      "frontmatter.stale_after.shape",
    ]));
  });
});

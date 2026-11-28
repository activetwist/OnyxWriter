import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  declaredOkfVersion,
  normalizeVerified,
  normalizedV02Metadata,
  parseOkfDocument,
  replaceOkfDocumentBody,
  serializeOkfDocument,
  validateOkfText,
} from "..";

const fixture = (path: string) => readFileSync(join(process.cwd(), "tests/fixtures/okf-v02", path), "utf8");

describe("OKF v0.2", () => {
  it("distinguishes declared 0.1, declared 0.2, undeclared, and unknown bundles", () => {
    expect(declaredOkfVersion('---\nokf_version: "0.1"\n---\n')).toBe("0.1");
    expect(declaredOkfVersion(fixture("index.md"))).toBe("0.2");
    expect(declaredOkfVersion('---\nokf_version: "0.3"\n---\n')).toBe("0.3");
    expect(declaredOkfVersion("# Index\n")).toBe("undeclared");
    expect(declaredOkfVersion('---\nokf_version: "9"\n---\n')).toBe("unknown");
  });

  it("normalizes a bare verified mapping to one event", () => {
    const document = parseOkfDocument("verified-mapping.md", fixture("verified-mapping.md"));
    expect(normalizeVerified(document.frontmatter.verified)).toEqual([
      { by: "human:fixture-reviewer", at: "2026-08-07T20:05:00Z" },
    ]);
    expect(normalizedV02Metadata(document.frontmatter).status).toBe("stable");
    expect(validateOkfText(document.path, document.raw).errors).toHaveLength(0);
  });

  it("preserves an untouched unknown YAML block byte-for-byte during body edits", () => {
    const raw = fixture("unknown-fields.md");
    const unknownBlock = raw.match(/x-vendor-extension:[\s\S]*?(?=generated:)/)?.[0];
    const next = replaceOkfDocumentBody("unknown-fields.md", raw, "# Changed body\n");
    expect(next.match(/x-vendor-extension:[\s\S]*?(?=generated:)/)?.[0]).toBe(unknownBlock);
    expect(next).toContain("# Changed body");
  });

  it("preserves an untouched unknown YAML block when a known field changes", () => {
    const raw = fixture("unknown-fields.md");
    const unknownBlock = raw.match(/x-vendor-extension:[\s\S]*?(?=generated:)/)?.[0];
    const document = parseOkfDocument("unknown-fields.md", raw);
    document.frontmatter.title = "Known field changed";
    const next = serializeOkfDocument(document);
    expect(next.match(/x-vendor-extension:[\s\S]*?(?=generated:)/)?.[0]).toBe(unknownBlock);
    expect(next).toContain("title: Known field changed");
    expect(validateOkfText(document.path, next).errors).toHaveLength(0);
  });
});

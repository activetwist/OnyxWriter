import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declaredOkfVersion, normalizeVerified, validateOkfText } from "../../src/lib/okf";
// @ts-expect-error Standalone parity is exercised against the shipping .mjs runtime.
import { declaredOkfVersion as nodeDeclaredVersion, normalizeVerified as nodeNormalizeVerified, validateOkfText as nodeValidate } from "../../src/lib/onyx-core/nodeRuntime.mjs";

const root = join(process.cwd(), "tests/fixtures/okf-v02");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("OKF v0.2 consumer conformance smoke", () => {
  it("does not reject any §11 MUST-NOT case", () => {
    const minimal = read("concepts/minimal.md");
    const result = validateOkfText("concepts/minimal.md", minimal, new Set(["concepts/minimal.md"]));
    expect(result.errors).toHaveLength(0);
    expect(result.warnings.map((warning) => warning.code)).toContain("link.broken");
    expect(validateOkfText("index.md", "# Optional index omitted by another bundle\n").errors).toHaveLength(0);
    expect(validateOkfText("unknown-fields.md", read("unknown-fields.md")).errors).toHaveLength(0);
  });

  it("keeps TypeScript and standalone Node semantics in parity", () => {
    const raw = read("verified-mapping.md");
    const known = new Set(["verified-mapping.md"]);
    expect(nodeValidate("verified-mapping.md", raw, known)).toEqual(validateOkfText("verified-mapping.md", raw, known));
    const verified = { by: "human:fixture-reviewer", at: "2026-08-07T20:05:00Z" };
    expect(nodeNormalizeVerified(verified)).toEqual(normalizeVerified(verified));
    expect(nodeDeclaredVersion(read("index.md"))).toBe(declaredOkfVersion(read("index.md")));
  });
});

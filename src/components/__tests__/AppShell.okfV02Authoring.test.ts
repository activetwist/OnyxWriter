import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { prepareDocumentForWrite } from "../../lib/okf";

describe("AppShell OKF v0.2 authoring integration", () => {
  it("routes standard saves through version-aware explicit-actor stamping", () => {
    const source = readFileSync("src/components/AppShell.tsx", "utf8");
    expect(source).toContain("declaredOkfVersion");
    expect(source).toContain("prepareDocumentForWrite(path, raw, bundleOkfVersion, okfActor)");
    expect(source).toContain('setSettingsTab("okf-authoring")');
  });

  it("stamps v0.2 but leaves legacy and undeclared documents byte-identical", () => {
    const raw = "---\ntype: Reference\ntimestamp: 2026-01-01T00:00:00Z\nCitations: unchanged\n---\n\n# Body\n";
    expect(prepareDocumentForWrite("concept.md", raw, "0.1", "human:alex")).toBe(raw);
    expect(prepareDocumentForWrite("concept.md", raw, "undeclared", "human:alex")).toBe(raw);
    expect(prepareDocumentForWrite("concept.md", raw, "0.2", "human:alex", "2026-08-07T20:00:00Z")).toContain(
      "generated:",
    );
  });

  it("stamps declared 0.3 and refuses concept writes into an unknown version", () => {
    const raw = "---\ntype: Reference\n---\n\n# Body\n";
    expect(prepareDocumentForWrite("concept.md", raw, "0.3", "human:alex", "2026-11-27T20:00:00Z")).toContain("generated:");
    expect(() => prepareDocumentForWrite("concept.md", raw, "unknown", "human:alex")).toThrow(/version_unsupported/);
    expect(prepareDocumentForWrite("index.md", "# Index\n", "unknown", "human:alex")).toBe("# Index\n");
    const source = readFileSync("src/components/AppShell.tsx", "utf8");
    expect(source).toContain("prepareDocumentForWrite(file.path, file.contents, OKF_AUTHOR_VERSION, okfActor, authoredAt)");
    expect(source).toContain("isGovernedOkfVersion(bundleOkfVersion)");
  });
});

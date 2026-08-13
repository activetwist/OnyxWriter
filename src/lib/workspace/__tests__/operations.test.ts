import { describe, expect, it } from "vitest";
import { defaultConceptContents, destinationForMove, ensureMarkdownPath } from "../operations";

describe("workspace operations", () => {
  it("creates default concept contents", () => {
    const contents = defaultConceptContents("Playbook", "Incident Response", "human:test", "2026-08-07T20:00:00Z");
    expect(contents).toContain("type: Playbook");
    expect(contents).toContain("generated: { by: human:test, at: 2026-08-07T20:00:00Z }");
    expect(contents).not.toContain("timestamp:");
  });

  it("refuses anonymous v0.2 concept creation", () => {
    expect(() => defaultConceptContents()).toThrow("explicit OKF actor");
  });

  it("normalizes markdown paths", () => {
    expect(ensureMarkdownPath("tables/orders")).toBe("tables/orders.md");
  });

  it("computes destination paths", () => {
    expect(destinationForMove("archive", "tables/orders.md")).toBe("archive/orders.md");
  });
});

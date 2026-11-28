import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseOkfDocument } from "../../lib/okf";
import { OkfMetadataPanel } from "../OkfMetadataPanel";

beforeEach(() => Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true }));
afterEach(() => { document.body.innerHTML = ""; });

describe("OkfMetadataPanel", () => {
  it("does not offer v0.2 mutation for legacy documents", async () => {
    const host = await renderPanel("0.1", vi.fn());
    expect(host.textContent).toContain("Legacy-safe editing");
    expect(host.querySelector("button")).toBeNull();
  });

  it("offers governed metadata editing for declared 0.3", async () => {
    const host = await renderPanel("0.3", vi.fn());
    expect(host.textContent).not.toContain("Legacy-safe editing");
    expect(Array.from(host.querySelectorAll("button")).some((item) => item.textContent === "Apply metadata")).toBe(true);
  });

  it("authors metadata with the configured actor", async () => {
    const onChange = vi.fn();
    const host = await renderPanel("0.2", onChange);
    const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "Apply metadata");
    if (!(button instanceof HTMLButtonElement)) throw new Error("apply button missing");
    await act(async () => button.click());
    expect(onChange).toHaveBeenCalledTimes(1);
    const written = onChange.mock.calls[0][0] as string;
    expect(parseOkfDocument("concept.md", written).frontmatter).toMatchObject({
      generated: { by: "human:alex" },
      verified: [],
      sources: [],
      status: "stable",
    });
  });
});

async function renderPanel(declaredVersion: "0.1" | "0.2" | "0.3", onChange: (raw: string) => void): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(React.createElement(OkfMetadataPanel, {
    path: "concept.md",
    raw: "---\ntype: Reference\n---\n\n# Body\n",
    declaredVersion,
    actor: "human:alex",
    onChange,
  })));
  return host;
}

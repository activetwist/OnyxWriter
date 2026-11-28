import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AboutDialog } from "../AboutDialog";

beforeEach(() => Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true }));
afterEach(() => { document.body.innerHTML = ""; });

describe("AboutDialog OKF capability matrix", () => {
  it.each(["0.1", "0.2", "0.3", "undeclared"] as const)("shows reads, authors, and %s declaration separately", async (declared) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(AboutDialog, { open: true, onClose: vi.fn(), bundleDeclaredVersion: declared })));
    expect(host.textContent).toContain("0.1.22");
    expect(host.textContent).toContain("ReadsOKF 0.1, 0.2");
    expect(host.textContent).toContain("ReadsOKF 0.1, 0.2, 0.3");
    expect(host.textContent).toContain("AuthorsOKF 0.3");
    expect(host.textContent).toContain(`This bundle declares${declared}`);
  });
});

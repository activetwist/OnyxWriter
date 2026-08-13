import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OkfAuthoringSettings } from "../OkfAuthoringSettings";

beforeEach(() => Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true }));
afterEach(() => { document.body.innerHTML = ""; });

describe("OkfAuthoringSettings", () => {
  it("requires and saves an explicit valid actor", async () => {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(OkfAuthoringSettings, { actor: "", onSave })));
    const input = host.querySelector('input[aria-label="OKF author actor"]');
    const button = host.querySelector("button");
    if (!(input instanceof HTMLInputElement) || !(button instanceof HTMLButtonElement)) throw new Error("authoring controls missing");
    expect(button.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "human:alex");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(onSave).toHaveBeenCalledWith("human:alex");
  });
});

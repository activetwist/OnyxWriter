import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OkfMigrationDialog } from "../OkfMigrationDialog";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => tauri);

const plan = {
  ok: true,
  dryRun: true,
  planHash: "abc123",
  rootPath: "/tmp/bundle",
  fromVersion: "0.1",
  toVersion: "0.2",
  timestampMode: "leave",
  actor: null,
  plannedAt: "2026-08-07T20:00:00Z",
  defaultRecoveryDirectory: "/tmp/bundle-migration-0.1-to-0.2",
  summary: { conceptCount: 2, ambiguousCitationCount: 1 },
  changes: [],
  ambiguousCitations: [],
};

beforeEach(() => {
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });
  tauri.invoke.mockImplementation((command: string) => command === "plan_okf_migration" ? Promise.resolve(plan) : Promise.resolve({ ok: true }));
});
afterEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); });

describe("OkfMigrationDialog", () => {
  it("dry-runs first and requires the exact plan hash before apply", async () => {
    const onApplied = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(OkfMigrationDialog, {
      open: true,
      rootPath: "/tmp/bundle",
      actor: "human:operator",
      onClose: vi.fn(),
      onApplied,
    })));
    const dryRun = button(host, "Run dry-run");
    await act(async () => dryRun.click());
    expect(tauri.invoke).toHaveBeenCalledWith("plan_okf_migration", expect.objectContaining({ root: "/tmp/bundle", timestampMode: "leave" }));
    const apply = button(host, "Apply confirmed plan");
    expect(apply.disabled).toBe(true);
    const input = host.querySelector('input[aria-label="Confirm migration plan hash"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("hash input missing");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "abc123");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(apply.disabled).toBe(false);
    await act(async () => apply.click());
    expect(tauri.invoke).toHaveBeenCalledWith("apply_okf_migration", expect.objectContaining({ confirmPlanHash: "abc123" }));
    expect(onApplied).toHaveBeenCalled();
  });

  it("requires a configured human actor for provenance choices", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(OkfMigrationDialog, { open: true, rootPath: "/tmp/bundle", actor: "", onClose: vi.fn(), onApplied: vi.fn() })));
    const review = host.querySelectorAll('input[name="timestamp-mode"]')[2];
    if (!(review instanceof HTMLInputElement)) throw new Error("review option missing");
    await act(async () => review.click());
    expect(host.textContent).toContain("Save a human:<id> actor");
    expect(button(host, "Run dry-run").disabled).toBe(true);
  });
});

function button(host: HTMLElement, label: string): HTMLButtonElement {
  const result = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
  if (!(result instanceof HTMLButtonElement)) throw new Error(`button missing: ${label}`);
  return result;
}

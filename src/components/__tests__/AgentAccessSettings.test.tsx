import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentAccessSettings } from "../AgentAccessSettings";
import { getAgentAccessStatus, installAgentAccess, type AgentAccessStatus } from "../../lib/agentAccess/api";

vi.mock("../../lib/agentAccess/api", () => ({
  getAgentAccessStatus: vi.fn(),
  installAgentAccess: vi.fn(),
}));

beforeEach(() => {
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });
  vi.mocked(getAgentAccessStatus).mockResolvedValue(bundledStatus);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("AgentAccessSettings", () => {
  it("uses installed CLI and the absolute bundled MCP executable in generated snippets", async () => {
    vi.mocked(getAgentAccessStatus).mockResolvedValue(installedStatus);
    const host = await renderSettings("/tmp/My Bundle");

    const snippets = host.querySelectorAll("pre");
    expect(snippets[0]?.textContent).toContain("onyx bundle validate");
    expect(snippets[0]?.textContent).toContain("'/tmp/My Bundle'");
    expect(snippets[1]?.textContent).toContain('/Applications/Onyx Writer.app/Contents/MacOS/onyx-mcp');
    expect(snippets[1]?.textContent).toContain('"--root"');
  });

  it("installs bundled tools and reports success", async () => {
    vi.mocked(installAgentAccess).mockResolvedValue(installedStatus);
    const host = await renderSettings("/tmp/bundle");

    await click(buttonByText(host, "Install command-line tools"));

    expect(installAgentAccess).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Command-line tools are ready in your user PATH.");
    expect(host.textContent).toContain("Repair command links");
  });

  it("surfaces refusal or installation failures without replacing status", async () => {
    vi.mocked(installAgentAccess).mockRejectedValue(new Error("Refusing to overwrite non-link file /Users/example/.local/bin/onyx."));
    const host = await renderSettings("/tmp/bundle");

    await click(buttonByText(host, "Install command-line tools"));

    expect(host.getAttribute("data-crashed")).toBeNull();
    expect(host.textContent).toContain("Refusing to overwrite non-link file");
    expect(host.textContent).toContain("Bundled and ready to install.");
  });

  it("keeps browser preview non-mutating", async () => {
    vi.mocked(getAgentAccessStatus).mockResolvedValue(browserStatus);
    const host = await renderSettings("");
    const install = buttonByText(host, "Install command-line tools");

    expect(install.disabled).toBe(true);
    expect(host.textContent).toContain("packaged desktop application");
    expect(installAgentAccess).not.toHaveBeenCalled();
  });

  it("distinguishes stale and conflicting command links", async () => {
    vi.mocked(getAgentAccessStatus).mockResolvedValue({
      ...bundledStatus,
      cli: { ...tool("onyx", "stale"), message: "Command points to another Onyx Writer application bundle." },
      mcp: { ...tool("onyx-mcp", "conflict"), message: "Command link is not managed by Onyx Writer." },
    });
    const host = await renderSettings("/tmp/bundle");

    expect(host.textContent).toContain("stale");
    expect(host.textContent).toContain("conflict");
    expect(host.textContent).toContain("another Onyx Writer application bundle");
    expect(host.textContent).toContain("not managed by Onyx Writer");
  });
});

async function renderSettings(currentBundlePath: string): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(AgentAccessSettings, { currentBundlePath }));
  });
  return host;
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent?.includes(text));
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Button not found: ${text}`);
  return button;
}

const bundledStatus: AgentAccessStatus = {
  desktopAvailable: true,
  version: "0.1.20",
  binDir: "/Users/example/.local/bin",
  cli: tool("onyx", "bundled"),
  mcp: tool("onyx-mcp", "bundled"),
};

const installedStatus: AgentAccessStatus = {
  ...bundledStatus,
  cli: tool("onyx", "installed"),
  mcp: tool("onyx-mcp", "installed"),
};

const browserStatus: AgentAccessStatus = {
  desktopAvailable: false,
  version: "",
  binDir: "~/.local/bin",
  cli: { ...tool("onyx", "unavailable"), bundledPath: null },
  mcp: { ...tool("onyx-mcp", "unavailable"), bundledPath: null },
};

function tool(name: "onyx" | "onyx-mcp", state: AgentAccessStatus["cli"]["state"]): AgentAccessStatus["cli"] {
  return {
    name,
    bundledPath: `/Applications/Onyx Writer.app/Contents/MacOS/${name}`,
    installPath: `/Users/example/.local/bin/${name}`,
    state,
    message: state === "installed" ? "Installed command points to this application." : "Bundled and ready to install.",
  };
}

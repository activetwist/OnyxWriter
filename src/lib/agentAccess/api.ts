import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../workspace/api";

export type AgentToolState = "bundled" | "installed" | "stale" | "unavailable" | "conflict";

export interface AgentToolStatus {
  name: "onyx" | "onyx-mcp";
  bundledPath: string | null;
  installPath: string;
  state: AgentToolState;
  message: string;
}

export interface AgentAccessStatus {
  desktopAvailable: boolean;
  version: string;
  binDir: string;
  cli: AgentToolStatus;
  mcp: AgentToolStatus;
}

const browserStatus: AgentAccessStatus = {
  desktopAvailable: false,
  version: "",
  binDir: "~/.local/bin",
  cli: browserTool("onyx"),
  mcp: browserTool("onyx-mcp"),
};

export async function getAgentAccessStatus(): Promise<AgentAccessStatus> {
  if (!isTauriRuntime()) return browserStatus;
  return invoke<AgentAccessStatus>("get_agent_access_status");
}

export async function installAgentAccess(): Promise<AgentAccessStatus> {
  if (!isTauriRuntime()) throw new Error("Command installation is available only in the Onyx Writer desktop application.");
  return invoke<AgentAccessStatus>("install_agent_access");
}

function browserTool(name: AgentToolStatus["name"]): AgentToolStatus {
  return {
    name,
    bundledPath: null,
    installPath: `~/.local/bin/${name}`,
    state: "unavailable",
    message: "Open the desktop application to inspect or install bundled tools.",
  };
}

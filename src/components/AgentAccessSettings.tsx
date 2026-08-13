import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Clipboard, TerminalSquare } from "lucide-react";
import { getAgentAccessStatus, installAgentAccess, type AgentAccessStatus, type AgentToolStatus } from "../lib/agentAccess/api";

interface AgentAccessSettingsProps {
  currentBundlePath: string;
}

export function AgentAccessSettings({ currentBundlePath }: AgentAccessSettingsProps) {
  const [status, setStatus] = useState<AgentAccessStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const root = currentBundlePath || "/path/to/onyx-bundle";

  useEffect(() => {
    let active = true;
    void getAgentAccessStatus()
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, []);

  const cliExecutable = status?.cli.state === "installed"
    ? "onyx"
    : status?.cli.bundledPath
      ? quoteShell(status.cli.bundledPath)
      : "onyx";
  const cliExample = `${cliExecutable} bundle validate --root ${quoteShell(root)} --json`;
  const mcpExample = useMemo(
    () => JSON.stringify(
      {
        mcpServers: {
          onyxwriter: {
            command: status?.mcp.bundledPath || "onyx-mcp",
            args: ["--root", root],
          },
        },
      },
      null,
      2,
    ),
    [root, status?.mcp.bundledPath],
  );
  const installed = status?.cli.state === "installed" && status.mcp.state === "installed";
  const canInstall = Boolean(status?.desktopAvailable && status.cli.bundledPath && status.mcp.bundledPath);

  async function installTools() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await installAgentAccess();
      setStatus(next);
      setNotice("Command-line tools are ready in your user PATH.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="agent-access-settings">
      <section className="settings-section">
        <h3>
          <TerminalSquare size={16} />
          <span>Local Agent Access</span>
        </h3>
        <p>
          Onyx Writer exposes governed local bundle operations through the CLI and an MCP stdio sidecar. These tools do not open a port, run
          a background server, or grant raw filesystem writes.
        </p>
      </section>
      <section className="settings-section agent-install-section">
        <div className="agent-install-header">
          <div>
            <h3>Bundled command-line tools</h3>
            <p>
              {status?.desktopAvailable
                ? `Version ${status.version} · installs links in ${status.binDir}`
                : "Open this setting in the packaged desktop application to install bundled tools."}
            </p>
          </div>
          <button className="settings-primary-action" type="button" disabled={!canInstall || busy} onClick={() => void installTools()}>
            {busy ? "Installing…" : installed ? "Repair command links" : "Install command-line tools"}
          </button>
        </div>
        <div className="agent-tool-statuses" aria-label="Agent tool installation status">
          {status ? <ToolStatus tool={status.cli} /> : <p>Inspecting bundled tools…</p>}
          {status ? <ToolStatus tool={status.mcp} /> : null}
        </div>
        {notice ? <p className="settings-status" role="status"><CheckCircle2 size={15} />{notice}</p> : null}
        {error ? <p className="settings-error" role="alert"><AlertTriangle size={15} />{error}</p> : null}
      </section>
      <section className="settings-section">
        <h3>Allowed Bundle</h3>
        <p className="current-drawer-path">{currentBundlePath || "Open a bundle to generate root-specific agent configuration."}</p>
        <p>Agent writes are expected to target explicit bundle roots and preserve OKF validation, link repair, and deterministic indexes.</p>
      </section>
      <Snippet title="CLI" value={cliExample} />
      <Snippet title="MCP stdio" value={mcpExample} />
      <section className="settings-section">
        <h3>Audit</h3>
        <p>
          Governed CLI and MCP writes append operation metadata to <code>.onyx-agent-audit.jsonl</code> in the bundle root. Audit records do
          not include document content or keys.
        </p>
      </section>
    </div>
  );
}

function ToolStatus({ tool }: { tool: AgentToolStatus }) {
  return (
    <div className={`agent-tool-status agent-tool-status-${tool.state}`}>
      <div>
        <strong>{tool.name}</strong>
        <span>{tool.state}</span>
      </div>
      <p>{tool.message}</p>
      <code>{tool.installPath}</code>
    </div>
  );
}

function Snippet({ title, value }: { title: string; value: string }) {
  return (
    <section className="settings-section agent-snippet-section">
      <div className="agent-snippet-header">
        <h3>{title}</h3>
        <button className="icon-button" type="button" onClick={() => void navigator.clipboard?.writeText(value)} aria-label={`Copy ${title} snippet`}>
          <Clipboard size={16} />
        </button>
      </div>
      <pre className="agent-snippet">{value}</pre>
    </section>
  );
}

function quoteShell(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

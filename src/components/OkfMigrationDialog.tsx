import { useEffect, useState } from "react";
import { X } from "lucide-react";
import {
  applyDesktopOkfMigration,
  planDesktopOkfMigration,
  type OkfMigrationPlan,
  type TimestampMigrationMode,
} from "../lib/okf/migration";

interface OkfMigrationDialogProps {
  open: boolean;
  rootPath: string;
  actor: string;
  onClose: () => void;
  onApplied: () => void | Promise<void>;
}

export function OkfMigrationDialog({ open, rootPath, actor, onClose, onApplied }: OkfMigrationDialogProps) {
  const [mode, setMode] = useState<TimestampMigrationMode>("leave");
  const [plan, setPlan] = useState<OkfMigrationPlan | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [recoveryDirectory, setRecoveryDirectory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) {
      setPlan(null);
      setConfirmation("");
      setError("");
    }
  }, [open]);

  if (!open) return null;
  const actorRequired = mode !== "leave";

  async function dryRun() {
    setBusy(true);
    setError("");
    try {
      const next = await planDesktopOkfMigration(rootPath, mode, actor);
      setPlan(next);
      setRecoveryDirectory(next.defaultRecoveryDirectory);
      setConfirmation("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!plan || confirmation !== plan.planHash) return;
    setBusy(true);
    setError("");
    try {
      await applyDesktopOkfMigration(rootPath, plan, confirmation, recoveryDirectory);
      await onApplied();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mutation-backdrop" role="presentation">
      <section className="migration-dialog" role="dialog" aria-modal="true" aria-labelledby="migration-title">
        <header className="mutation-header">
          <div><span className="eyebrow">Explicit, recoverable operation</span><h2 id="migration-title">Upgrade OKF 0.1 to 0.2</h2></div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close migration"><X size={17} /></button>
        </header>
        <div className="migration-body">
          <p>Dry-run is mandatory and writes nothing. Apply rechecks every source hash, creates and verifies a complete external recovery copy, then performs staged writes with rollback.</p>
          <fieldset>
            <legend>Legacy timestamp treatment</legend>
            <label><input type="radio" name="timestamp-mode" checked={mode === "leave"} onChange={() => { setMode("leave"); setPlan(null); }} /> Leave legacy timestamps (default)</label>
            <label><input type="radio" name="timestamp-mode" checked={mode === "authorship"} onChange={() => { setMode("authorship"); setPlan(null); }} /> I authored these documents</label>
            <label><input type="radio" name="timestamp-mode" checked={mode === "review"} onChange={() => { setMode("review"); setPlan(null); }} /> I am reviewing them now</label>
          </fieldset>
          {actorRequired && !actor ? <p className="okf-metadata-error" role="alert">Save a human:&lt;id&gt; actor in OKF Authoring settings first.</p> : null}
          <button className="primary-button" type="button" disabled={busy || actorRequired && !actor} onClick={() => void dryRun()}>{busy ? "Working…" : "Run dry-run"}</button>
          {plan ? (
            <section className="migration-plan" aria-label="Migration plan">
              <h3>Dry-run plan</h3>
              <dl><div><dt>Plan hash</dt><dd><code>{plan.planHash}</code></dd></div><div><dt>Concepts</dt><dd>{plan.summary.conceptCount ?? 0}</dd></div><div><dt>Ambiguous citations</dt><dd>{plan.summary.ambiguousCitationCount ?? 0}</dd></div></dl>
              <label><span>Recovery directory</span><input value={recoveryDirectory} onChange={(event) => setRecoveryDirectory(event.target.value)} /></label>
              <label><span>Type the exact plan hash to apply</span><input aria-label="Confirm migration plan hash" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
              <button className="danger-button" type="button" disabled={busy || confirmation !== plan.planHash} onClick={() => void apply()}>Apply confirmed plan</button>
            </section>
          ) : null}
          {error ? <p className="okf-metadata-error" role="alert">{error}</p> : null}
        </div>
      </section>
    </div>
  );
}

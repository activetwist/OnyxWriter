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
  /** The bundle's declared OKF version; selects the migration step (0.1 -> 0.2 or 0.2 -> 0.3). */
  declaredVersion?: "0.1" | "0.2";
}

export function OkfMigrationDialog({ open, rootPath, actor, onClose, onApplied, declaredVersion = "0.1" }: OkfMigrationDialogProps) {
  const targetVersion = declaredVersion === "0.2" ? "0.3" : "0.2";
  const legacyTimestamps = declaredVersion === "0.1";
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
  const actorRequired = mode !== "leave" || !legacyTimestamps;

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
          <div><span className="eyebrow">Explicit, recoverable operation</span><h2 id="migration-title">Upgrade OKF {declaredVersion} to {targetVersion}</h2></div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close migration"><X size={17} /></button>
        </header>
        <div className="migration-body">
          <p>Dry-run is mandatory and writes nothing. Apply rechecks every source hash, creates and verifies a complete external recovery copy, then performs staged writes with rollback.</p>
          {legacyTimestamps ? <fieldset>
            <legend>Legacy timestamp treatment</legend>
            <label><input type="radio" name="timestamp-mode" checked={mode === "leave"} onChange={() => { setMode("leave"); setPlan(null); }} /> Leave legacy timestamps (default)</label>
            <label><input type="radio" name="timestamp-mode" checked={mode === "authorship"} onChange={() => { setMode("authorship"); setPlan(null); }} /> I authored these documents</label>
            <label><input type="radio" name="timestamp-mode" checked={mode === "review"} onChange={() => { setMode("review"); setPlan(null); }} /> I am reviewing them now</label>
          </fieldset> : <p>Declares OKF 0.3 and applies the mechanical v0.3 steps (root-relative path fields, list-shaped tags, log.md without frontmatter). Anything that needs judgement is reported, never written.</p>}
          {actorRequired && !actor ? <p className="okf-metadata-error" role="alert">{legacyTimestamps ? "Save a human:<id> actor in OKF Authoring settings first." : "Save an OKF author identity in OKF Authoring settings first."}</p> : null}
          <button className="primary-button" type="button" disabled={busy || actorRequired && !actor} onClick={() => void dryRun()}>{busy ? "Working…" : "Run dry-run"}</button>
          {plan ? (
            <section className="migration-plan" aria-label="Migration plan">
              <h3>Dry-run plan</h3>
              <dl><div><dt>Plan hash</dt><dd><code>{plan.planHash}</code></dd></div><div><dt>Concepts</dt><dd>{plan.summary.conceptCount ?? 0}</dd></div>{legacyTimestamps ? <div><dt>Ambiguous citations</dt><dd>{plan.summary.ambiguousCitationCount ?? 0}</dd></div> : <div><dt>Reported for review</dt><dd>{plan.summary.reportOnlyCount ?? 0}</dd></div>}</dl>
              {plan.reportOnly && plan.summary.reportOnlyCount ? (
                <ul className="migration-report-only" aria-label="Reported for review">
                  {plan.reportOnly.listSupersededBy.map((item) => <li key={`list-${item}`}>superseded_by is a list: {item}</li>)}
                  {plan.reportOnly.deprecatedWithoutSupersededBy.map((item) => <li key={`dep-${item}`}>deprecated without superseded_by: {item}</li>)}
                  {plan.reportOnly.dateTimesWithoutOffset.map((item) => <li key={`tz-${item.path}-${item.field}`}>date-time without offset: {item.path} ({item.field})</li>)}
                  {plan.reportOnly.trustTierLoss.map((item) => <li key={`tier-${item}`}>loses trust tier (verification older than generated.at): {item}</li>)}
                  {plan.reportOnly.rootMetadataMissing.length ? <li>root index.md lacks: {plan.reportOnly.rootMetadataMissing.join(", ")}</li> : null}
                </ul>
              ) : null}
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

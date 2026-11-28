import { useEffect, useState } from "react";
import { isActor } from "../lib/okf";

interface OkfAuthoringSettingsProps {
  actor: string;
  onSave: (actor: string) => void;
}

export function OkfAuthoringSettings({ actor, onSave }: OkfAuthoringSettingsProps) {
  const [draft, setDraft] = useState(actor);
  const valid = isActor(draft.trim());

  useEffect(() => setDraft(actor), [actor]);

  return (
    <section className="settings-content okf-authoring-settings" aria-labelledby="okf-authoring-title">
      <div className="settings-intro">
        <span className="eyebrow">OKF 0.2 and 0.3</span>
        <h3 id="okf-authoring-title">Author identity</h3>
        <p>Onyx Writer requires an explicit identity before it writes provenance-bearing OKF concepts. It never derives one from your login or device.</p>
      </div>
      <label className="settings-field">
        <span>Actor</span>
        <input
          aria-label="OKF author actor"
          value={draft}
          placeholder="human:your-id"
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      <p className={valid ? "settings-hint valid" : "settings-hint"}>
        Use <code>human:&lt;id&gt;</code>, <code>process:&lt;id&gt;</code>, or <code>producer/version</code>.
      </p>
      <button className="primary-button" type="button" disabled={!valid} onClick={() => onSave(draft.trim())}>
        Save author identity
      </button>
    </section>
  );
}

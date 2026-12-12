/**
 * DATABASE: Gate local database reset behind typed confirmation and report any failure in the
 * dialog.
 */

import { LoaderCircle, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { clearDatabase } from "../../lib/api.js";

const confirmationText = "LÖSCHEN";

/**
 * DATABASE: Collect the exact confirmation required by the reset endpoint and call the dashboard
 * only after the backend succeeds.
 */
export function ResetDialog({ companyCount, onClose, onReset }) {
  const dialog = useRef(null);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (busy || confirmation !== confirmationText) return;
    setBusy(true);
    setError("");
    try {
      await clearDatabase(confirmation);
      onReset();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Löschen fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="detail reset-dialog"
      aria-labelledby="reset-title"
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
    >
      <form onSubmit={submit}>
        <span className="reset-icon">
          <Trash2 size={20} />
        </span>
        <h2 id="reset-title">Lokale Datenbank leeren?</h2>
        <p>
          Alle Firmenprofile ({companyCount}), Stellenanzeigen, Demodaten,
          Zuordnungen und Importläufe werden lokal gelöscht. Das lässt sich in
          der App nicht rückgängig machen. Bereits nach Close importierte Leads
          bleiben dort erhalten.
        </p>
        <label htmlFor="reset-confirmation">
          Zum Bestätigen <strong>{confirmationText}</strong> eingeben
        </label>
        <input
          id="reset-confirmation"
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          required
        />
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="reset-actions">
          <button
            className="outline"
            type="button"
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            Abbrechen
          </button>
          <button
            className="delete-button"
            type="submit"
            disabled={busy || confirmation !== confirmationText}
          >
            {busy && <LoaderCircle className="animate-spin" size={16} />}
            {busy ? "Wird gelöscht …" : "Alle Daten löschen"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

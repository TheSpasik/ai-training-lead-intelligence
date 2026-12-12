/**
 * CLOSE CRM: Show the verified test target, scope and sync result before or after an explicit
 * import action.
 */

import { CircleAlert, CircleCheck, LoaderCircle, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { checkCloseConnection, syncSavedCompanies } from "../../lib/api.js";

const issues = {
  missing_key:
    "Close API-Schlüssel fehlt. CLOSE_API_KEY im Backend konfigurieren.",
  missing_organization:
    "Close-Organisations-ID fehlt. Die Testorganisation bestätigen und CLOSE_TEST_ORGANIZATION_ID konfigurieren.",
  invalid_organization:
    "Ungültige Close-Organisations-ID. Die ID muss mit orga_ beginnen.",
  authorization:
    "Close hat den API-Schlüssel oder die erforderlichen Berechtigungen abgelehnt.",
  multiple_organizations:
    "Der Schlüssel lässt sich keiner einzelnen Close-Testorganisation zuordnen.",
  test_organization:
    "Die konfigurierte Testorganisation stimmt nicht mit dem bestätigten Ziel überein.",
  active_workflows:
    "Aktive oder unbekannte Workflows verhindern den Import. Workflows in der Testorganisation deaktivieren.",
  active_webhooks:
    "Aktive oder unbekannte Webhooks verhindern den Import. Webhooks in der Testorganisation deaktivieren.",
  rate_limit: "Close-API-Limit erreicht. Später erneut versuchen.",
  unavailable: "Close ist vorübergehend nicht erreichbar.",
  invalid_response:
    "Die Antwort von Close konnte nicht sicher ausgewertet werden.",
  rejected: "Close hat die Anfrage abgelehnt.",
  source_field:
    "Das Lead-Feld „Lead Intelligence Source ID“ muss eindeutig und vom Typ Text sein.",
  lead_status:
    "Der benötigte Lead-Intelligence-Status fehlt oder ist nicht eindeutig. Die Meldungen der Testorganisation prüfen.",
};
const scopes = {
  all: { label: "Alle Unternehmen", action: "Unternehmen importieren" },
  ready: {
    label: "Nur Anrufbereit",
    action: "anrufbereite Firmen importieren",
  },
  review: {
    label: "Nur Mensch prüft",
    action: "Firmen zur Prüfung importieren",
  },
};
const outcomes = {
  created: "Neu angelegt",
  updated: "Aktualisiert",
  unchanged: "Unverändert",
  skipped: "Übersprungen",
  ambiguous: "Manuell prüfen",
  failed: "Fehlgeschlagen",
};

/**
 * CLOSE CRM: Fetch connection and scope counts on open. The selected scope and verified
 * organization ID accompany the confirmed request.
 */
export function CloseImportDialog({ onClose }) {
  const dialog = useRef(null);
  const dismiss = useRef(null);
  // CLOSE CRM: Prevent a second submit in the interval before React renders the busy state.
  const submitting = useRef(false);
  const [connection, setConnection] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scope, setScope] = useState("ready");

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
    dismiss.current.focus();
    const controller = new AbortController();
    checkCloseConnection(controller.signal)
      .then((state) => {
        if (!controller.signal.aborted) setConnection(state);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (result || error) dismiss.current?.focus();
  }, [result, error]);

  const selection = connection?.scopes?.[scope];
  // CLOSE CRM: Offer confirmation only when the verified organization is available and the
  // selected scope includes eligible profiles.
  const canImport = connection?.available && selection?.eligible > 0;
  // CLOSE CRM: Bind the write request to the target already shown to the user. The server verifies
  // it again before writing.
  async function submit(event) {
    event.preventDefault();
    if (!canImport || submitting.current || result) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      setResult(await syncSavedCompanies(connection.organization.id, scope));
    } catch (failure) {
      setError(failure.message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const status = loading
    ? "Close-Verbindung wird geprüft …"
    : connection?.available
      ? "Verbindung zu Close erfolgreich."
      : (issues[connection?.issue] ??
        "Close-Verbindung konnte nicht geprüft werden.");
  const StatusIcon = loading
    ? LoaderCircle
    : connection?.available
      ? CircleCheck
      : CircleAlert;
  return (
    <dialog
      ref={dialog}
      className="detail reset-dialog close-import-dialog"
      aria-labelledby="close-import-title"
      onClose={onClose}
      onCancel={(event) => {
        if (submitting.current) event.preventDefault();
      }}
    >
      <form onSubmit={submit}>
        <span className="reset-icon">
          <Upload size={20} aria-hidden="true" />
        </span>
        <h2 id="close-import-title">
          {result
            ? "Ergebnis des Close-Imports"
            : "Unternehmen in Close importieren?"}
        </h2>
        <p className="close-connection" role="status">
          <StatusIcon
            size={17}
            aria-hidden="true"
            className={loading ? "animate-spin" : undefined}
          />{" "}
          {status}
        </p>
        {connection?.organization && (
          <p>
            <strong>Zielorganisation</strong> {connection.organization.name}
          </p>
        )}
        {result ? (
          <>
            <p>
              <strong>{scopes[result.scope]?.label}</strong> · {result.selected}{" "}
              ausgewählte Unternehmen
            </p>
            <dl className="close-outcomes">
              {Object.entries(outcomes).map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{result[key]}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <>
            {connection && (
              <fieldset className="close-scopes" disabled={busy}>
                <legend>Importumfang</legend>
                {Object.entries(scopes).map(([value, { label }]) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="close-scope"
                      value={value}
                      checked={scope === value}
                      onChange={() => setScope(value)}
                    />
                    <span>{label}</span>
                    <strong>{connection.scopes?.[value]?.selected ?? 0}</strong>
                  </label>
                ))}
              </fieldset>
            )}
            {selection && (
              <p>
                <strong>
                  {selection.selected} ausgewählt · {selection.eligible} lokal
                  eindeutig
                </strong>{" "}
                Close prüft mögliche Dubletten beim Abgleich.
              </p>
            )}
            {scope === "all" && selection?.excluded > 0 && (
              <p className="notice">
                {selection.excluded} aussortierte Unternehmen sind ausgewählt.
                Sie erhalten einen eigenen Ausschlussstatus in Close.
              </p>
            )}
            {scope !== "ready" && (
              <p>
                Firmen mit Prüfbedarf und aussortierte Firmen erhalten eigene
                Lead-Intelligence-Status. Fehlende Lead-Intelligence-Status werden in der
                Testorganisation angelegt.
              </p>
            )}
            <p>
              Die Auswahl gilt für alle gespeicherten Live-Unternehmen mit dem
              gewählten Status. Bereits synchronisierte Leads werden nur
              innerhalb dieser Auswahl aktualisiert.
            </p>
            <p>
              Der Abgleich verwendet stabile Quell-IDs. Eindeutige Altimporte
              können über Firmenname und Website zugeordnet werden.
            </p>
            <p>
              Der Import ist auf die konfigurierte Testorganisation beschränkt.
              Anrufe, Nachrichten und Sequenzen bleiben in der Verantwortung des
              Teams.
            </p>
          </>
        )}
        {(error || result?.issue) && (
          <p className="notice error" role="alert">
            {error || issues[result.issue] || "Close-Import prüfen."}
          </p>
        )}
        <div className="reset-actions">
          <button
            ref={dismiss}
            className="outline"
            type="button"
            disabled={busy}
            onClick={() => dialog.current.close()}
          >
            {result ? "Schließen" : "Abbrechen"}
          </button>
          {!result && (
            <button
              className="primary"
              type="submit"
              disabled={!canImport || busy}
            >
              {busy && (
                <LoaderCircle
                  className="animate-spin"
                  size={16}
                  aria-hidden="true"
                />
              )}
              {busy
                ? "Import läuft …"
                : selection
                  ? `${selection.selected} ${scopes[scope].action}`
                  : "Jetzt importieren"}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

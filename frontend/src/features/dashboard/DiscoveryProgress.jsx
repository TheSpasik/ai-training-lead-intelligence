/**
 * LIVE PROGRESS: Display provisional discovery or refresh activity and the resulting final
 * counts.
 */

import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";

const stages = {
  sources: "Datenquellen abrufen",
  identity: "Unternehmensidentitäten abgleichen",
  prefilter: "ICP-Vorfilterung",
  research: "Unternehmensrecherche",
  signals: "Kaufsignale prüfen",
  followup: "Vertiefte Recherche",
  save: "Qualifizierung und Speicherung",
};
const statusNames = {
  pending: "Offen",
  active: "Läuft",
  completed: "Abgeschlossen",
  failed: "Fehlgeschlagen",
};
const counters = {
  found: "Gefundene Kandidaten",
  screened: "Geprüfte Websites",
  researched: "Recherchierte Unternehmen",
  ready: "Vorläufig anrufbereit",
  review: "Vorläufig Mensch prüft",
  excluded: "Vorläufig aussortiert",
  followup: "Vertieft recherchiert",
  duplicates: "Erkannte Dubletten",
};
/**
 * LIVE PROGRESS: Label the final saved discovery result separately from provisional acquisition
 * and research counts.
 */
const finalCounters = {
  saved: "Eindeutig gespeichert",
  ready: "Anrufbereit",
  review: "Mensch prüft",
  excluded: "In der Suche aussortiert",
  duplicates: "Beim Speichern zusammengeführt",
};
const refreshStages = {
  load: "Gespeicherte Unternehmen laden",
  verify: "Bestehende Quellen überprüfen",
  update: "Unternehmensdaten aktualisieren",
  signals: "Stellenanzeigen und Kaufsignale erneut prüfen",
  score: "Score und ICP neu berechnen",
  status: "Anrufstatus aktualisieren",
  save: "Änderungen speichern",
};
const workCounts = {
  scheduled: "Geplante Unternehmen",
  processed: "Bearbeitet",
  updated: "Aktualisiert",
  failed: "Fehlgeschlagen",
};
const refreshCounters = {
  ...workCounts,
  remaining: "Ausstehend",
  new_checks: "Neu erfüllte Prüfkriterien",
  ready: "Vorläufig anrufbereit",
  review: "Vorläufig Mensch prüft",
  excluded: "Vorläufig aussortiert",
};
/**
 * LIVE PROGRESS: Label refresh transitions after updated evidence and identity repairs have been
 * applied.
 */
const refreshFinal = {
  ...workCounts,
  newly_ready: "Neu anrufbereit",
  still_ready: "Weiterhin anrufbereit",
  downgraded: "Von Anrufbereit zu Mensch prüft",
  newly_excluded: "Neu aussortiert",
  duplicates: "Dubletten zusammengeführt",
  saved: "Eindeutige Firmen im Bestand",
  ready: "Anrufbereit im Bestand",
  review: "Mensch prüft im Bestand",
  excluded: "Aussortiert im Bestand",
};
const numbers = new Intl.NumberFormat("de-DE");
const time = new Intl.DateTimeFormat("de-DE", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/**
 * LIVE PROGRESS: Render stages, source warnings, operation status and progress from the current
 * run snapshot.
 */
export function DiscoveryProgress({ run, onDismiss }) {
  const [now, setNow] = useState(Date.now);
  const running = run.status === "running";
  const refresh = run.kind === "refresh";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const elapsed = Math.max(
    0,
    Math.floor(
      ((Date.parse(run.finished_at) || now) - Date.parse(run.started_at)) /
        1000,
    ),
  );
  const elapsedLabel =
    Math.floor(elapsed / 60) + " min " + (elapsed % 60) + " s";
  const titles = refresh
    ? {
        running: "Firmen werden aktualisiert",
        completed: "Firmenaktualisierung abgeschlossen",
        failed: "Firmenaktualisierung fehlgeschlagen",
      }
    : {
        running: "Firmensuche läuft",
        completed: "Firmensuche abgeschlossen",
        failed: "Firmensuche fehlgeschlagen",
      };
  const operation = run.reconnecting
    ? "Verbindung wird wiederhergestellt …"
    : run.operation;
  const final = run.final;
  const values = final ?? run.counters ?? {};
  const labels = refresh
    ? final
      ? refreshFinal
      : refreshCounters
    : final
      ? finalCounters
      : counters;
  const maximum = refresh ? values.scheduled : values.total;
  const completed = refresh ? values.processed : values.researched;
  const planned = maximum > 0 && completed != null;

  return (
    <section
      className="discovery-progress"
      aria-label={
        refresh
          ? "Fortschritt der Firmenaktualisierung"
          : "Fortschritt der Firmensuche"
      }
    >
      <details>
        <summary>
          {running ? (
            <LoaderCircle
              className="animate-spin"
              size={18}
              aria-hidden="true"
            />
          ) : run.status === "completed" && !run.partial ? (
            <CircleCheck size={18} aria-hidden="true" />
          ) : (
            <CircleAlert size={18} aria-hidden="true" />
          )}
          <span className="progress-summary-text">
            <strong role="status">
              {run.status === "completed" && run.partial
                ? "Firmensuche mit Quellenmeldungen abgeschlossen"
                : titles[run.status]}
            </strong>
            <span>{operation}</span>
            <small>
              {elapsedLabel} ·{" "}
              {final
                ? numbers.format(final.ready) +
                  " von " +
                  numbers.format(final.saved) +
                  " anrufbereit"
                : refresh && planned
                  ? `${numbers.format(completed)} von ${numbers.format(maximum)} bearbeitet`
                  : numbers.format(completed ?? 0) + " recherchiert"}
            </small>
          </span>
          <ChevronDown
            className="progress-chevron"
            size={17}
            aria-hidden="true"
          />
        </summary>
        <div className="progress-body">
          {refresh ? (
            <p>Alle gespeicherten Live-Unternehmen</p>
          ) : (
            <dl className="progress-counters">
              <div>
                <dt>Suchgebiet</dt>
                <dd>{run.region || "Deutschlandweit"}</dd>
              </div>
              <div>
                <dt>Suchbegriffe</dt>
                <dd>
                  {run.terms?.length
                    ? run.terms.join(", ")
                    : "Alle relevanten Kaufsignale"}
                </dd>
              </div>
              <div>
                <dt>Suchumfang</dt>
                <dd>Bis zu {numbers.format(run.limit)} Firmen</dd>
              </div>
            </dl>
          )}
          <ol className="progress-stages">
            {Object.entries(refresh ? refreshStages : stages).map(
              ([key, label]) => {
                const state = run.activities?.[key] ?? "pending";
                return (
                  <li key={key} data-state={state}>
                    <span>{label}</span>
                    <small>{statusNames[state]}</small>
                  </li>
                );
              },
            )}
          </ol>
          <dl className="progress-counters">
            {Object.entries(labels)
              .filter(([key]) => values[key] != null)
              .map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{numbers.format(values[key])}</dd>
                </div>
              ))}
            {run.result?.acquisition && (
              <>
                <div>
                  <dt>Neu gefunden und anrufbereit</dt>
                  <dd>{run.result.acquisition.ready_new}</dd>
                </div>
                <div>
                  <dt>Nach Prüfung anrufbereit</dt>
                  <dd>{run.result.acquisition.ready_promoted}</dd>
                </div>
                <div>
                  <dt>Anrufbereit im Bestand</dt>
                  <dd>{run.result.acquisition.ready_total}</dd>
                </div>
              </>
            )}
          </dl>
          {run.warnings?.length > 0 && (
            <div className="progress-warnings">
              <strong>Quellenmeldungen</strong>
              <ul>
                {run.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
          {run.result?.discovery?.wikidata_queries?.length > 0 && (
            <div>
              <strong>Wikidata-Abfragen</strong>
              <ul className="progress-log">
                {run.result.discovery.wikidata_queries.map((query, index) => (
                  <li key={index}>{wikidataSummary(query)}</li>
                ))}
              </ul>
            </div>
          )}
          {run.events?.length > 0 && (
            <div>
              <strong>Letzte Aktivitäten</strong>
              <ul className="progress-log">
                {run.events
                  .slice()
                  .reverse()
                  .map(({ at, message }, index) => (
                    <li key={at + "-" + index}>
                      <time dateTime={at}>{time.format(new Date(at))}</time>{" "}
                      {message}
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </div>
      </details>
      {running && (
        <progress
          aria-label={
            refresh
              ? "Bearbeitete Unternehmen"
              : "Recherchierte Firmen aus der aktuellen Auswahl"
          }
          {...(planned ? { value: completed, max: maximum } : {})}
        />
      )}
      {!running && (
        <button
          className="progress-close"
          type="button"
          aria-label="Fortschritt schließen"
          onClick={onDismiss}
        >
          <X size={15} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

const queryLabels = {
  general: "Allgemeine Firmensuche",
  regional: "Regionale Firmensuche",
  regional_industry: "Regionale Branchensuche",
  industry: "Branchensuche",
  industry_dated: "Branchensuche mit Stichtag",
  dated: "Firmensuche mit Stichtag",
  identity: "Arbeitgeberabgleich",
};
const failureLabels = {
  timeout: "Zeitlimit",
  network: "Netzwerkfehler",
  deferred: "Anbieterpause",
  invalid_response: "Ungültige Antwort",
};
/**
 * ERROR HANDLING: Format Wikidata attempts, retry outcomes and fallback details for the run
 * diagnostics view.
 */
export function wikidataSummary(query) {
  const failure =
    query.failure ?? query.outcomes?.find((attempt) => attempt.category);
  const detail = failure?.http_status
    ? `HTTP ${failure.http_status}`
    : failureLabels[failure?.category];
  return [
    queryLabels[query.query],
    `${query.attempts} Abrufversuche`,
    `${query.profiles} Profile`,
    detail,
    query.retry_succeeded && "Wiederholung erfolgreich",
    query.fallback_succeeded && "Ersatzabfrage erfolgreich",
    query.cached_profiles > 0 && `${query.cached_profiles} aus dem Cache`,
  ]
    .filter(Boolean)
    .join(" · ");
}

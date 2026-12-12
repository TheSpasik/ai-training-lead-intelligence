/**
 * QUALIFICATION: Summarize measured outcomes, evidence coverage, reasons and provider usage from
 * the last run.
 */

import { ChevronDown } from "lucide-react";
import { wikidataSummary } from "./DiscoveryProgress.jsx";

const number = new Intl.NumberFormat("de-DE");
const decimal = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});
const format = (value) => (value == null ? "–" : number.format(value));
const money = (value) => (value == null ? "–" : dollars.format(value));
const percent = (count, total) =>
  total ? decimal.format((100 * count) / total) + " %" : "–";

/**
 * QUALIFICATION: Label cumulative checks, where each stage inherits all previous requirements.
 */
const funnelSteps = {
  seat: "Sitz in Deutschland",
  size: "Passende Mitarbeiterzahl",
  core_activity: "Passendes Kerngeschäft",
  office: "Büro- oder Wissensarbeit",
  signal: "Aktuelles Kaufsignal",
  phone: "Geschäftstelefon",
  integrity: "Ausschlüsse und Identität geklärt",
};
const coverageFields = {
  headcount: "Mitarbeiterzahl bekannt",
  industry: "Branche",
  core_activity: "Kerngeschäft",
  office: "Büro- oder Wissensarbeit",
  signal: "Kaufsignal",
  phone: "Geschäftstelefon",
  management: "Geschäftsführung",
};
const blockerLabels = {
  headcount: "Passende Mitarbeiterzahl",
  seat: "Sitz in Deutschland",
  core_activity: "Passendes Kerngeschäft",
  office: "Büro- oder Wissensarbeit",
  signal: "Aktuelles Kaufsignal",
  phone: "Geschäftstelefon",
  group: "Konzernzugehörigkeit klären",
  identity: "Identität oder Ausschluss klären",
  management: "Geschäftsführung",
};

const ranked = (counts) =>
  Object.entries(counts ?? {}).sort((a, b) => b[1] - a[1]);
const blockerName = (key) =>
  key
    .split("+")
    .map((field) => blockerLabels[field] ?? field)
    .join(" + ");

const providerReasons = {
  missing_key: "Kein API-Schlüssel hinterlegt",
  disabled: "In der Konfiguration deaktiviert",
  zero_budget: "Abfragebudget auf null gesetzt",
  insufficient_credits: "Verfügbares Guthaben reicht nicht aus",
  insufficient_discovery_credits: "Firmensuche benötigt mindestens 20 Credits",
  regional_scope: "Registersuche unterstützt bundesweite Läufe und einzelne Gemeinden",
  discovery_disabled: "Register-Firmensuche für diesen Lauf deaktiviert",
  budget_exhausted: "Budgetgrenze erreicht",
  cached_evidence: "Gespeicherte Daten waren verfügbar",
  no_suitable_candidates: "Keine passenden Kandidaten für diesen Anbieter",
  no_new_evidence: "Keine zusätzliche Anbieterabfrage nötig",
  target_met: "Ergebnisziel mit vorhandenen Belegen erreicht",
  rate_limit: "Anbieter begrenzt die Abfragerate",
  provider_error: "Anbieteranfrage fehlgeschlagen",
};

function providerRows(stats) {
  return [
    ["Konfiguriert", stats.configured ? "Ja" : "Nein"],
    ["Im Lauf verfügbar", stats.available == null ? "Nicht geprüft" : stats.available ? "Ja" : "Nein"],
    ["Anfragen gesamt", stats.requests],
    ["Davon Datenanfragen (OpenRegister)", stats.data_requests],
    ["Vorgemerkte Credits", stats.credits_reserved],
    ["Credits für erfolgreiche Antworten", stats.credits_for_successful_requests],
    ["Geschätzte Kosten (Exa)", stats.estimated_usd == null ? null : money(stats.estimated_usd)],
    ["Gefundene Firmen", stats.discovered],
    ["Mit Anbieterbelegen angereichert", stats.enriched],
    ["Durch die Nachrecherche anrufbereit", stats.promoted],
    ["Anbieterstatus", providerReasons[stats.reason ?? stats.issue]],
    ["Hinweis zur Firmensuche", providerReasons[stats.discovery_reason]],
    ...ranked(stats.resolved_fields).map(([field, count]) => [`Geklärter Nachweis · ${blockerName(field)}`, count]),
  ].filter(([, value]) => value != null);
}

function Stat({ label, display, tone }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={tone}>{display}</dd>
    </div>
  );
}

function Chart({ rows, total, showPercent = true }) {
  return (
    <ul className="analytics-bars">
      {rows.map(([label, count]) => (
        <li key={label}>
          <span>
            {label}{" "}
            <b>
              {format(count)}
              {showPercent && count != null && <> · {percent(count, total)}</>}
            </b>
          </span>
          {count != null && (
            <progress
              aria-label={label}
              value={count}
              max={Math.max(total, count, 1)}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

function DetailsList({ title, rows }) {
  return (
    rows.length > 0 && (
      <>
        <strong>{title}</strong>
        <ul>
          {rows.map(([label, value]) => (
            <li key={label}>
              {label} · {value}
            </li>
          ))}
        </ul>
      </>
    )
  );
}

/**
 * API COSTS: Expose provider contribution, blockers and budget information from the supplied
 * backend diagnostics.
 */
function TechnicalDetails({ result, stats }) {
  const discovery = result.discovery;
  const followup = discovery?.followup;
  const costs = stats.api_cost ?? {};
  const register = result.openregister;
  const diagnosticRows = [
    [
      "Automatisch anrufbereit",
      stats.manually_assisted_ready == null
        ? null
        : stats.ready - stats.manually_assisted_ready,
    ],
    ["Mit manuellem Beleg anrufbereit", stats.manually_assisted_ready],
    ["Zusammengeführte Duplikate", stats.duplicates],
    ["Einträge nach Quellenabgleich", discovery?.source_grouped],
    ["Websites vorgeprüft", discovery?.screened],
    [
      "Recherchefehler",
      discovery?.enrichment_failures ?? result.enrichment_failures,
    ],
    ["Fehlgeschlagene Aktualisierungen", result.refresh?.failed],
    ["Neu anrufbereit", result.refresh?.newly_ready],
    ["Weiterhin anrufbereit", result.refresh?.still_ready],
    ["Von Anrufbereit zu Mensch prüft", result.refresh?.downgraded],
    ["Neu aussortiert", result.refresh?.newly_excluded],
    ["Neu recherchiert", discovery?.freshly_researched],
    ["Recherche wiederverwendet", discovery?.reused],
    ["Zuletzt geprüft und übersprungen", discovery?.skipped_recent],
    ["Vertieft recherchiert", followup?.attempted],
    ["Zusätzliche Belege gefunden", followup?.improved],
    ["Mit neuer Recherche anrufbereit", followup?.ready],
    ["Frühere Recherche fortgesetzt", followup?.resumed],
  ].filter(([, value]) => value != null);
  const apiRows = [
    ["Exa Search", costs.search_requests],
    ["Exa Answer", costs.answer_requests],
    ["OpenRegister-Credits für Suche", register?.discovery_credits],
    ["OpenRegister-Credits für Anreicherung", register?.enrichment_credits],
    ["OpenRegister-Cachetreffer", register?.details_cache_hits],
    ["OpenRegister-Meldung", register?.issue],
  ].filter(([, value]) => value != null);
  return (
    <details className="analytics-details">
      <summary>Technische Details</summary>
      <DetailsList title="Recherche und Dubletten" rows={diagnosticRows} />
      <DetailsList
        title="Quellen"
        rows={Object.entries(discovery?.providers ?? {}).map(
          ([source, counts]) => [
            source,
            format(counts.returned) +
              " Datensätze · " +
              format(counts.researched) +
              " recherchiert · " +
              format(counts.ready) +
              " anrufbereit · " +
              format(counts.failed_batches) +
              " Abruffehler",
          ],
        )}
      />
      <DetailsList
        title="Abrufmeldungen"
        rows={(result.warnings ?? []).map((warning, index) => [
          index + 1,
          warning,
        ])}
      />
      <DetailsList
        title="Wikidata-Abfragen"
        rows={(discovery?.wikidata_queries ?? []).map((query, index) => [
          index + 1,
          wikidataSummary(query),
        ])}
      />
      <DetailsList
        title="Branchendiagnose"
        rows={ranked(stats.industry_diagnostics)}
      />
      <DetailsList
        title="Vertiefte Recherche nach Feld"
        rows={ranked(followup?.requested_fields).map(([field, count]) => [
          blockerName(field),
          count,
        ])}
      />
      <DetailsList
        title="KI-Auswertung"
        rows={Object.entries(stats.ai_evidence ?? {}).flatMap(
          ([field, providers]) =>
            Object.entries(providers).map(([provider, counts]) => [
              field + " / " + provider,
              format(counts.accepted) +
                " von " +
                format(counts.attempted) +
                " akzeptiert" +
                ranked(counts.rejected)
                  .map(([reason, count]) => " · " + reason + " " + count)
                  .join(""),
            ]),
        )}
      />
      <DetailsList
        title="Ausschlüsse in der Suche"
        rows={ranked(discovery?.excluded_reasons ?? stats.excluded_reasons)}
      />
      <DetailsList title="API-Anfragen" rows={apiRows} />
      {discovery?.optional_providers && (
        <>
          <DetailsList title="Exa · Einsatz im Lauf" rows={providerRows(discovery.optional_providers.exa)} />
          <DetailsList title="OpenRegister · Einsatz im Lauf" rows={providerRows(discovery.optional_providers.openregister)} />
        </>
      )}
    </details>
  );
}

/**
 * QUALIFICATION: Present returned run metrics without treating research counts or partial
 * evidence as qualified companies.
 */
export function RunQuality({ result }) {
  const stats = result.qualification;
  const discovery = result.discovery;
  const researchTotal = discovery?.researched_unique;
  const researched = discovery?.researched_funnel?.evidence_intersection;
  const intersection = researched ?? stats.evidence_intersection;
  const coverage = stats.coverage_counts ?? {};
  const costs = stats.api_cost ?? {};
  const seconds =
    stats.duration_ms == null ? null : Math.round(stats.duration_ms / 1000);
  const saved = stats.unique;
  const excluded = discovery?.excluded ?? stats.excluded;
  const blockers = ranked(intersection?.missing);
  const nearby = ranked(intersection?.nearby_combinations).slice(0, 3);

  return (
    <details className="run-analytics">
      <summary className="analytics-summary">
        <span className="analytics-title">Qualität des letzten Laufs</span>
        <span className="analytics-result">
          {format(stats.ready)} von {format(saved)} anrufbereit
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </summary>
      <p>
        {discovery ? "Firmensuche" : "Aktualisierung"}
        {result.run_id != null && <> · Lauf {format(result.run_id)}</>}
      </p>
      <dl className="analytics-kpis">
        <Stat
          label={discovery ? "Gefunden" : "Zur Prüfung ausgewählt"}
          display={format(stats.found)}
        />
        <Stat
          label={discovery ? "Eindeutig recherchiert" : "Aktualisiert"}
          display={format(
            discovery ? researchTotal : (result.refresh?.updated ?? saved),
          )}
        />
        <Stat label="Anrufbereit" display={format(stats.ready)} tone="ready" />
        <Stat
          label="Mensch prüft"
          display={format(stats.review)}
          tone="review"
        />
        <Stat label="Aussortiert" display={format(excluded)} tone="excluded" />
        <Stat
          label="Anrufbereit-Quote"
          display={percent(stats.ready, saved)}
          tone="ready"
        />
      </dl>
      <p>
        {format(saved)} eindeutige{" "}
        {discovery ? "gespeicherte" : "erneut bewertete"} Profile bilden die
        Basis für Anrufbereit, Mensch prüft und die Quote.{" "}
        {discovery && "Aussortiert bezieht sich auf die Suche."}
      </p>
      <div className="analytics-grid">
        <section className="analytics-panel">
          <h3>Qualifikation Schritt für Schritt</h3>
          {researched && researchTotal > 0 ? (
            <>
              <p>
                Jede Stufe enthält nur Firmen, die auch alle vorherigen Stufen
                erfüllen. Basis: {format(researchTotal)} recherchierte Firmen.
              </p>
              <Chart
                total={researchTotal}
                rows={Object.entries(funnelSteps).map(([field, label]) => [
                  label,
                  researched.cumulative?.[field],
                ])}
              />
            </>
          ) : (
            <p>Für diesen Lauf sind keine Suchstufen verfügbar.</p>
          )}
        </section>
        <section className="analytics-panel">
          <h3>Datenabdeckung</h3>
          <p>Jedes Feld einzeln ausgewertet. Basis: {format(saved)} Profile.</p>
          <Chart
            total={saved}
            rows={[
              ...Object.entries(coverageFields).map(([field, label]) => [
                label,
                coverage[field],
              ]),
              ["Passende Mitarbeiterzahl belegt", stats.eligible_size],
            ]}
          />
        </section>
        <section className="analytics-panel">
          <h3>Fehlende Pflichtbelege</h3>
          <p>
            {researched ? "Recherchierte" : "Aktualisierte"} Firmen mit
            Prüfbedarf. Je Firma können mehrere Belege fehlen.
          </p>
          {blockers.length > 0 ? (
            <Chart
              total={blockers[0][1]}
              rows={blockers.map(([field, count]) => [
                blockerName(field),
                count,
              ])}
              showPercent={false}
            />
          ) : (
            <p>Keine offenen Pflichtbelege erfasst.</p>
          )}
          {nearby.length > 0 && (
            <>
              <p>Firmen mit höchstens zwei fehlenden Belegen</p>
              <ul className="analytics-nearby">
                {nearby.map(([key, count]) => (
                  <li key={key}>
                    {format(count)} · {blockerName(key)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
      <dl className="analytics-costs">
        <Stat
          label="Laufzeit"
          display={
            seconds == null
              ? "–"
              : Math.floor(seconds / 60) + " min " + (seconds % 60) + " s"
          }
        />
        <Stat
          label="Exa-Kosten, geschätzt"
          display={money(costs.estimated_usd)}
        />
        <Stat
          label="OpenRegister-Credits, reserviert"
          display={format(costs.openregister_credits_reserved)}
        />
        <Stat
          label="Exa je anrufbereitem Lead, geschätzt"
          display={money(costs.exa_usd_per_ready)}
        />
        <Stat
          label="Reservierte Credits je anrufbereitem Lead"
          display={format(costs.openregister_credits_reserved_per_ready)}
        />
      </dl>
      <TechnicalDetails result={result} stats={stats} />
    </details>
  );
}

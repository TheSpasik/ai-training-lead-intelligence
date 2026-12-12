/**
 * QUALIFICATION: Present the assessed company, source evidence, matching decisions and local
 * research actions.
 */

import { ArrowUpRight, Building2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  deleteCompany,
  reviewCompanyIdentity,
  setEmployerLink,
} from "../../lib/api.js";
import {
  callLabels,
  formatObservationDate,
  priorityNames,
  providerNames,
  signalNames,
} from "../../lib/leadLabels.js";
import { QualificationEvidence } from "./QualificationEvidence.jsx";

const number = new Intl.NumberFormat("de-DE");
const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
});
const icpLabels = {
  matched: "Bestätigt",
  review: "Mensch prüft",
  excluded: "Aussortiert",
};
const industryDiagnostics = {
  no_website: "Offizielle Website fehlt",
  fetch_failed: "Offizielle Website konnte nicht geprüft werden",
  no_usable_text: "Keine verwertbare Tätigkeitsbeschreibung gefunden",
  no_matching_category: "Keine eindeutige Branche im verfügbaren Text",
  classification_unavailable:
    "Automatische Einordnung ohne eindeutiges Ergebnis",
  js_only_or_empty_shell:
    "Im abgerufenen HTML fehlt der eigentliche Seiteninhalt",
  identity_mismatch: "Website nennt ein anderes Rechtssubjekt",
};
const businessFields = {
  seat_country: "Unternehmenssitz",
  business_description: "Unternehmensbeschreibung",
  core_activity: "Kerngeschäft",
  it_core: "IT als Kerngeschäft",
  classification_confidence: "Klassifikationssicherheit",
  industry_conflict: "Branchenprüfung",
  legal_name: "Juristischer Name",
  register_identity: "Handelsregister",
  registered_address: "Geschäftsanschrift",
  site_identity_conflict: "Abweichende Rechtseinheit im Impressum",
  parent_company: "Konzernzugehörigkeit",
  group_unclear: "Offene Konzernprüfung",
  closed: "Unternehmensstatus",
  website_industry: "Branche laut Website",
  employee_conflict: "Widersprüchliche Größenangaben",
  employee_lower_bound: "Aktuelle Größenangabe der Firma",
  keyword_match: "Beleg zum Suchbegriff",
};
const fieldNames = {
  country_code: "Land",
  name: "Firmenname",
  industry: "Branche",
  website: "Website",
  employee_count: "Mitarbeitende",
  contact_email: "Kontakt-E-Mail",
  contact_phone: "Kontakttelefon",
};

/**
 * QUALIFICATION: Render a canonical company and its evidence. Notify the parent after refresh,
 * link review, evidence changes or deletion.
 */
export function CompanyDetails({
  company,
  wikidataProfiles,
  onClose,
  onLinkChanged,
  onResearch,
  onEvidenceChanged,
}) {
  const dialog = useRef(null);
  const [qid, setQid] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [researchBusy, setResearchBusy] = useState(false);
  const [researchMessage, setResearchMessage] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const isEmployer =
    company.sources.some((source) => source.source === "arbeitnow") &&
    !company.sources.some((source) => source.source === "wikidata");
  const estimate = company.business_identity?.employee_estimate;

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  // DEDUPLICATION: Apply or remove a manually confirmed Wikidata association and reload canonical
  // profiles.
  async function updateLink(employerId, target) {
    setLinkBusy(true);
    setLinkError("");
    try {
      await setEmployerLink(employerId, target);
      onLinkChanged();
    } catch (failure) {
      setLinkError(
        failure instanceof Error
          ? failure.message
          : "Zuordnung fehlgeschlagen.",
      );
    } finally {
      setLinkBusy(false);
    }
  }

  // IDENTITY MATCHING: Record the review decision for an ambiguous legal-entity match.
  async function reviewLink(otherId, same) {
    setLinkBusy(true);
    setLinkError("");
    try {
      await reviewCompanyIdentity(company.id, otherId, same);
      onLinkChanged();
    } catch (failure) {
      setLinkError(failure.message);
    } finally {
      setLinkBusy(false);
    }
  }

  // COMPANY REFRESH: Ask the dashboard to re-research this company and replace its canonical
  // result.
  async function refreshDetails() {
    setResearchBusy(true);
    setResearchMessage("");
    try {
      await onResearch(company.id);
      setResearchMessage("Angaben erneut geprüft.");
    } catch (error) {
      setResearchMessage(error.message);
    } finally {
      setResearchBusy(false);
    }
  }

  // DATABASE: Request explicit confirmation before deleting the company and its linked local
  // evidence.
  async function removeProfile() {
    if (
      !window.confirm(
        `„${company.name}“ mit verknüpften Quellen und Stellen lokal löschen?`,
      )
    )
      return;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      await deleteCompany(company.id);
      onLinkChanged();
    } catch (error) {
      setDeleteError(error.message);
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="detail"
      aria-labelledby="company-name"
      onClose={onClose}
    >
      <div className="detail-head">
        <span className="company-icon">
          <Building2 size={21} />
        </span>
        <button
          className="icon-button"
          type="button"
          aria-label="Schließen"
          onClick={() => dialog.current?.close()}
        >
          <X size={22} />
        </button>
      </div>
      <h2 id="company-name">{company.name}</h2>
      <p className="muted">
        {company.country_code === "DE"
          ? "Deutschland"
          : (company.country_code ?? "Unternehmenssitz unbekannt")}
      </p>
      {company.is_demo && (
        <p className="demo-notice">
          Demo. Firmennamen, Websites, Kontakte und Belege sind fiktiv.
        </p>
      )}
      <dl className="profile">
        <div>
          <dt>Stadt</dt>
          <dd>
            {company.city ?? "Unbekannt"}{" "}
            {company.city_source_url && (
              <a
                href={company.city_source_url}
                target="_blank"
                rel="noreferrer"
                aria-label="Quelle der Stadt"
              >
                ↗
              </a>
            )}
          </dd>
        </div>
        <div>
          <dt>Branche</dt>
          <dd>
            {company.industries.join(", ") || "Unbekannt"}{" "}
            {company.business_identity?.industry && (
              <a
                href={company.business_identity.industry.source_url}
                target="_blank"
                rel="noreferrer"
                aria-label="Quelle der Branche"
              >
                ↗
              </a>
            )}
          </dd>
          {company.business_identity?.industry?.excerpt && (
            <small>„{company.business_identity.industry.excerpt}“</small>
          )}
          {!company.industries.length && (
            <small>
              {
                industryDiagnostics[
                  company.business_identity?.industry_diagnostic?.value
                ]
              }
            </small>
          )}
          {company.business_identity?.industry_rationale && (
            <small>
              {company.business_identity.industry_rationale.value}. Weitere
              Angaben{" "}
              {company.business_identity.industry_rationale.competing?.map(
                ({ value, source_url }) => (
                  <a
                    key={`${value}:${source_url}`}
                    href={source_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {" "}
                    {value} ↗
                  </a>
                ),
              )}
            </small>
          )}
        </div>
        <div>
          <dt>Mitarbeitende</dt>
          <dd>
            {company.employee_count_approximate && "ca. "}
            {company.employee_count === null
              ? (company.business_identity?.employee_range?.value ??
                "Unbekannt")
              : number.format(company.employee_count)}{" "}
            {company.employee_count_source_url && (
              <a
                href={company.employee_count_source_url}
                target="_blank"
                rel="noreferrer"
                aria-label="Quelle der Mitarbeiterzahl"
              >
                ↗
              </a>
            )}
          </dd>
          {company.employee_count !== null && (
            <small>
              {company.employee_count_checked_on &&
              !company.employee_count_as_of
                ? `Website geprüft am ${formatObservationDate(company.employee_count_checked_on)}`
                : formatObservationDate(company.employee_count_as_of)}
            </small>
          )}
          {estimate && (
            <small>
              Veröffentlichte Schätzung „{estimate.value}“ ·{" "}
              {estimate.observed_on
                ? formatObservationDate(estimate.observed_on)
                : "geprüft am " +
                  formatObservationDate(estimate.checked_on)}{" "}
              <a
                href={estimate.source_url}
                target="_blank"
                rel="noreferrer"
                aria-label="Quelle der veröffentlichten Schätzung"
              >
                ↗
              </a>
            </small>
          )}
          {company.business_identity?.employee_range && (
            <small>
              <a
                href={company.business_identity.employee_range.source_url}
                target="_blank"
                rel="noreferrer"
              >
                Quelle für Spanne{" "}
                {company.business_identity.employee_range.value} ↗
              </a>
            </small>
          )}
        </div>
        <div>
          <dt>Website</dt>
          <dd>
            {company.website ? (
              <a href={company.website} target="_blank" rel="noreferrer">
                {company.domain || company.website} <ArrowUpRight size={14} />
              </a>
            ) : (
              "Unbekannt"
            )}
          </dd>
        </div>
      </dl>
      {!company.is_demo && (
        <div className="detail-research">
          <button
            className="outline"
            type="button"
            disabled={researchBusy}
            onClick={() => void refreshDetails()}
          >
            {researchBusy ? "Recherche läuft …" : "Angaben recherchieren"}
          </button>
          {researchMessage && <small role="status">{researchMessage}</small>}
        </div>
      )}

      {!company.is_demo && (
        <QualificationEvidence company={company} onChange={onEvidenceChanged} />
      )}
      <section className="detail-section">
        <h3>Anrufvorbereitung</h3>
        <dl className="observations score-reasons">
          <div>
            <dt>Status</dt>
            <dd>{callLabels[company.call.status]}</dd>
          </div>
          {company.call.icp_fit && (
            <div>
              <dt>ICP-Fit</dt>
              <dd>{icpLabels[company.call.icp_fit.status]}</dd>
            </div>
          )}
          {company.call.data_completeness && (
            <div>
              <dt>Datenvollständigkeit</dt>
              <dd>
                {company.call.data_completeness.known} von{" "}
                {company.call.data_completeness.total} Feldern
              </dd>
            </div>
          )}
          <div>
            <dt>Kontaktfreigabe</dt>
            <dd>Nicht geprüft</dd>
          </div>
          <div>
            <dt>Zielrolle</dt>
            <dd>{company.call.target_role}</dd>
          </div>
          <div>
            <dt>Geschäftsführung</dt>
            <dd>
              {company.call.management?.value ?? "Unbekannt"}{" "}
              {company.call.management?.source_url && (
                <a
                  href={company.call.management.source_url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Quelle der Geschäftsführung"
                >
                  ↗
                </a>
              )}
            </dd>
          </div>
          {company.call.reasons.length > 0 && (
            <div>
              <dt>Begründung</dt>
              <dd>
                <ul>
                  {company.call.reasons.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
          {company.call.notes?.length > 0 && (
            <div>
              <dt>Hinweise</dt>
              <dd>{company.call.notes.join(" · ")}</dd>
            </div>
          )}
          {company.call.signal && (
            <div>
              <dt>Signal</dt>
              <dd>
                {company.call.signal.label}{" "}
                {!company.is_demo &&
                  [company.call.signal.url, company.call.signal.additional_url]
                    .filter(Boolean)
                    .map((url, index) => (
                      <a
                        key={url}
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Quelle ${index + 1} des Anrufsignals`}
                      >
                        {" "}
                        ↗
                      </a>
                    ))}
              </dd>
              {company.call.signal.freshness === "ongoing" && (
                <small>
                  Projektstand vom{" "}
                  {formatObservationDate(
                    company.call.signal.verified_active_at,
                  )}
                </small>
              )}
              {company.call.signal.excerpt && (
                <small>„{company.call.signal.excerpt}“</small>
              )}
            </div>
          )}
          <div>
            <dt>Opener-Hook</dt>
            <dd>
              {company.call.hook ??
                "Für einen Einstieg fehlt ein aktuelles Signal."}
            </dd>
          </div>
          {Object.entries(businessFields).map(([field, label]) => {
            const fact = company.business_identity?.[field];
            const value =
              typeof fact?.value === "boolean"
                ? fact.value
                  ? "Ja"
                  : "Nein"
                : (fact?.label ?? fact?.value);
            const links = [
              ...new Set(
                [fact?.source_url, ...(fact?.additional_sources ?? [])].filter(
                  Boolean,
                ),
              ),
            ];
            return (
              (fact || field === "it_core") && (
                <div key={field}>
                  <dt>{label}</dt>
                  <dd>
                    {value ?? "Unbekannt"}{" "}
                    {links.map((url) => (
                      <a
                        href={url}
                        key={url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Quelle für ${label}`}
                      >
                        ↗
                      </a>
                    ))}
                    {fact?.checked_at && (
                      <small>
                        {" "}
                        · Geprüft{" "}
                        {formatObservationDate(fact.checked_at.slice(0, 10))}
                      </small>
                    )}
                    {field === "keyword_match" && fact?.excerpt && (
                      <small>„{fact.excerpt}“</small>
                    )}
                  </dd>
                </div>
              )
            );
          })}
        </dl>
      </section>

      <section className="detail-section">
        <h3>
          {company.is_demo
            ? "Fiktiver Demo-Kontakt"
            : "Öffentlicher Unternehmenskontakt"}
        </h3>
        <dl className="observations score-reasons">
          <div>
            <dt>Kontakt</dt>
            <dd>{company.contact?.name ?? "Unbekannt"}</dd>
          </div>
          <div>
            <dt>Telefon</dt>
            <dd>
              {company.contact?.phone ?? "Unbekannt"}{" "}
              {company.contact?.phone_source_url && (
                <a
                  href={company.contact.phone_source_url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Quelle des Telefons"
                >
                  ↗
                </a>
              )}
              {company.contact?.phone_checked_at && (
                <small>
                  {" "}
                  · Geprüft{" "}
                  {formatObservationDate(
                    company.contact.phone_checked_at.slice(0, 10),
                  )}
                </small>
              )}
            </dd>
          </div>
          <div>
            <dt>E-Mail</dt>
            <dd>
              {company.contact?.email ?? "Unbekannt"}{" "}
              {company.contact?.email_source_url && (
                <a
                  href={company.contact.email_source_url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Quelle der E-Mail-Adresse"
                >
                  ↗
                </a>
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section className="detail-section">
        <h3>Priorisierung</h3>
        <p className="score-summary">
          <strong>{company.score.total} / 100</strong>
          <span className={`priority ${company.score.priority}`}>
            {priorityNames[company.score.priority]}
          </span>
          <span className="muted">
            {company.score.coverage}% Datenabdeckung · {company.score.version}
          </span>
        </p>
        {company.score.needs_review && company.score.priority !== "review" && (
          <p className="score-context muted">
            Die Einstufung beruht auf wenigen erfassten Angaben und kann sich
            mit weiteren Daten ändern.
          </p>
        )}
        <dl className="observations score-reasons">
          {company.score.reasons.map((reason) => (
            <div key={reason.code}>
              <dt>
                {reason.label}{" "}
                <strong>
                  {reason.points}/{reason.max_points}
                </strong>
              </dt>
              <dd>
                {reason.explanation}{" "}
                {!company.is_demo &&
                  reason.source_urls.map((url, index) => (
                    <a
                      href={url}
                      key={url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Quelle ${index + 1} für ${reason.label}`}
                    >
                      ↗
                    </a>
                  ))}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="detail-section">
        <h3>
          {company.is_demo
            ? "Fiktive Stellenanzeigen"
            : "Erfasste Stellenanzeigen"}
        </h3>
        {company.jobs.length === 0 ? (
          <p className="muted">Keine Ausschreibungen erfasst.</p>
        ) : (
          <ul className="job-list">
            {company.jobs.map((job) => (
              <li key={job.external_id}>
                {company.is_demo ? (
                  <strong>{job.title}</strong>
                ) : (
                  <a href={job.source_url} target="_blank" rel="noreferrer">
                    {job.title} <ArrowUpRight size={14} />
                  </a>
                )}
                <p className="muted">
                  {job.location} ·{" "}
                  {job.published_at
                    ? formatObservationDate(job.published_at)
                    : "Veröffentlichung undatiert"}
                  {job.active_verified_at &&
                    ` · Aktiv geprüft ${formatObservationDate(job.active_verified_at)}`}
                </p>
                {job.signals.length > 0 && (
                  <div className="job-signals">
                    {job.signals.map((signal) => (
                      <span key={signal}>{signalNames[signal]}</span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="detail-section">
        <h3>Quellen und Beobachtungen</h3>
        {isEmployer && (
          <form
            className="link-form"
            onSubmit={(event) => {
              event.preventDefault();
              void updateLink(company.id, qid.trim().toUpperCase());
            }}
          >
            <label htmlFor="link-qid">Geprüfte Zuordnung zu Wikidata</label>
            <div>
              <input
                id="link-qid"
                list="wikidata-profiles"
                required
                pattern="[Qq][1-9][0-9]*"
                maxLength={20}
                placeholder="Wikidata-QID"
                value={qid}
                onChange={(event) => setQid(event.target.value)}
              />
              <datalist id="wikidata-profiles">
                {wikidataProfiles.map((profile) => (
                  <option key={profile.qid} value={profile.qid}>
                    {profile.name}
                  </option>
                ))}
              </datalist>
              <button
                type="submit"
                className="outline"
                disabled={linkBusy || !qid.trim()}
              >
                Zuordnen
              </button>
            </div>
            <small>
              Zuordnen, sobald beide Quellen eindeutig dasselbe Unternehmen
              beschreiben.
            </small>
          </form>
        )}
        {company.business_identity?.dedup_review && (
          <>
            <h4>Mögliche Dubletten</h4>
            <ul className="linked-employers">
              {company.business_identity.dedup_review.candidates.map(
                ({ id, name }) => (
                  <li key={id}>
                    <span>
                      {name} · ID {id}
                    </span>
                    <button
                      type="button"
                      className="outline"
                      disabled={linkBusy}
                      onClick={() => void reviewLink(id, true)}
                    >
                      Gleiche Firma
                    </button>
                    <button
                      type="button"
                      className="outline"
                      disabled={linkBusy}
                      onClick={() => void reviewLink(id, false)}
                    >
                      Verschiedene Firmen
                    </button>
                  </li>
                ),
              )}
            </ul>
          </>
        )}
        {company.linked_employers.length > 0 && (
          <ul className="linked-employers">
            {company.linked_employers.map((employer) => (
              <li key={employer.id}>
                <span>
                  {providerNames[employer.source] ?? employer.source} ·{" "}
                  {employer.name} ·{" "}
                  {employer.method === "automatic" ? "Automatisch" : "Manuell"}
                </span>
                <button
                  type="button"
                  className="outline"
                  disabled={linkBusy}
                  onClick={() => void updateLink(employer.id)}
                >
                  Zuordnung aufheben
                </button>
              </li>
            ))}
          </ul>
        )}
        {linkError && (
          <p role="alert" className="notice error">
            {linkError}
          </p>
        )}
        {company.sources.map((source) => (
          <section className="source" key={source.source + source.external_id}>
            <div className="source-head">
              <a href={source.source_url} target="_blank" rel="noreferrer">
                {company.is_demo
                  ? "Offizielle Website"
                  : `${providerNames[source.source] ?? source.source} · ${source.external_id}`}{" "}
                <ArrowUpRight size={14} />
              </a>
              <span>
                {company.is_demo ? "Demo geladen" : "Geprüft"}:{" "}
                {date.format(new Date(source.last_seen_at))}
              </span>
            </div>
            <dl className="observations">
              {source.evidence.map((item) => (
                <div
                  key={JSON.stringify([
                    item.field,
                    item.value,
                    item.observed_on,
                  ])}
                >
                  <dt>{fieldNames[item.field] ?? item.field}</dt>
                  <dd>
                    {item.value}
                    {item.observed_on && (
                      <small>
                        {" "}
                        · {formatObservationDate(item.observed_on)}
                      </small>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </section>
      <section className="detail-section" aria-label="Lokale Datenverwaltung">
        <button
          type="button"
          className="outline danger-outline"
          disabled={deleteBusy || researchBusy || linkBusy}
          onClick={() => void removeProfile()}
        >
          Firmenprofil lokal löschen
        </button>
        {deleteError && (
          <p role="alert" className="notice error">
            {deleteError}
          </p>
        )}
      </section>
    </dialog>
  );
}

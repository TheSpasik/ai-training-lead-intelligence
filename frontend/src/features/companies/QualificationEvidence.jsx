/**
 * QUALIFICATION: Show individual evidence checks, explain conflicts and allow verified manual
 * observations.
 */

import { useState } from "react";
import { removeCompanyEvidence, saveCompanyEvidence } from "../../lib/api.js";

const checks = {
  seat: ["Sitz in Deutschland", "Sitz und Register im Impressum abgleichen."],
  size: [
    "Mitarbeitendenzahl im Zielbereich",
    "Eine aktuelle Zahl oder Spanne für die konkrete Rechtseinheit suchen.",
  ],
  core_activity: [
    "Passendes Kerngeschäft",
    "Unternehmenszweck, Leistungen oder Produkte prüfen.",
  ],
  office: [
    "Büro- oder Wissensarbeit",
    "Team, Aufgabenbereiche oder aktuelle Stellen prüfen.",
  ],
  signal: [
    "Aktuelles Kaufsignal",
    "Aktuelle Stellen, Weiterbildung oder interne Projekte recherchieren.",
  ],
  phone: [
    "Geschäftstelefon",
    "Im Impressum oder auf der Kontaktseite nach der Zentrale suchen.",
  ],
  integrity: [
    "Identität und Ausschlüsse geklärt",
    "Identität, Register und Konzernzugehörigkeit abgleichen.",
  ],
};
const empty = { value: "", quote: "", source_url: "", observed_on: "" };

/**
 * QUALIFICATION: Render the backend's checks and evidence for the selected company. Submit a
 * claim and excerpt for server validation and notify the parent on change.
 */
export function QualificationEvidence({ company, onChange }) {
  const [field, setField] = useState("office");
  const [draft, setDraft] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const facts = company.business_identity ?? {};
  const state = company.call.qualification_checks ?? {};
  const manual = company.manual_evidence ?? [];
  // SOURCE VALIDATION: Link each displayed eligibility check to the specific source that supports
  // it.
  const checkSources = {
    seat: facts.seat_country?.source_url,
    size: company.employee_count_source_url ?? facts.employee_range?.source_url,
    core_activity:
      facts.core_activity?.source_url ?? facts.industry?.source_url,
    office: company.call.office_evidence?.source_url,
    signal: company.call.signal?.url,
    phone: company.contact?.phone_source_url,
    integrity:
      facts.register_identity?.source_url ?? facts.legal_name?.source_url,
  };
  const missing = Object.keys(checks).find((key) => !state[key]);
  const conflicts = [
    facts.industry_conflict,
    facts.employee_conflict,
    facts.site_identity_conflict,
    facts.seat_conflict,
    facts.group_unclear,
  ].filter(Boolean);

  // SOURCE VALIDATION: Submit the quoted claim, date and source to the backend rather than
  // changing status locally.
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      onChange(await saveCompanyEvidence(company.id, field, draft));
      setDraft(empty);
      setMessage("Beleg geprüft und gespeichert.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id) {
    setBusy(true);
    setMessage("");
    try {
      onChange(await removeCompanyEvidence(company.id, id));
      setDraft(empty);
      setMessage("Beleg entfernt.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="detail-section"
      aria-labelledby="qualification-evidence"
    >
      <h3 id="qualification-evidence">Qualifikationscheck</h3>
      <ul className="qualification-checks">
        {Object.entries(checks).map(([key, [label]]) => (
          <li key={key}>
            <span>
              {label}
              {checkSources[key] && (
                <>
                  {" "}
                  <a
                    href={checkSources[key]}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={"Quelle für " + label}
                  >
                    ↗
                  </a>
                </>
              )}
            </span>
            <strong data-confirmed={Boolean(state[key])}>
              {state[key] ? "Belegt" : "Offen"}
            </strong>
          </li>
        ))}
      </ul>
      {conflicts.map(({ value, source_url }, index) => (
        <p className="qualification-conflict" key={index}>
          {value}
          {source_url && (
            <>
              {" "}
              <a href={source_url} target="_blank" rel="noreferrer">
                Quelle ↗
              </a>
            </>
          )}
        </p>
      ))}
      {missing && <p className="qualification-next">{checks[missing][1]}</p>}
      {company.call.manually_assisted && (
        <p className="qualification-next">
          Manuell ergänzte Belege fließen in die Bewertung ein.
        </p>
      )}
      {(company.call.status === "review" || manual.length > 0) && (
        <details className="manual-evidence">
          <summary>Öffentliche Belege ergänzen</summary>
          {manual.length > 0 && (
            <ul>
              {manual.map((item) => (
                <li key={item.id}>
                  <strong>
                    {
                      checks[
                        item.field === "headcount" ? "size" : item.field
                      ]?.[0]
                    }
                  </strong>
                  <span>
                    {item.value} · {item.observed_on} ·{" "}
                    <a href={item.source_url} target="_blank" rel="noreferrer">
                      Quelle ↗
                    </a>
                  </span>
                  <small>„{item.quote}“</small>
                  <div className="manual-actions">
                    <button
                      type="button"
                      className="outline"
                      disabled={busy}
                      onClick={() => {
                        setField(item.field);
                        setDraft({
                          value: item.value,
                          quote: item.quote,
                          source_url: item.source_url,
                          observed_on: item.observed_on,
                        });
                      }}
                    >
                      Bearbeiten
                    </button>
                    <button
                      type="button"
                      className="outline danger-outline"
                      disabled={busy}
                      onClick={() => void remove(item.id)}
                    >
                      Entfernen
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {company.website && (
            <form
              className="manual-evidence-form"
              onSubmit={(event) => void save(event)}
            >
              <label>
                Belegtyp
                <select
                  value={field}
                  onChange={(event) => {
                    setField(event.target.value);
                    setDraft(empty);
                  }}
                >
                  {Object.entries(checks)
                    .filter(([key]) => key !== "integrity")
                    .map(([key, [label]]) => (
                      <option
                        key={key}
                        value={key === "size" ? "headcount" : key}
                      >
                        {label}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Veröffentlichter Wert
                <input
                  required
                  maxLength={200}
                  value={draft.value}
                  onChange={(event) =>
                    setDraft({ ...draft, value: event.target.value })
                  }
                />
              </label>
              <label>
                Wörtlicher Beleg
                <textarea
                  required
                  minLength={8}
                  maxLength={380}
                  value={draft.quote}
                  onChange={(event) =>
                    setDraft({ ...draft, quote: event.target.value })
                  }
                />
              </label>
              <label>
                URL der Unternehmensseite
                <input
                  required
                  type="url"
                  maxLength={1024}
                  value={draft.source_url}
                  onChange={(event) =>
                    setDraft({ ...draft, source_url: event.target.value })
                  }
                />
              </label>
              <label>
                Beobachtungsdatum
                <input
                  required
                  type="date"
                  value={draft.observed_on}
                  onChange={(event) =>
                    setDraft({ ...draft, observed_on: event.target.value })
                  }
                />
              </label>
              <button type="submit" className="outline" disabled={busy}>
                {busy ? "Beleg wird geprüft …" : "Beleg prüfen und speichern"}
              </button>
            </form>
          )}
          {message && <p role="status">{message}</p>}
        </details>
      )}
    </section>
  );
}

/**
 * SORTING: Render directory filters and pages for the already ordered canonical company list.
 */

import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Building2,
  Search,
} from "lucide-react";
import {
  callLabels,
  priorityNames,
  providerNames,
} from "../../lib/leadLabels.js";
import { PAGE_SIZES } from "./dashboard-settings.js";

const number = new Intl.NumberFormat("de-DE");

/**
 * SORTING: Display one page of filtered rows with call status, source links and new-import
 * badges. Dispatch changes to the dashboard.
 */
export function CompanyDirectory({
  filters,
  onFilter,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  companies,
  rows,
  recentImports,
  loading,
  loadError,
  onReload,
  onSelect,
}) {
  const { search, priority, callStatus, order } = filters;
  // SORTING: Slice only the visible page. The shared ordered result remains available for full
  // filtered CSV export.
  const pageStart = page * pageSize;
  const visible = rows.slice(pageStart, pageStart + pageSize);
  return (
    <section
      className="directory"
      aria-labelledby="directory-title"
      aria-busy={loading}
    >
      <div className="directory-head">
        <h2 id="directory-title">Unternehmen</h2>
        <div className="directory-controls">
          <label className="search">
            <Search size={17} aria-hidden="true" />
            <input
              type="search"
              aria-label="Unternehmen suchen"
              placeholder="Firma, Branche oder Signal…"
              value={search}
              onChange={(event) => onFilter("search", event.target.value)}
            />
          </label>
          <select
            aria-label="Anrufstatus filtern"
            value={callStatus}
            onChange={(event) => onFilter("callStatus", event.target.value)}
          >
            <option value="all">Alle Status</option>
            <option value="ready">Anrufbereit</option>
            <option value="review">Mensch prüft</option>
          </select>
          <select
            aria-label="Priorität filtern"
            value={priority}
            onChange={(event) => onFilter("priority", event.target.value)}
          >
            <option value="all">Alle Prioritäten</option>
            {Object.entries(priorityNames).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <div className="directory-order-controls">
            <select
              aria-label="Unternehmen sortieren"
              value={order}
              onChange={(event) => onFilter("order", event.target.value)}
            >
              <option value="score">Score ↓</option>
              <option value="name">Name A–Z</option>
              <option value="name-desc">Name Z–A</option>
              <option value="newest">Neueste zuerst</option>
            </select>
            <select
              aria-label="Firmen pro Seite"
              value={pageSize}
              onChange={(event) => onPageSizeChange(Number(event.target.value))}
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size} pro Seite
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      {loading ? (
        <p className="state" role="status">
          Unternehmen werden geladen …
        </p>
      ) : loadError ? (
        <div className="state" role="alert">
          {loadError}{" "}
          <button type="button" className="secondary" onClick={onReload}>
            Erneut laden
          </button>
        </div>
      ) : visible.length === 0 ? (
        <p className="state">
          {companies.length
            ? "Keine Unternehmen gefunden."
            : "Noch keine Unternehmen gespeichert. Lade Demofirmen oder starte einen Import."}
        </p>
      ) : (
        <>
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="Unternehmenstabelle"
          >
            <table className="company-table">
              <thead>
                <tr>
                  <th scope="col">Firma</th>
                  <th scope="col">Website</th>
                  <th scope="col">Telefon</th>
                  <th scope="col" title="Optionale Zusatzangabe">
                    Geschäftsführung
                  </th>
                  <th scope="col">Signal</th>
                  <th scope="col">Quelle</th>
                  <th scope="col">Bewertung</th>
                  <th scope="col">Opener-Hook</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((company) => (
                  <tr key={company.id}>
                    <td>
                      <button
                        className="company-button"
                        type="button"
                        onClick={() => onSelect(company)}
                      >
                        <span className="company-icon">
                          <Building2 size={17} />
                        </span>
                        <span>
                          <strong>{company.name}</strong>
                          {recentImports?.has(company.id) &&
                            !company.is_demo && (
                              <small className="recent-company">
                                Neu importiert
                              </small>
                            )}
                          {company.city && <small>{company.city}</small>}
                          <small>
                            {company.is_demo && (
                              <span className="demo-badge">Demo</span>
                            )}
                            {company.sources
                              .map(
                                (source) =>
                                  providerNames[source.source] ?? source.source,
                              )
                              .join(", ")}
                          </small>
                        </span>
                      </button>
                    </td>
                    <td>
                      {company.website ? (
                        <a
                          className="table-site"
                          href={company.website}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {company.domain || company.website}{" "}
                          <ArrowUpRight size={13} />
                        </a>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="table-phone">
                      {company.contact?.phone || (
                        <span className="muted">Unbekannt</span>
                      )}
                    </td>
                    <td>
                      {company.call.management?.value ?? (
                        <span className="muted">Unbekannt</span>
                      )}
                    </td>
                    <td>
                      {company.call.signal?.label ?? (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {company.call.signal && !company.is_demo && (
                        <a
                          className="table-site"
                          href={company.call.signal.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {company.call.signal.type === "initiative"
                            ? "Meldung"
                            : company.call.signal.type === "training_benefit"
                              ? "Unternehmensseite"
                              : "Stelle"}{" "}
                          <ArrowUpRight size={13} />
                        </a>
                      )}
                      <button
                        className="source-button"
                        type="button"
                        onClick={() => onSelect(company)}
                        aria-label={`Quellen für ${company.name}`}
                      >
                        Details <ArrowRight size={15} />
                      </button>
                    </td>
                    <td>
                      <span
                        className={`priority ${company.call.status === "ready" ? "high" : company.call.status === "excluded" ? "low" : "review"}`}
                      >
                        {callLabels[company.call.status]}
                      </span>
                      <small className="table-coverage">
                        {company.score.total} / 100 Punkte
                      </small>
                    </td>
                    <td>
                      {company.call.hook ?? <span className="muted">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pagination">
            <span>
              {number.format(pageStart + 1)}–
              {number.format(pageStart + visible.length)} von{" "}
              {number.format(rows.length)}
            </span>
            <div>
              <button
                className="icon-button"
                type="button"
                aria-label="Vorherige Seite"
                disabled={page === 0}
                onClick={() => onPageChange(page - 1)}
              >
                <ArrowLeft size={16} />
              </button>
              <button
                className="icon-button"
                type="button"
                aria-label="Nächste Seite"
                disabled={pageStart + pageSize >= rows.length}
                onClick={() => onPageChange(page + 1)}
              >
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * DISCOVERY: Coordinate search, refresh, operation progress, company details and exports for the
 * live or demo directory.
 */

import {
  ArrowDownToLine,
  ArrowUpRight,
  BriefcaseBusiness,
  Building2,
  Download,
  FlaskConical,
  Layers3,
  LoaderCircle,
  RefreshCw,
  Search,
  Target,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  followDiscovery,
  followRefresh,
  loadDemoCompanies,
  listCompanies,
  researchCompanies,
} from "../../lib/api.js";
import { CompanyDetails } from "../companies/CompanyDetails.jsx";
import { FaqDialog } from "../../components/dialogs/FaqDialog.jsx";
import { NoticeDialog } from "../../components/dialogs/NoticeDialog.jsx";
import { HelpWidget } from "../../components/support/HelpWidget.jsx";
import { RunQuality } from "./RunQuality.jsx";
import { CityAutocomplete } from "./CityAutocomplete.jsx";
import { SearchTermsAutocomplete } from "./SearchTermsAutocomplete.jsx";
import { collectSearchTerms } from "./search-terms.js";
import { DiscoveryProgress } from "./DiscoveryProgress.jsx";
import { ResetDialog } from "../../components/dialogs/ResetDialog.jsx";
import { CloseImportDialog } from "../../components/dialogs/CloseImportDialog.jsx";
import { downloadCallCsv, downloadCloseCsv } from "../../lib/exportCsv.js";
import { CompanyDirectory } from "./CompanyDirectory.jsx";
import { filterCompanies } from "./company-filters.js";
import {
  DEFAULT_FILTERS,
  DEFAULT_SEARCH_LIMIT,
  PAGE_SIZES,
  SEARCH_LIMITS,
} from "./dashboard-settings.js";

const number = new Intl.NumberFormat("de-DE");
const importActions = [
  {
    mode: "discover",
    icon: ArrowDownToLine,
    label: "Neue Firmen suchen",
    title: "Firmen aus öffentlichen Quellen suchen",
  },
  {
    mode: "refresh",
    icon: RefreshCw,
    label: "Firmen aktualisieren",
    title:
      "Alle gespeicherten Unternehmen über alle Seiten erneut recherchieren",
  },
];

/**
 * DISCOVERY: Load canonical company profiles and track user operations. Keep backend assessments
 * as the source of truth for exports and qualification displays.
 */
export function Dashboard() {
  const [companies, setCompanies] = useState([]);
  const [selected, setSelected] = useState(null);
  const [region, setRegion] = useState("");
  const [city, setCity] = useState(null);
  // LIVE PROGRESS: Keep the accepted run snapshot separate from the form fields being edited.
  const [progress, setProgress] = useState(null);
  const runRequest = useRef(null);
  const [terms, setTerms] = useState([]);
  const [termDraft, setTermDraft] = useState("");
  const [discoveryForm, setDiscoveryForm] = useState(0);
  const [recentImports, setRecentImports] = useState(() => new Set());
  const [demoMode, setDemoMode] = useState(false);
  const [searchLimit, setSearchLimit] = useState(DEFAULT_SEARCH_LIMIT);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(null);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState(null);
  const [lastRun, setLastRun] = useState(null);
  const [reload, setReload] = useState(0);
  const [resetOpen, setResetOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  useEffect(() => () => runRequest.current?.abort(), []);

  useEffect(() => {
    // Cancel superseded loads so they cannot replace the results of a newer action.
    const controller = new AbortController();
    listCompanies(controller.signal)
      .then(setCompanies)
      .catch(() => {
        if (!controller.signal.aborted)
          setLoadError("Die Verbindung zum Backend ist fehlgeschlagen.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reload]);

  function reloadCompanies() {
    setLoadError("");
    setLoading(true);
    setPage(0);
    setReload((value) => value + 1);
  }

  function updateFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(0);
  }

  function changePageSize(size) {
    setPageSize(size);
    setPage(0);
  }

  // LIVE PROGRESS: Start a progress-tracked discovery or refresh, or load the isolated demo
  // fixture batch.
  async function runImport(mode) {
    let searchTerms = [];
    if (mode === "discover") {
      try {
        searchTerms = collectSearchTerms(terms, termDraft);
      } catch (error) {
        setNotice({
          title: "Suchbegriffe prüfen",
          text: error.message,
          error: true,
        });
        return;
      }
    }
    setImporting(mode);
    setNotice(null);
    const discovery = mode === "discover";
    const tracked = mode !== "demo";
    const controller = tracked ? new AbortController() : null;
    const options = Object.freeze({
      region,
      terms: Object.freeze(searchTerms),
      limit: searchLimit,
      ...(city && { municipality_id: city.id }),
    });
    const resetDiscoveryForm = () => {
      setRegion("");
      setCity(null);
      setTerms([]);
      setTermDraft("");
      setDiscoveryForm((form) => form + 1);
    };
    try {
      let result;
      if (tracked) {
        runRequest.current?.abort();
        runRequest.current = controller;
        // LIVE PROGRESS: Use the submitted form snapshot even after the accepted search clears the visible inputs.
        const id = crypto.randomUUID();
        setProgress({
          id,
          kind: discovery ? "discovery" : "refresh",
          region: city ? [city.name, city.state].join(" · ") : options.region,
          terms: options.terms,
          limit: options.limit,
          status: "running",
          started_at: new Date().toISOString(),
          operation: discovery
            ? "Firmensuche wird vorbereitet."
            : "Aktualisierung wird vorbereitet.",
        });
        const report = (update) => {
          setProgress((current) =>
            current?.id === update.id ? { ...current, ...update } : current,
          );
          if (update.result?.qualification && update.status !== "running")
            setLastRun(update.result);
        };
        result = discovery
          ? await followDiscovery(
              id,
              options,
              report,
              controller.signal,
              resetDiscoveryForm,
            )
          : await followRefresh(id, report, controller.signal);
      } else {
        result = await loadDemoCompanies();
      }
      if (result.qualification) setLastRun(result);
      if (discovery) {
        // DEDUPLICATION: Mark only newly saved canonical companies returned by the API.
        setRecentImports(new Set(result.new_company_ids ?? []));
        if (result.new_companies > 0)
          setFilters((current) => ({ ...current, order: "newest" }));
      }
      if (mode === "demo") {
        setDemoMode(true);
        setFilters(DEFAULT_FILTERS);
        setNotice({
          title: "Demofirmen geladen",
          text: `${number.format(result.companies)} Demoprofile bereit · ${number.format(result.new_companies)} neu`,
          demo: true,
        });
      }
      reloadCompanies();
    } catch (error) {
      if (controller?.signal.aborted) return;
      const text =
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : "Die Verbindung zum Backend ist fehlgeschlagen.";
      if (tracked)
        setProgress(
          (current) =>
            current && {
              ...current,
              status: "failed",
              operation: text,
              reconnecting: false,
              finished_at: current.finished_at ?? new Date().toISOString(),
            },
        );
      else setNotice({ title: "Import fehlgeschlagen", text, error: true });
    } finally {
      if (!controller?.signal.aborted) setImporting(null);
    }
  }

  // DATABASE: Switch the displayed dataset without turning demonstration profiles into live
  // records.
  function toggleDemo() {
    if (demoMode) {
      setDemoMode(false);
      setFilters(DEFAULT_FILTERS);
      setPage(0);
    } else {
      void runImport("demo");
    }
  }

  function onReset() {
    setResetOpen(false);
    setSelected(null);
    setCompanies([]);
    setLastRun(null);
    setRecentImports(new Set());
    setProgress(null);
    setDemoMode(false);
    setFilters(({ order }) => ({ ...DEFAULT_FILTERS, order }));
    setNotice({
      title: "Datenbank geleert",
      text: "Die lokale Firmenliste ist jetzt leer.",
    });
    reloadCompanies();
  }

  // COMPANY REFRESH: Replace the researched row and any linked copies using the returned canonical
  // profile.
  async function refreshCompany(id) {
    setImporting("research");
    try {
      const result = await researchCompanies(id);
      const { company } = result;
      setSelected((current) => (current?.id === id ? company : current));
      // Research can merge the selected profile into a different canonical company.
      const replaced = new Set([
        id,
        company.id,
        ...(company.linked_employers ?? []).map((employer) => employer.id),
      ]);
      setCompanies((rows) => [
        ...rows.filter((item) => !replaced.has(item.id)),
        company,
      ]);
      setPage(0);
      if (result.qualification) setLastRun(result);
    } finally {
      setImporting(null);
    }
  }

  const hasLiveCompanies = companies.some((company) => !company.is_demo);
  const busy = importing !== null || loading;
  const datasetCompanies = companies.filter(
    (company) => Boolean(company.is_demo) === demoMode,
  );
  const filtered = filterCompanies(datasetCompanies, filters);
  // CSV EXPORT: Use the full filtered order before the visible page is sliced.
  const callList = filtered.filter((item) => item.call.status === "ready");
  const jobCount = datasetCompanies.reduce(
    (total, item) => total + item.jobs.length,
    0,
  );
  const wikidataProfiles = datasetCompanies.flatMap((company) =>
    company.sources
      .filter((source) => source.source === "wikidata")
      .map((source) => ({ qid: source.external_id, name: company.name })),
  );

  return (
    <>
      <header className="topbar">
        <div className="shell bar-content">
          <a
            className="brand"
            href="/"
            aria-label="AI Training Lead Intelligence Startseite"
          >
            <Layers3 size={20} /> AI Training <span>Lead Intelligence</span>
          </a>
          <div className="providers">
            <a
              className="provider"
              href="https://www.wikidata.org/wiki/Wikidata:Main_Page"
              target="_blank"
              rel="noreferrer"
            >
              <span /> Wikidata <ArrowUpRight size={14} />
            </a>
            <a
              className="provider"
              href="https://www.arbeitnow.com/"
              target="_blank"
              rel="noreferrer"
            >
              Arbeitnow <ArrowUpRight size={14} />
            </a>
            <a
              className="provider"
              href="https://www.nomado24.de/"
              target="_blank"
              rel="noreferrer"
            >
              Nomado24 <ArrowUpRight size={14} />
            </a>
            <a
              className="provider"
              href="https://himalayas.app/"
              target="_blank"
              rel="noreferrer"
            >
              Himalayas <ArrowUpRight size={14} />
            </a>
            <a
              className="provider"
              href="https://www.workingstudentjobs.de/"
              target="_blank"
              rel="noreferrer"
            >
              WorkingStudentJobs <ArrowUpRight size={14} />
            </a>
            <button
              className="provider faq-trigger"
              type="button"
              onClick={() => setFaqOpen(true)}
            >
              FAQ
            </button>
          </div>
        </div>
      </header>
      <main className="shell content">
        <section className="intro" aria-labelledby="title">
          <div>
            <h1 id="title">Unternehmensrecherche</h1>
            <p>
              Unternehmen und Stellenanzeigen anhand prüfbarer Signale
              priorisieren.
            </p>
          </div>
          <div className="import-actions">
            {importActions.map(({ mode, icon: Icon, label, title }) => (
              <button
                key={mode}
                className={mode === "discover" ? "primary" : "outline"}
                type="button"
                title={title}
                disabled={
                  busy || demoMode || (mode === "refresh" && !hasLiveCompanies)
                }
                onClick={() => void runImport(mode)}
              >
                {mode === importing ? (
                  <LoaderCircle className="animate-spin" size={17} />
                ) : (
                  <Icon size={17} />
                )}
                {mode === importing
                  ? mode === "refresh"
                    ? "Aktualisierung läuft …"
                    : "Suche läuft …"
                  : label}
              </button>
            ))}
          </div>
        </section>

        <section
          className="discovery-filters"
          aria-label="Firmensuche eingrenzen"
        >
          <CityAutocomplete
            key={"city-" + discoveryForm}
            value={region}
            selected={city}
            onChange={(value, selected) => {
              setRegion(value);
              setCity(selected);
            }}
          />
          <SearchTermsAutocomplete
            key={"terms-" + discoveryForm}
            terms={terms}
            draft={termDraft}
            setTerms={setTerms}
            setDraft={setTermDraft}
            disabled={busy}
          />
          <label className="discovery-limit">
            Firmen pro Suche
            <select
              value={searchLimit}
              disabled={busy}
              onChange={(event) => setSearchLimit(Number(event.target.value))}
            >
              {SEARCH_LIMITS.map((limit) => (
                <option key={limit} value={limit}>
                  Bis zu {limit}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="data-tools" aria-label="Datenverwaltung">
          <div>
            <button
              className="outline"
              type="button"
              disabled={busy}
              onClick={toggleDemo}
            >
              {importing === "demo" ? (
                <LoaderCircle className="animate-spin" size={17} />
              ) : (
                <FlaskConical size={17} />
              )}
              {importing === "demo"
                ? "Demodaten werden geladen …"
                : demoMode
                  ? "Zur Live-Recherche"
                  : "Demofirmen laden"}
            </button>
            <button
              className="outline"
              type="button"
              disabled={busy || demoMode}
              title="Anrufbereite Live-Firmen mit einer Close-Testorganisation abgleichen"
              onClick={() => {
                setNotice(null);
                setCloseOpen(true);
              }}
            >
              <Upload size={17} /> In Close importieren
            </button>
            <button
              className="outline close-export"
              type="button"
              disabled={loading || !!loadError || demoMode || !filtered.length}
              title="Gefilterte Live-Unternehmen über alle Seiten exportieren"
              onClick={() => downloadCloseCsv(filtered)}
            >
              <Download size={17} /> Close CSV
            </button>
            <button
              className="outline close-export"
              type="button"
              disabled={loading || !!loadError || !callList.length}
              title="Anrufbereite Unternehmen über alle Seiten exportieren"
              onClick={() => downloadCallCsv(callList, { preserveOrder: true })}
            >
              <Download size={17} /> Anrufliste CSV
            </button>
          </div>
          <button
            className="outline danger-outline"
            type="button"
            disabled={busy}
            onClick={() => setResetOpen(true)}
          >
            <Trash2 size={17} /> Datenbank leeren
          </button>
        </section>
        {demoMode && (
          <p className="demo-notice">
            <FlaskConical size={17} /> Demonstrationsmodus. Alle Unternehmen und Belege sind fiktiv.
          </p>
        )}
        <section
          className="metrics"
          aria-label="Übersicht der gespeicherten Daten"
        >
          {[
            {
              icon: Building2,
              label: "Unternehmen",
              value: datasetCompanies.length,
            },
            {
              icon: BriefcaseBusiness,
              label: "Stellenanzeigen",
              value: jobCount,
            },
            {
              icon: Target,
              label: "Anrufbereit",
              value: datasetCompanies.filter(
                (item) => item.call.status === "ready",
              ).length,
            },
            {
              icon: Search,
              label: "Mensch prüft",
              value: datasetCompanies.filter(
                (item) => item.call.status === "review",
              ).length,
            },
          ].map(({ icon: Icon, label, value }) => (
            <div className="metric" key={label}>
              <span className="metric-icon">
                <Icon size={17} />
              </span>
              <div>
                <p>{label}</p>
                <strong>
                  {loading || loadError ? "–" : number.format(value)}
                </strong>
              </div>
            </div>
          ))}
        </section>

        {!demoMode && lastRun && (
          <RunQuality key={lastRun.run_id ?? "refresh"} result={lastRun} />
        )}
        <CompanyDirectory
          filters={filters}
          onFilter={updateFilter}
          page={page}
          pageSize={pageSize}
          recentImports={recentImports}
          onPageChange={setPage}
          onPageSizeChange={changePageSize}
          companies={datasetCompanies}
          rows={filtered}
          loading={loading}
          loadError={loadError}
          onReload={reloadCompanies}
          onSelect={setSelected}
        />
      </main>
      <footer className="app-footer">
        <div className="shell footer-content">
          <span>
            <Layers3 size={17} aria-hidden="true" /> AI Training Lead Intelligence
          </span>
          <small>Made by Illia Spasonov</small>
        </div>
      </footer>
      {selected && (
        <CompanyDetails
          key={selected.id}
          company={selected}
          wikidataProfiles={wikidataProfiles}
          onClose={() => setSelected(null)}
          onResearch={refreshCompany}
          onEvidenceChanged={(company) => {
            setSelected(company);
            setCompanies((rows) =>
              rows.map((row) => (row.id === company.id ? company : row)),
            );
            setPage(0);
          }}
          onLinkChanged={() => {
            setSelected(null);
            reloadCompanies();
          }}
        />
      )}
      {resetOpen && (
        <ResetDialog
          companyCount={companies.length}
          onClose={() => setResetOpen(false)}
          onReset={onReset}
        />
      )}
      {closeOpen && <CloseImportDialog onClose={() => setCloseOpen(false)} />}
      {progress && (
        <DiscoveryProgress
          key={progress.id}
          run={progress}
          onDismiss={() => setProgress(null)}
        />
      )}
      <HelpWidget onFaq={() => setFaqOpen(true)} />
      {faqOpen && <FaqDialog onClose={() => setFaqOpen(false)} />}
      {notice && (
        <NoticeDialog notice={notice} onClose={() => setNotice(null)} />
      )}
    </>
  );
}

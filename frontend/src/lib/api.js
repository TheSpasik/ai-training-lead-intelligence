/**
 * LIVE PROGRESS: Adapt browser actions to the local API, including reconnectable discovery and
 * refresh.
 */

function postJson(path, data) {
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

/**
 * DATABASE: Load canonical company pages until the backend returns a short batch. The abort
 * signal cancels superseded loads.
 */
export async function listCompanies(signal) {
  const companies = [];
  // API fetch batches are independent of the desktop dashboard page size.
  const limit = 100;
  while (true) {
    const response = await fetch(
      `/api/companies?limit=${limit}&offset=${companies.length}`,
      { signal },
    );
    if (!response.ok)
      throw new Error("Unternehmen konnten nicht geladen werden.");

    const page = await response.json();
    companies.push(...page);
    if (page.length < limit) return companies;
  }
}

/**
 * DEDUPLICATION: Submit a same or distinct decision for a pending company pair and return the
 * persisted decision.
 */
export async function reviewCompanyIdentity(id, otherId, same) {
  const response = await postJson(`/api/companies/${id}/identity-review`, {
    other_id: otherId,
    same,
  });
  if (!response.ok)
    throw new Error(
      "Die Entscheidung konnte nicht gespeichert werden. Aktualisiere die Firmenliste und versuche es erneut.",
    );
  return response.json();
}

/**
 * DATABASE: Seed the separate demo dataset through the backend and return its import result.
 */
export async function loadDemoCompanies() {
  const response = await postJson("/api/imports/demo", {});
  if (response.status === 409) throw new Error("Ein Import läuft bereits.");
  if (response.status === 502) {
    const failure = await response.json();
    const reason = failure.detail?.error;
    throw new Error(
      reason
        ? `Import fehlgeschlagen: ${reason}`
        : "Die Datenquelle konnte nicht geladen werden.",
    );
  }
  if (!response.ok)
    throw new Error("Der Import konnte nicht gestartet werden.");
  return response.json();
}

/**
 * REGIONAL SEARCH: Fetch catalogue suggestions for the typed fragment using the caller's abort
 * signal.
 */
export async function searchMunicipalities(query, signal) {
  const response = await fetch(
    "/api/locations?" + new URLSearchParams({ q: query }),
    { signal },
  );
  if (!response.ok) throw new Error("Ortsvorschläge nicht verfügbar.");
  return response.json();
}

/**
 * LIVE PROGRESS: Delay a poll or retry and abort immediately when the request is cancelled.
 */
function pause(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

const runEndpoints = {
  discovery: { path: "/api/imports/combined/runs", label: "Firmensuche" },
  refresh: {
    path: "/api/companies/research/runs",
    label: "Firmenaktualisierung",
  },
};

/**
 * LIVE PROGRESS: Start a run using a stable UUID, then poll until completion. Preserve the form
 * on rejected starts and ignore stale or mismatched snapshots.
 */
async function followRun(kind, id, options, report, signal, onAccepted) {
  const { path, label } = runEndpoints[kind];
  const request = (url, init) =>
    fetch(url, {
      ...init,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
  const begin = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...options, id }),
  };
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await request(path, begin);
      break;
    } catch (error) {
      if (signal.aborted || attempt === 2) throw error;
      report({ id, reconnecting: true });
      await pause(1000 * (attempt + 1), signal);
    }
  }
  if (response.status === 409) throw new Error("Ein Import läuft bereits.");
  if (response.status !== 202)
    throw new Error(`Die ${label} konnte nicht gestartet werden.`);
  signal.throwIfAborted();
  onAccepted?.();
  let interval = 0;
  while (!signal.aborted) {
    await pause(interval, signal);
    let run;
    try {
      response = await request(path + "/" + id);
      if (response.ok) run = await response.json();
    } catch (error) {
      if (signal.aborted) throw error;
    }
    if (response?.status === 404)
      throw new Error(`Die ${label} ist im Backend nicht mehr verfügbar.`);
    if (!run || run.id !== id || (run.kind && run.kind !== kind)) {
      report({ id, reconnecting: true });
      interval = 4000;
      continue;
    }
    report({ ...run, reconnecting: false });
    if (run.status === "completed") return run.result;
    if (run.status === "failed")
      throw new Error(
        run.operation ?? `Die ${label} konnte nicht abgeschlossen werden.`,
      );
    interval = 1200;
  }
  signal.throwIfAborted();
}

/**
 * LIVE PROGRESS: Start and follow a discovery using accepted search options and the supplied
 * callbacks.
 */
export const followDiscovery = (...args) => followRun("discovery", ...args);
/**
 * COMPANY REFRESH: Start and follow refresh of the complete canonical live directory.
 */
export const followRefresh = (id, report, signal) =>
  followRun("refresh", id, {}, report, signal);

/**
 * COMPANY REFRESH: Research the selected company and return the refreshed canonical response.
 */
export async function researchCompanies(companyId) {
  const response = await postJson(`/api/companies/${companyId}/research`, {});
  if (response.status === 409)
    throw new Error("Ein Import oder eine Recherche läuft bereits.");
  if (!response.ok)
    throw new Error("Die Firmenrecherche konnte nicht durchgeführt werden.");
  return response.json();
}

/**
 * SOURCE VALIDATION: Send a manually supplied observation for source verification before the
 * backend stores it.
 */
export async function saveCompanyEvidence(companyId, field, evidence) {
  const response = await fetch(
    "/api/companies/" + companyId + "/evidence/" + field,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(evidence),
    },
  );
  if (response.status === 422)
    throw new Error(
      "Der Beleg konnte auf der Unternehmensseite nicht bestätigt werden.",
    );
  if (!response.ok) throw new Error("Beleg konnte nicht gespeichert werden.");
  return response.json();
}

/**
 * SOURCE VALIDATION: Remove a previously verified manual observation from the company record.
 */
export async function removeCompanyEvidence(companyId, evidenceId) {
  const response = await fetch(
    "/api/companies/" + companyId + "/evidence/" + evidenceId,
    { method: "DELETE" },
  );
  if (!response.ok) throw new Error("Beleg konnte nicht gelöscht werden.");
  return response.json();
}

/**
 * CLOSE CRM: Read preflight information and per-scope counts without writing to Close.
 */
export async function checkCloseConnection(signal) {
  const response = await fetch("/api/close/connection", { signal });
  if (!response.ok)
    throw new Error("Die Verbindung zum Backend ist fehlgeschlagen.");
  return response.json();
}

/**
 * CLOSE CRM: Send the confirmed organization and selected scope for guarded test synchronization.
 */
export async function syncSavedCompanies(organizationId, scope) {
  const response = await postJson("/api/close/sync", {
    confirmation: "CLOSE-TEST",
    scope,
    organization_id: organizationId,
  });
  if (response.status === 409)
    throw new Error("Ein Import oder eine Recherche läuft bereits.");
  if (!response.ok)
    throw new Error("Der Close-Import konnte nicht gestartet werden.");
  return response.json();
}

/**
 * DATABASE: Submit the typed confirmation for clearing the local database.
 */
export async function clearDatabase(confirmation) {
  const response = await postJson("/api/database/reset", { confirmation });
  if (response.status === 409) throw new Error("Ein Import läuft bereits.");
  if (!response.ok)
    throw new Error("Die lokale Datenbank konnte nicht geleert werden.");
}

/**
 * DATABASE: Delete the canonical local profile after the caller has confirmed the action.
 */
export async function deleteCompany(id) {
  const response = await fetch(`/api/companies/${id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "LÖSCHEN" }),
  });
  if (response.status === 409)
    throw new Error("Ein Import oder eine Recherche läuft bereits.");
  if (!response.ok)
    throw new Error("Die Firma konnte lokal nicht gelöscht werden.");
}

/**
 * DEDUPLICATION: Set a verified source association with a Wikidata entity or remove the existing
 * link.
 */
export async function setEmployerLink(employerId, qid) {
  const response = await fetch(
    `/api/employers/${employerId}/wikidata`,
    qid
      ? {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ qid }),
        }
      : { method: "DELETE" },
  );
  if (!response.ok) {
    throw new Error(
      qid
        ? "Zuordnung fehlgeschlagen. Ist die Wikidata-QID bereits importiert?"
        : "Die Zuordnung konnte nicht aufgehoben werden.",
    );
  }
}

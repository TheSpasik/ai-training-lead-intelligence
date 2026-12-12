/**
 * LIVE PROGRESS: Keep bounded in-memory run snapshots for polling and reconnecting to discovery
 * or refresh.
 */

/**
 * LIVE PROGRESS: Finished snapshots expire after 20 minutes. Durable import diagnostics are
 * stored independently in SQLite.
 */
const retention = 20 * 60_000;
const activityLists = {
  discovery: [
    "sources",
    "identity",
    "prefilter",
    "research",
    "signals",
    "followup",
    "save",
  ],
  refresh: ["load", "verify", "update", "signals", "score", "status", "save"],
};

/**
 * LIVE PROGRESS: Return a progress store with UUID lookup, start and clear methods. A run exposes
 * publish and finish callbacks for the worker.
 */
export function discoveryProgress() {
  const runs = new Map();
  function get(id) {
    const now = Date.now();
    for (const [key, run] of runs) {
      if (run.finished_at && now - Date.parse(run.finished_at) > retention)
        runs.delete(key);
    }
    return runs.get(id);
  }
  // LIVE PROGRESS: Snapshot accepted inputs and bound the number of retained operations.
  function begin(
    id,
    { region, municipality, limit, terms = [] },
    kind = "discovery",
  ) {
    const activities = activityLists[kind];
    const refresh = kind === "refresh";
    if (runs.size >= 8) runs.delete(runs.keys().next().value);
    const run = {
      id,
      kind,
      region: municipality ? [region, municipality.state].join(" · ") : region,
      limit,
      ...(!refresh && {
        terms: [...terms],
        municipality_id: municipality?.id ?? null,
      }),
      status: "running",
      operation: refresh
        ? "Aktualisierung wird vorbereitet."
        : "Firmensuche wird vorbereitet.",
      started_at: new Date().toISOString(),
      activities: Object.fromEntries(
        activities.map((activity) => [activity, "pending"]),
      ),
      counters: {},
      events: [],
      warnings: [],
    };
    runs.set(id, run);
    return {
      // LIVE PROGRESS: Keep a short event history and cumulative counters, with deduplicated
      // provider warnings.
      publish(activity, state, message, counters, warning) {
        run.activities[activity] = state;
        if (state === "active" || state === "failed") run.operation = message;
        Object.assign(run.counters, counters);
        run.events = [
          ...run.events.slice(-11),
          { at: new Date().toISOString(), activity, message },
        ];
        if (warning && !run.warnings.includes(warning))
          run.warnings = [...run.warnings.slice(-7), warning];
      },
      // LIVE PROGRESS: Reconcile the visible terminal state with saved counts and distinguish a
      // partial source outage from a failed run.
      finish(result) {
        run.status = result.status;
        run.finished_at = new Date().toISOString();
        if (result.status === "failed") {
          for (const activity of activities) {
            if (run.activities[activity] === "active")
              run.activities[activity] = "failed";
          }
          run.operation = refresh
            ? "Die Firmen konnten nicht aktualisiert werden."
            : "Firmensuche konnte nicht abgeschlossen werden.";
        } else {
          run.partial =
            !refresh && Boolean(result.warnings?.length || run.warnings.length);
          run.operation =
            refresh && result.refresh?.scheduled === 0
              ? "Keine Live-Firmen zur Aktualisierung vorhanden."
              : run.partial
                ? "Suche mit den verfügbaren Daten abgeschlossen."
                : "Unternehmensdaten gespeichert.";
        }
        if (refresh) run.final = result.refresh;
        else if (result.status === "completed")
          run.final = {
            saved: result.companies,
            ready: result.qualification.ready,
            review: result.qualification.review,
            excluded: result.discovery.excluded,
            duplicates: result.qualification.duplicates,
          };
        run.result = result;
      },
    };
  }
  return { get, begin, clear: () => runs.clear() };
}

/**
 * ERROR HANDLING: Coordinate Wikidata requests across discovery runs and retain limited cached
 * results during provider outages.
 */

import { fetchWikidata, SourceError } from "./wikidata.js";

const clients = new WeakMap();

// CACHE: Share the queue and Retry-After cooldown across runs using the same endpoint.
/**
 * ERROR HANDLING: Wrap a configured endpoint with shared queuing, bounded retries, fallback,
 * diagnostics and cached seeds.
 */
export function wikidataQueries(config, cache, fetchImpl, report) {
  const endpoints = clients.get(fetchImpl) ?? new Map();
  clients.set(fetchImpl, endpoints);
  const endpoint = URL.parse(config.wikidataEndpoint ?? "")?.origin ?? "";
  const transport = endpoints.get(endpoint) ?? {
    queue: Promise.resolve(),
    blockedUntil: 0,
  };
  endpoints.set(endpoint, transport);
  const diagnostics = [];
  function query(category, options, { cacheKey, fallback } = {}) {
    const execute = async () => {
      const attempts = [];
      const run = (parameters, max) =>
        fetchWikidata(
          config,
          {
            ...parameters,
            attempts: max,
            onAttempt: (attempt) => attempts.push(attempt),
          },
          fetchImpl,
        );
      let failure;
      let recovered = false;
      let profiles;
      if (Date.now() < transport.blockedUntil)
        failure = { category: "deferred" };
      else {
        try {
          profiles = await run(options, fallback ? 1 : 2);
        } catch (error) {
          failure = error.diagnostic ?? { category: "invalid_query" };
          const canSimplify =
            fallback &&
            !failure.retry_after_ms &&
            failure.http_status !== 429 &&
            (failure.category === "timeout" ||
              [500, 502, 504].includes(failure.http_status));
          if (canSimplify) {
            try {
              profiles = await run(fallback, 1);
              recovered = true;
            } catch (fallbackError) {
              failure = fallbackError.diagnostic ?? {
                category: "invalid_query",
              };
            }
          }
          if (failure.retry_after_ms || failure.http_status === 429) {
            transport.blockedUntil =
              Date.now() + (failure.retry_after_ms || 30_000);
          }
        }
      }
      const live = Boolean(profiles);
      if (profiles?.length && cacheKey && !recovered)
        cache.write("wikidata:seeds", cacheKey, profiles, 1);
      if (!live && cacheKey) profiles = cache.read("wikidata:seeds", cacheKey);
      const diagnostic = {
        query: category,
        attempts: attempts.length,
        outcomes: attempts,
        profiles: live ? profiles.length : 0,
        cached_profiles: live ? 0 : (profiles?.length ?? 0),
        retry_succeeded: live && !recovered && attempts.length > 1,
        fallback_succeeded: recovered,
        status: live
          ? recovered
            ? "recovered"
            : "success"
          : profiles
            ? "cached"
            : "failed",
        ...(failure && { failure }),
      };
      diagnostics.push(diagnostic);
      report?.(diagnostic);
      if (!profiles)
        throw new SourceError("Wikidata-Abfrage nicht verfügbar.", diagnostic);
      return { profiles, advance: live && !recovered };
    };
    const requested = transport.queue.then(execute);
    transport.queue = requested.then(
      () => undefined,
      () => undefined,
    );
    return requested;
  }
  return { query, diagnostics };
}

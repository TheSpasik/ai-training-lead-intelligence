/**
 * API COSTS: Share Exa cache and cooldown across requests and account for each run separately.
 */

/**
 * ERROR HANDLING: Honor a valid Retry-After value or apply a bounded fallback based on the
 * failure.
 */
function retryTime(response, now) {
  const value = response.headers.get("retry-after");
  const delay = /^\d+$/.test(value ?? "")
    ? Number(value) * 1000
    : Date.parse(value) - now;
  const fallback = response.status === 429 ? 60_000 : 300_000;
  return (
    now +
    Math.min(86_400_000, Number.isFinite(delay) && delay > 0 ? delay : fallback)
  );
}

/**
 * API COSTS: Expose a run client with individual search and answer limits, shared cache and usage
 * estimates.
 */
export function createExaClient(
  { exaApiKey, exaEnabled = true, exaMaxSearches = 12, exaMaxAnswers = 4 },
  fetchImpl = fetch,
  now = Date.now,
) {
  let blocked;
  const searchCache = new Map();
  const enabled = Boolean(exaApiKey && exaEnabled);
  // API COSTS: Use estimates for diagnostics. The provider account remains the authority for
  // actual charges.
  const unitCost = { search: 0.004, answer: 0.005 };

  function run() {
    const counts = { search: 0, answer: 0 };
    const evidence = {};
    const limits = { search: exaMaxSearches, answer: exaMaxAnswers };
    let estimated = 0;
    let responses = 0;
    let cacheHits = 0;
    let failure = null;
    let budgetSkips = 0;
    const reasonForStatus = (status) =>
      status === 429 ? "rate_limit" : status === 402 ? "insufficient_credits" : "provider_error";
    const usable = () => enabled && (limits.search > 0 || limits.answer > 0);

    async function request(path, payload, timeout) {
      if (!enabled) return { status: null };
      if (blocked?.until > now()) return { status: blocked.status };
      if (counts[path] >= limits[path]) {
        budgetSkips++;
        return { status: null };
      }
      counts[path]++;
      try {
        const response = await fetchImpl(`https://api.exa.ai/${path}`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeout),
          headers: {
            "x-api-key": exaApiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          failure = reasonForStatus(response.status);
          if ([401, 402, 403, 429].includes(response.status)) {
            blocked = {
              status: response.status,
              until: retryTime(response, now()),
            };
          }
          await response.body?.cancel();
          return { status: response.status };
        }
        estimated += unitCost[path];
        const data = await response.json();
        responses++;
        return { status: response.status, data };
      } catch {
        failure = "provider_error";
        return { status: null };
      }
    }

    async function search(query) {
      if (!enabled) return { status: null, results: [] };
      const key = query.trim().replace(/\s+/gu, " ").toLowerCase();
      const cached = searchCache.get(key);
      if (cached?.until > now()) {
        cacheHits++;
        return cached.result;
      }
      const result = await request(
        "search",
        { query, type: "lite", numResults: 8 },
        10_000,
      );
      const outcome = {
        status: result.status,
        results: Array.isArray(result.data?.results) ? result.data.results : [],
      };
      if (result.status === 200) {
        if (searchCache.size >= 300)
          searchCache.delete(searchCache.keys().next().value);
        searchCache.set(key, { until: now() + 900_000, result: outcome });
      }
      return outcome;
    }

    async function json({ instruction, input, schema }) {
      const { status, data } = await request(
        "answer",
        {
          model: "exa",
          systemPrompt: instruction,
          query: `Perform the requested task using the supplied input as the source of facts.\nInput: ${JSON.stringify(input)}`,
          outputSchema: schema,
        },
        20_000,
      );
      return {
        status,
        value:
          data?.answer && typeof data.answer === "object"
            ? data.answer
            : undefined,
      };
    }

    function recordEvidence(provider, task, accepted, reason) {
      const current = ((evidence[provider] ??= {})[task] ??= {
        attempted: 0,
        accepted: 0,
      });
      current.attempted++;
      current.accepted += Number(accepted);
      if (!accepted && reason) {
        const rejected = (current.rejected ??= {});
        rejected[reason] = (rejected[reason] ?? 0) + 1;
      }
    }

    return {
      configured: enabled,
      canResearch: () => usable() && !(blocked?.until > now()),
      search,
      json,
      run,
      evidence,
      recordEvidence,
      summary: () => ({
        search_requests: counts.search,
        answer_requests: counts.answer,
        estimated_usd: Number(estimated.toFixed(4)),
      }),
      diagnostics: () => {
        const requests = counts.search + counts.answer;
        const cooldown = blocked?.until > now() ? reasonForStatus(blocked.status) : null;
        return {
          configured: Boolean(exaApiKey),
          enabled,
          available: !usable() || cooldown ? false : responses ? true : failure ? false : null,
          requests,
          cache_hits: cacheHits,
          issue: cooldown ?? failure,
          reason: !exaApiKey ? "missing_key" : !exaEnabled ? "disabled" : !usable() ? "zero_budget" :
            cooldown ?? (budgetSkips ? "budget_exhausted" : failure) ??
            (!requests && cacheHits ? "cached_evidence" : null),
        };
      },
    };
  }
  return run();
}

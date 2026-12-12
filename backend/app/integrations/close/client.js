/**
 * CLOSE CRM: Provide the authenticated Close request wrapper with paginated reads and
 * normalized failures.
 */

import { setTimeout as delay } from "node:timers/promises";

const api = "https://api.close.com/api/v1/";

/**
 * CLOSE CRM: Represent a Close failure using a safe code for a preflight or synchronization
 * result.
 */
export class CloseError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * CLOSE CRM: Return a request function bound to the Close API, credentials and injected
 * transport.
 */
export function createCloseClient(apiKey, fetchImpl) {
  const authorization =
    "Basic " + Buffer.from(apiKey + ":", "utf8").toString("base64");
  return async function request(path, method = "GET", data, retry = true) {
    let response;
    try {
      response = await fetchImpl(new URL(path, api), {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: authorization,
          Accept: "application/json",
          ...(data && { "Content-Type": "application/json" }),
        },
        body: data && JSON.stringify(data),
      });
    } catch {
      // ERROR HANDLING: Avoid blind write retries because the server may have applied the first request before the connection failed.
      throw new CloseError("unavailable");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const retryAfter = response.headers.get("retry-after");
      const seconds = Number(retryAfter);
      if (
        response.status === 429 &&
        retry &&
        retryAfter &&
        seconds >= 0 &&
        seconds <= 5
      ) {
        await delay(seconds * 1000);
        return request(path, method, data, false);
      }
      if ([401, 403].includes(response.status))
        throw new CloseError("authorization");
      if (response.status === 429) throw new CloseError("rate_limit");
      if (response.status >= 500) throw new CloseError("unavailable");
      throw new CloseError("rejected");
    }
    return response.json().catch(() => {
      throw new CloseError("invalid_response");
    });
  };
}

/**
 * CLOSE CRM: Read all pages in batches of 100. Reject malformed pagination so safety checks can
 * depend on a complete list.
 */
export async function listCloseObjects(request, path, parameters = {}) {
  const rows = [];
  for (let skip = 0; ; skip += 100) {
    const query = new URLSearchParams({
      ...parameters,
      _limit: "100",
      _skip: String(skip),
    });
    const page = await request(path + "?" + query);
    if (
      !Array.isArray(page?.data) ||
      typeof page.has_more !== "boolean" ||
      (page.has_more && !page.data.length)
    ) {
      throw new CloseError("invalid_response");
    }
    rows.push(...page.data);
    if (!page.has_more) return rows;
  }
}

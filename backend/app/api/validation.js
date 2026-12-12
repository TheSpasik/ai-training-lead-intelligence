/**
 * SOURCE VALIDATION: Validate incoming API options before discovery or storage uses them.
 */

import { discovery, providerImports } from "../config/lead-rules.js";
import { getMunicipality } from "../collectors/companies/german-region.js";

/**
 * SOURCE VALIDATION: Carry an input error whose message can safely be returned to the caller.
 */
export class RequestError extends Error {
  constructor(message) {
    super(message);
    this.status = 422;
  }
}

/**
 * SOURCE VALIDATION: Validate a request number against the caller's bounds and default. Throw a
 * request error for invalid values.
 */
export function integer(
  value,
  { name, min, max = Number.MAX_SAFE_INTEGER, defaultValue },
) {
  if (value === undefined && defaultValue !== undefined) return defaultValue;
  const number =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new RequestError(
      `${name} must be an integer between ${min} and ${max}.`,
    );
  }
  return number;
}

/**
 * DATABASE: Validate limit and offset for the canonical company list.
 */
export function listOptions(query) {
  return {
    limit: integer(query.limit, {
      name: "limit",
      min: 1,
      max: 100,
      defaultValue: 50,
    }),
    offset: integer(query.offset, { name: "offset", min: 0, defaultValue: 0 }),
  };
}

/**
 * DISCOVERY: Normalize source mode, region and keyword filters. Custom criteria need an explicit
 * audit request and never redefine call readiness.
 */
export function importOptions(source, body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new RequestError("Expected a JSON object.");
  const mode = body.mode ?? "discover";
  if (
    !["discover", "refresh"].includes(mode) ||
    (source !== "wikidata" && mode === "refresh")
  ) {
    throw new RequestError("Refresh is only available for Wikidata.");
  }
  const maxLimit =
    source === "combined" ? discovery.batchSize : providerImports.maxLimit;
  const options = {
    source,
    mode,
    limit: integer(body.limit, {
      name: "limit",
      min: 1,
      max: maxLimit,
      defaultValue:
        source === "combined"
          ? discovery.defaultBatchSize
          : providerImports.defaultLimit,
    }),
  };
  if (source !== "combined") return options;
  const { region = "", municipality_id, terms = [], criteria, audit } = body;
  if (typeof region !== "string" || region.length > 80)
    throw new RequestError("Region must be at most 80 characters.");
  if (
    !Array.isArray(terms) ||
    terms.length > 4 ||
    terms.some((term) => typeof term !== "string" || term.length > 50)
  ) {
    throw new RequestError(
      "Provide up to four search terms of at most 50 characters each.",
    );
  }
  if (
    criteria !== undefined &&
    (!Array.isArray(criteria) ||
      !criteria.length ||
      criteria.length > discovery.searchCriteria.length ||
      criteria.some((key) => !discovery.searchCriteria.includes(key)))
  ) {
    throw new RequestError(
      "Select one or more valid search criteria or omit criteria for the standard search.",
    );
  }
  if (criteria && audit !== true)
    throw new RequestError(
      "Custom criteria require an explicit research audit.",
    );
  const municipality =
    municipality_id === undefined
      ? undefined
      : getMunicipality(municipality_id);
  if (municipality_id !== undefined && !municipality)
    throw new RequestError("Unknown German municipality.");
  const uniqueTerms = new Map();
  for (const term of terms
    .map((value) => value.trim().normalize("NFC").replace(/\s+/gu, " "))
    .filter(Boolean)) {
    const key = term.toLocaleLowerCase("de");
    if (!uniqueTerms.has(key)) uniqueTerms.set(key, term);
  }
  return {
    ...options,
    region: municipality?.name ?? region.trim(),
    municipality,
    terms: [...uniqueTerms.values()],
    ...(criteria && { criteria: [...new Set(criteria)] }),
  };
}

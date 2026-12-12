/**
 * TARGETED RESEARCH: Find public source URLs through optional Exa search or the German MediaWiki
 * search endpoint.
 */

import { publicWebsiteUrl } from "./public-website.js";
import { normalizeName } from "../companies/wikidata.js";

/**
 * IDENTITY MATCHING: Normalize company text to a comparison key used to corroborate website and
 * employer matches.
 */
export function companyNameKey(value) {
  return normalizeName(value)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * IDENTITY MATCHING: Strip recognized legal suffixes to construct search terms, without changing
 * the registered name stored on the profile.
 */
export function stripLegalForm(value) {
  return value
    .replace(
      /\s+(?:g?gmbh(?:\s*&\s*co\.?\s*kg)?|ag|ug(?:\s*\(haftungsbeschränkt\))?|kg|se|ltd\.?|inc\.?)$/iu,
      "",
    )
    .trim();
}

/**
 * API COSTS: Wrap the optional Exa client for bounded source discovery. Results are URL
 * candidates for later verification.
 */
export function createCompanyWebSearch(exa) {
  let firstRequest;
  let blockedStatus;
  const send = async (name, terms, observe) => {
    const { status, results } = await exa.search(
      `"${name.replaceAll('"', "")}" ${terms.replace(/\s+/gu, " ")}`,
    );
    if ([400, 401, 402, 403, 429].includes(status)) blockedStatus = status;
    const urls = results
      .slice(0, 8)
      .map((result) => publicWebsiteUrl(result?.url))
      .filter(Boolean);
    const unique = [...new Map(urls.map((url) => [url.href, url])).values()];
    observe?.(status, unique);
    return unique;
  };
  return {
    get blockedStatus() {
      return blockedStatus;
    },
    async search(name, terms, observe) {
      if (!exa.configured || blockedStatus) {
        observe?.(blockedStatus ?? null, []);
        return [];
      }
      if (!firstRequest) {
        firstRequest = send(name, terms, observe);
        return firstRequest;
      }
      await firstRequest;
      if (blockedStatus) {
        observe?.(blockedStatus, []);
        return [];
      }
      return send(name, terms, observe);
    },
  };
}

/**
 * SOURCE VALIDATION: Return a public German Wikipedia candidate only when the title can be
 * matched to the company.
 */
export async function findWikipediaCompany(
  profile,
  userAgent,
  fetchImpl = fetch,
) {
  try {
    const api = new URL("https://de.wikipedia.org/w/api.php");
    const name = profile.name.replaceAll('"', "");
    const shortName = stripLegalForm(name);
    api.search = new URLSearchParams({
      action: "query",
      format: "json",
      list: "search",
      srnamespace: 0,
      srlimit: 4,
      srsearch: `intitle:"${shortName.length >= 5 ? shortName : name}"`,
    });
    const response = await fetchImpl(api, {
      redirect: "error",
      signal: AbortSignal.timeout(4200),
      headers: { "User-Agent": userAgent ?? "AITrainingLeadIntelligence/0.1" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const { query } = await response.json();
    const key = companyNameKey(name);
    const entries = Array.isArray(query?.search)
      ? query.search.filter(({ title }) => typeof title === "string")
      : [];
    const match =
      entries.find(({ title }) => companyNameKey(title) === key) ??
      (profile.domain && shortName.length >= 5
        ? entries.find(
            ({ title }) => companyNameKey(title) === companyNameKey(shortName),
          )
        : null);
    return match
      ? publicWebsiteUrl(
          `/wiki/${encodeURIComponent(match.title.replaceAll(" ", "_"))}`,
          api,
        )
      : null;
  } catch {
    return null;
  }
}

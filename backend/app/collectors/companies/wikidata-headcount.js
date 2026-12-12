/**
 * HEADCOUNT: Check cited Wikidata staffing evidence before a recorded quantity can support a
 * call-ready lead.
 */

import { isQid } from "./wikidata.js";
import { legalNameParts } from "../evidence/company-identity.js";
import { words } from "../vacancies/signals.js";
import { publicWebsiteUrl } from "../websites/public-website.js";
import { websitePageData } from "../websites/website-contacts.js";

/**
 * HEADCOUNT: Locate the claim for this employer, count and date. Return a caveat if its source
 * publishes an estimate.
 */
export async function approximateWikidataHeadcount(
  { external_id: id, name, employee_count: count, employee_count_as_of: date },
  { fetchImpl, readPage, userAgent },
) {
  if (!isQid(id) || !Number.isSafeInteger(count) || !date) return null;
  const entity = `https://www.wikidata.org/wiki/Special:EntityData/${id}.json`;
  let claims;
  try {
    const response = await fetchImpl(new URL(entity), {
      headers: { "User-Agent": userAgent ?? "AITrainingLeadIntelligence" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    claims = (await response.json()).entities?.[id]?.claims?.P1128;
  } catch {
    return null;
  }
  const sources = [
    ...new Set(
      (Array.isArray(claims) ? claims : [])
        .filter(
          (claim) =>
            claim.rank !== "deprecated" &&
            Number(claim.mainsnak?.datavalue?.value?.amount) === count &&
            claim.qualifiers?.P585?.some((item) =>
              item.datavalue?.value?.time?.slice(1).startsWith(date),
            ),
        )
        .flatMap((claim) =>
          (claim.references ?? []).flatMap(({ snaks }) =>
            (snaks?.P854 ?? []).map((ref) => ref.datavalue?.value),
          ),
        ),
    ),
  ];
  const brand = legalNameParts(name).brand;
  if (brand.length < 4) return null;
  const brandMention = words(brand.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  const urls = sources
    .map((href) => publicWebsiteUrl(href))
    .filter(Boolean)
    .slice(0, 2);
  for (const url of urls) {
    const page = await readPage(url).catch(() => null);
    if (!page) continue;
    const parsed = websitePageData(page, page.url.hostname, {
      includeEmail: false,
    });
    if (!brandMention.test(legalNameParts(parsed.heading).brand)) continue;
    const observations = parsed.headcounts.filter(
      (item) => item.count === count,
    );
    if (observations.length && observations.every((item) => item.approximate)) {
      return {
        value: "Wikidata-Referenz nennt nur eine ungefähre Mitarbeiterzahl",
        source_url: page.url.href,
        kind: "approximate_reference",
        excerpt: observations[0].context,
        count,
        observed_on: date,
        additional_sources: [`https://www.wikidata.org/wiki/${id}`],
      };
    }
  }
  return null;
}

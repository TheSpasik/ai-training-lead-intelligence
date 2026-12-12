/**
 * BUYING SIGNALS: Convert employer-controlled structured vacancies into source-attributed jobs
 * for research and refresh.
 */

import { publicWebsiteUrl, sameWebsite } from "../websites/public-website.js";
import { legalNameParts } from "../evidence/company-identity.js";
import {
  descriptionSignals,
  jobTitleKey,
  titleSignals,
  visibleJobText,
} from "./signals.js";
import { vacancySearchExcerpts } from "./search-keywords.js";
import { companyNameKey, stripLegalForm } from "../websites/web-search.js";
import { careerBoard } from "./hosted-careers.js";
import { activeJobEvidence, jobTiming } from "./job-evidence.js";
import { employerHeadcountFromVacancy } from "../evidence/headcount.js";

/**
 * SOURCE VALIDATION: Check the named employer, source URL, location and timing before recording
 * jobs. Preserve separate availability, publication and closure observations.
 */
export function companyWebsiteJobs(postings, name, website) {
  const site = publicWebsiteUrl(website);
  if (!site || !postings?.length) return [];
  const dates = (value) =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}/.test(value) &&
    Number.isFinite(Date.parse(value))
      ? new Date(value).toISOString()
      : null;
  const employer = companyNameKey(name);
  const expected = legalNameParts(name);
  const now = new Date().toISOString();
  const jobs = new Map();
  for (const {
    page,
    posting,
    single,
    hostedBoard,
    activeSource,
    closed,
  } of postings) {
    const hiring = posting.hiringOrganization?.name;
    if (typeof hiring !== "string") continue;
    const declared = legalNameParts(hiring);
    if (
      companyNameKey(hiring) !== employer &&
      (!expected.brand ||
        expected.brand !== declared.brand ||
        (expected.form && declared.form && expected.form !== declared.form))
    )
      continue;
    const reference =
      typeof posting.url === "string" && posting.url.trim()
        ? posting.url
        : single
          ? page.href
          : null;
    const url = publicWebsiteUrl(reference, page);
    if (!url || url.pathname === "/") continue;
    if (hostedBoard) {
      const board = careerBoard(url, site);
      if (
        careerBoard(page, site)?.key !== hostedBoard ||
        board?.key !== hostedBoard ||
        !board.detail
      )
        continue;
    } else if (!sameWebsite(site, page) || !sameWebsite(site, url)) continue;
    const title =
      typeof posting.title === "string"
        ? posting.title.trim().replace(/\s+/gu, " ").slice(0, 250)
        : "";
    const published_at = dates(posting.datePosted);
    const expires_at = dates(posting.validThrough);
    if (
      !title ||
      (!published_at && !activeSource && !closed && !expires_at) ||
      published_at > now
    )
      continue;
    const address = [posting.jobLocation]
      .flat()
      .map((place) => place?.address)
      .find((item) =>
        /^(?:DE|DEU|Deutschland|Germany)$/i.test(
          item?.addressCountry?.name ?? item?.addressCountry ?? "",
        ),
      );
    if (!address) continue;
    const location =
      typeof address.addressLocality === "string"
        ? address.addressLocality.trim().slice(0, 160) || "Deutschland"
        : "Deutschland";
    const external_id = `website:${url.href}:${jobTitleKey(title)}`;
    const titleTags = titleSignals(title);
    const signal_context = descriptionSignals(posting.description, titleTags);
    const previous = jobs.get(external_id);
    const closed_at = previous?.closed_at ?? (closed ? now : null);
    const observed = {
      ...previous,
      external_id,
      title,
      location,
      source_url: url.href,
      published_at: published_at ?? previous?.published_at ?? null,
      expires_at: expires_at ?? previous?.expires_at ?? null,
      closed_at,
      signals: [
        ...new Set([
          ...(previous?.signals ?? []),
          ...titleTags,
          ...Object.keys(signal_context),
        ]),
      ],
      search_excerpts: vacancySearchExcerpts(posting.description),
      signal_context: { ...previous?.signal_context, ...signal_context },
      ...(activeSource && activeJobEvidence(activeSource)),
    };
    if (
      typeof posting.description === "string" &&
      jobTiming(observed, new Date())
    ) {
      const { headcounts, employeeRanges } = employerHeadcountFromVacancy(
        visibleJobText(posting.description),
        stripLegalForm(name),
        url.href,
        observed.published_at,
        observed.active_verified_at,
      );
      if (headcounts.length)
        observed.headcounts = [...(previous?.headcounts ?? []), ...headcounts];
      if (employeeRanges.length)
        observed.employeeRanges = [
          ...(previous?.employeeRanges ?? []),
          ...employeeRanges,
        ];
    }
    jobs.set(external_id, observed);
  }
  return [...jobs.values()].slice(0, 20);
}

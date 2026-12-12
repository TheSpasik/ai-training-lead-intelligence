/**
 * COMPANY REFRESH: Revisit stored vacancies so verified availability and closure can change a
 * company's current signals.
 */

import { careerBoard } from "./hosted-careers.js";
import { activeJobEvidence, vacancyClosed } from "./job-evidence.js";
import { entities, internalHtml } from "../websites/html.js";
import { publicWebsiteUrl, sameWebsite } from "../websites/public-website.js";

/**
 * BUYING SIGNALS: Use the provider's job reference to recheck the activity of one stored
 * WorkingStudentJobs record.
 */
async function recheckStudentJob(job, id, today, fetchImpl) {
  const url = new URL(
    `https://www.workingstudentjobs.de/api/v1/jobs/${id}?ref=ai-training-lead-intelligence`,
  );
  const response = await fetchImpl(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(4500),
    headers: { Accept: "application/json" },
  });
  if ([301, 410].includes(response.status))
    return { ...job, closed_at: today.toISOString() };
  if (!response.ok) return job;
  const payload = await response.json();
  const posting = payload.data ?? payload;
  if (posting.id !== id) return job;
  const expiry = Date.parse(posting.expires_at);
  return {
    ...job,
    ...activeJobEvidence("workingstudentjobs", today),
    expires_at: Number.isFinite(expiry)
      ? new Date(expiry).toISOString()
      : job.expires_at,
  };
}

/**
 * COMPANY REFRESH: Check existing employer-bound listings using the supplied transport and
 * request budget. Preserve observations through inconclusive reads.
 */
export async function recheckKnownVacancies(
  jobs,
  companyWebsite,
  fetchImpl,
  readPage,
  today = new Date(),
  allowProviderCheck = () => true,
) {
  const site = publicWebsiteUrl(companyWebsite);
  const candidates = jobs
    .filter(({ external_id }) =>
      /^(?:website:|workingstudentjobs:[a-f0-9-]{36}$)/iu.test(external_id),
    )
    .sort((a, b) => b.signals.length - a.signals.length)
    .slice(0, 4);
  const checked = await Promise.all(
    candidates.map(async (job) => {
      try {
        if (job.external_id.startsWith("workingstudentjobs:")) {
          return allowProviderCheck()
            ? await recheckStudentJob(
                job,
                job.external_id.slice("workingstudentjobs:".length),
                today,
                fetchImpl,
              )
            : job;
        }
        const url = publicWebsiteUrl(job.source_url);
        // Stored job references have already been bound to this employer or its linked ATS tenant.
        if (
          !site ||
          !url ||
          !(sameWebsite(site, url) || careerBoard(url, site)?.detail)
        )
          return job;
        const page = await readPage(url);
        const body =
          page &&
          entities(internalHtml(page.html).replace(/<[^>]*>/gu, " ")).replace(
            /\s+/gu,
            " ",
          );
        return page && page.url.href === url.href && vacancyClosed(body)
          ? { ...job, closed_at: today.toISOString() }
          : job;
      } catch {
        return job;
      }
    }),
  );
  const byId = new Map(checked.map((job) => [job.external_id, job]));
  return jobs.map((job) => byId.get(job.external_id) ?? job);
}

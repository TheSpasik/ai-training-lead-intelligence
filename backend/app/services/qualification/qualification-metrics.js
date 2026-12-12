/**
 * QUALIFICATION: Summarize assessed companies, reasons, source coverage and provider costs for
 * the run-quality view.
 */

import { assessCompany } from "./call-list.js";
import { scoring } from "../../config/lead-rules.js";
import { qualificationBlockers } from "../research/qualification-blockers.js";

/**
 * QUALIFICATION: Count repeated reasons across all supplied profiles for blocker and exclusion
 * diagnostics.
 */
export function reasonCounts(lists) {
  const counts = {};
  for (const reasons of lists) {
    for (const reason of new Set(reasons))
      counts[reason] = (counts[reason] ?? 0) + 1;
  }
  return counts;
}

/**
 * QUALIFICATION: Return cumulative qualification counts and missing-field combinations. Each
 * funnel step retains all preceding checks.
 */
function evidenceIntersection(calls) {
  const order = [
    "seat",
    "size",
    "core_activity",
    "office",
    "signal",
    "phone",
    "integrity",
  ];
  const missing = {};
  const combinations = {};
  for (const call of calls.filter(({ status }) => status === "review")) {
    const blockers = Object.entries(qualificationBlockers(call))
      .filter(([, blocked]) => blocked)
      .map(([field]) => field);
    for (const field of blockers) missing[field] = (missing[field] ?? 0) + 1;
    if (blockers.length <= 2 && blockers.length > 0) {
      const key = blockers.join("+");
      combinations[key] = (combinations[key] ?? 0) + 1;
    }
  }
  let cohort = calls;
  const cumulative = {};
  for (const field of order) {
    cohort = cohort.filter((call) => call.qualification_checks[field]);
    cumulative[field] = cohort.length;
  }
  const researchable = calls.filter(
    ({ qualification_checks: check }) =>
      check.integrity &&
      check.seat &&
      check.size &&
      check.core_activity &&
      check.phone,
  );
  return {
    cumulative,
    verified_sme_with_phone: researchable.length,
    verified_sme_missing_signal: researchable.filter(
      ({ qualification_checks: check }) => !check.signal,
    ).length,
    verified_sme_missing_office: researchable.filter(
      ({ qualification_checks: check }) => !check.office,
    ).length,
    missing,
    nearby_combinations: combinations,
    published_office: calls.filter(
      ({ office_evidence }) =>
        office_evidence &&
        !["vacancy", "initiative"].includes(office_evidence.basis),
    ).length,
  };
}

/**
 * QUALIFICATION: Aggregate the selected cohort, findings, deduplication and provider usage. Cost
 * per ready lead is only meaningful when the cohort produced one.
 */
export function qualificationMetrics(
  companies,
  { found = companies.length, duplicates = 0, started, exa, openregister } = {},
) {
  companies = companies.map((company) =>
    company.call && company.score ? company : assessCompany(company),
  );
  const scores = companies.map(({ score }) => score);
  const calls = companies.map(({ call }) => call);
  const exclusions = calls.filter(({ status }) => status === "excluded");
  const review = calls.filter(({ status }) => status === "review");
  const ready = calls.filter(({ status }) => status === "ready").length;
  const coverage = Object.fromEntries(
    [
      "headcount",
      "industry",
      "core_activity",
      "office",
      "signal",
      "phone",
      "management",
    ].map((field) => [
      field,
      calls.filter(({ data_completeness }) => data_completeness.fields[field])
        .length,
    ]),
  );
  const share = (field) =>
    calls.length ? Math.round((100 * coverage[field]) / calls.length) : 0;
  // API COSTS: Report estimated Exa spend and reserved registry credits separately from lead
  // counts.
  const exaUsage = exa?.summary?.() ?? {
    search_requests: 0,
    answer_requests: 0,
    estimated_usd: 0,
  };
  const reserved = openregister?.credits_reserved ?? 0;
  const overlap = (call) => {
    const { core_activity, phone, signal } = call.data_completeness.fields;
    return call.search_criteria.size && core_activity && phone && signal;
  };
  const attribution = {};
  const sectors = {};
  for (const [index, company] of companies.entries()) {
    const industryKnown = calls[index].data_completeness.fields.industry;
    const sector =
      (industryKnown
        ? (company.business_identity?.industry?.value ??
          (company.industries?.length === 1 ? company.industries[0] : null))
        : null) ?? "Unbekannt";
    const sectorMetrics = (sectors[sector] ??= { companies: 0, ready: 0 });
    sectorMetrics.companies++;
    sectorMetrics.ready += Number(calls[index].status === "ready");
    for (const source of new Set(company.sources?.map((row) => row.source))) {
      const current = (attribution[source] ??= {
        saved: 0,
        ready: 0,
        size_and_signal: 0,
      });
      const call = calls[index];
      current.saved++;
      current.ready += Number(call.status === "ready");
      current.size_and_signal += Number(
        call.search_criteria.size && Boolean(call.signal),
      );
    }
  }
  return {
    found,
    unique: companies.length,
    duplicates,
    excluded: exclusions.length,
    review: review.length,
    ready,
    manually_assisted_ready: calls.filter(
      ({ status, manually_assisted }) =>
        status === "ready" && manually_assisted,
    ).length,
    ready_percent: calls.length ? Math.round((100 * ready) / calls.length) : 0,
    non_it: companies.filter(
      (company, index) =>
        calls[index].data_completeness.fields.industry &&
        !company.industries?.includes("IT und Software") &&
        company.business_identity?.it_core?.value !== true,
    ).length,
    confirmed_it: calls.filter(({ reasons }) =>
      reasons.includes("IT oder Software als Kerngeschäft"),
    ).length,
    below_medium_score: scores.filter(
      ({ total }) => total < scoring.mediumScore,
    ).length,
    industry_percent: share("industry"),
    phone_percent: share("phone"),
    management_percent: share("management"),
    headcount_percent: share("headcount"),
    coverage_counts: coverage,
    eligible_size: calls.filter((call) => call.search_criteria.size).length,
    known_core: calls.filter(
      (call) => call.data_completeness.fields.core_activity,
    ).length,
    verified_office: calls.filter((call) => call.search_criteria.office).length,
    verified_signal: calls.filter((call) => call.signal).length,
    verified_phone: calls.filter((call) => call.data_completeness.fields.phone)
      .length,
    size_signal_core_phone: calls.filter(overlap).length,
    all_mandatory: ready,
    evidence_intersection: evidenceIntersection(calls),
    ai_evidence: exa?.evidence ?? {},
    provider_attribution: attribution,
    sector_yield: sectors,
    industry_diagnostics: reasonCounts(
      companies.map(({ business_identity: facts }) =>
        [
          facts?.industry_conflict
            ? "conflicting_evidence"
            : facts?.industry_diagnostic?.value,
        ].filter(Boolean),
      ),
    ),
    excluded_reasons: reasonCounts(exclusions.map(({ reasons }) => reasons)),
    review_reasons: reasonCounts(review.map(({ reasons }) => reasons)),
    duration_ms: started == null ? null : Date.now() - started,
    api_cost: {
      ...exaUsage,
      openregister_credits_reserved: reserved,
      exa_usd_per_ready: ready
        ? Number((exaUsage.estimated_usd / ready).toFixed(4))
        : null,
      openregister_credits_reserved_per_ready: ready
        ? Number((reserved / ready).toFixed(2))
        : null,
    },
  };
}

/**
 * TARGETED RESEARCH: Translate the final assessment into missing evidence that the research
 * planner can act on.
 */

/**
 * TARGETED RESEARCH: Return flags for the unresolved mandatory checks. Management is included
 * when an explicit research criterion requires it.
 */
export function qualificationBlockers(call, criteria = []) {
  const { fields } = call.data_completeness;
  const checks = call.qualification_checks;
  return {
    headcount: !call.search_criteria.size,
    seat: !call.search_criteria.seat,
    core_activity: !(checks?.core_activity ?? fields.core_activity),
    phone: !fields.phone,
    signal: !call.signal,
    office: !call.search_criteria.office,
    group: Boolean(call.group_review),
    identity:
      !call.group_review &&
      checks &&
      !checks.integrity &&
      call.status === "review",
    management:
      criteria.includes("management") && !call.search_criteria.management,
  };
}

/**
 * TARGETED RESEARCH: Count unresolved fields so the planner can compare candidates and measure
 * progress.
 */
export function missingEvidenceCount(blockers) {
  return Object.values(blockers).filter(Boolean).length;
}

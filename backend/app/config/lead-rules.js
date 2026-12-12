/**
 * ICP FILTERING: Define a shared qualification policy and independent research limits for discovery,
 * assessment and imports.
 */

/**
 * SCORING: Version the score so exports can explain the same five weighted dimensions and
 * priority thresholds used by the dashboard.
 */
export const scoring = {
  version: "b2b-training-v1",
  // ICP FILTERING: The employee range is inclusive and shared with discovery and register searches.
  employeeRange: [5, 249],
  // HEADCOUNT: The size contribution declines linearly above the full-points ceiling.
  fullSizePointsThrough: 100,
  sizePointsAtMaximum: 5,
  // SCORING: Prefer companies under this threshold when scores tie.
  preferredSizeBelow: 100,
  maxHeadcountAgeYears: 3,
  // BUYING SIGNALS: Track publication freshness and verified availability in separate time
  // windows.
  maxJobAgeDays: 90,
  maxActiveJobAgeDays: 7,
  fullFreshnessDays: 30,
  reducedFreshnessPoints: 5,
  // BUYING SIGNALS: Rank the identified activity. Vacancy title and description evidence can earn
  // different points.
  signalPoints: {
    ai: 45,
    automation: 40,
    digitalization: 28,
    process: 28,
    erp: 22,
    team_growth: 20,
  },
  // SCORING: The five point ceilings sum to 100 and also determine the weighted evidence coverage.
  weights: {
    size: 15,
    digital: 45,
    corroboration: 15,
    training: 15,
    freshness: 10,
  },
  // SCORING: Priority combines the total with strong or corroborated signals. Technical call
  // status has its own evaluator.
  highScore: 60,
  highJobSignal: 40,
  mediumScore: 40,
  mediumJobSignal: 28,
  mediumTrainingScore: 35,
  descriptionPenalty: 5,
  minCoverage: 60,
};

/**
 * DISCOVERY: Set the default sources and separate acquisition, research and saved-profile
 * budgets.
 */
export const discovery = {
  sources: ["wikidata"],
  // DISCOVERY: The save ceiling is independent of the larger candidate research pool.
  batchSize: 100,
  defaultBatchSize: 10,
  searchCriteria: ["seat", "size", "office", "management"],
  candidates: 140,
  researched: 96,
  wikidataSeeds: 50,
  // COMPANY-FIRST: Reserve part of the nationwide research budget for company-led candidates.
  companyFirstPercent: 50,
  identityLookup: 48,
  siteChecks: 36,
  readyTargetRatio: 0.4,
  concurrency: 6,
};

// DISCOVERY: Standalone source imports have a separate default and ceiling from combined discovery.
export const providerImports = { defaultLimit: 25, maxLimit: 50 };

// ICP FILTERING: Compare confirmed classifications against the normalized sector labels.
export const excludedIndustries = new Set(["IT und Software"]);

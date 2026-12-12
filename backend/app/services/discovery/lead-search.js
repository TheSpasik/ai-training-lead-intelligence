/**
 * DISCOVERY: Combine company-first and signal-first sources, allocate research, qualify
 * candidates and return the selection for canonical storage.
 */

import { fetchJobs } from "../../collectors/vacancies/arbeitnow.js";
import { groupEmployers } from "../../collectors/vacancies/employers.js";
import { compareCompanyIdentity } from "../../collectors/evidence/company-identity.js";
import { hasNewerExactHeadcount } from "../../collectors/evidence/headcount.js";
import { createOpenRegister } from "../../collectors/companies/openregister.js";
import { fetchPublicJobs } from "../../collectors/vacancies/public-jobs.js";
import { cacheWebsitePages, publicWebsiteUrl, sameWebsite } from "../../collectors/websites/public-website.js";
import { SourceError } from "../../collectors/companies/wikidata.js";
import { wikidataQueries } from "../../collectors/companies/wikidata-queries.js";
import { approximateWikidataHeadcount } from "../../collectors/companies/wikidata-headcount.js";
import {
  fetchIndustrySeeds,
  regionalIndustryIds,
} from "../../collectors/companies/wikidata-seeds.js";
import { createCompanyWebSearch } from "../../collectors/websites/web-search.js";
import {
  knownLeadIdentities,
  lastWikidataQid,
  linkedEmployerDomains,
} from "../../storage/database.js";
import { createExaClient } from "../../integrations/ai/exa.js";
import { discovery, scoring } from "../../config/lead-rules.js";
import { reasonCounts } from "../qualification/qualification-metrics.js";
import { matchesSearchCriteria } from "../qualification/call-list.js";
import { jobTiming } from "../../collectors/vacancies/job-evidence.js";
import { keywordMatcher } from "../../collectors/vacancies/search-keywords.js";
import {
  allocateResearch,
  entryJobs,
  rankForResearch,
  screenCompanySite,
  variedSources,
  qualifyEntry,
} from "./ranking.js";
import { researchLead } from "../research/research-lead.js";
import {
  isStateSearch,
  matchesPlace,
  placeKey,
  resolveGermanHeadquarters,
} from "../../collectors/companies/german-region.js";
import {
  missingEvidenceCount,
  qualificationBlockers,
} from "../research/qualification-blockers.js";
import { researchCache } from "../../storage/research-cache.js";
import {
  candidateKey as sourceKey,
  followupSources,
  promisingProviderCandidate,
  recentCandidate,
  rememberCandidates,
  resumeCandidates,
  revisitReviewCandidates,
} from "./research-pool.js";

const publicSources = [
  ["nomado24", "Nomado24"],
  ["himalayas", "Himalayas"],
  ["jobicy", "Jobicy"],
  ["workingstudentjobs", "WorkingStudentJobs"],
  ["remotive", "Remotive"],
];

/**
 * IDENTITY MATCHING: Use a confirmed Wikidata link when present. Otherwise require one
 * unambiguous identity match among the candidate companies.
 */
function matchCompany(employer, companies, linkedQid) {
  if (linkedQid)
    return companies.find((company) => company.external_id === linkedQid);
  const matches = companies.filter(
    (company) => compareCompanyIdentity(employer, company) === "match",
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * DEDUPLICATION: Group vacancy providers at acquisition time while retaining each employer record
 * and its jobs.
 */
function groupAcrossSources(groups) {
  const result = [];
  for (const group of groups) {
    // Merge only when every attached source agrees on the employer's identity.
    const matches = result.filter(
      ({ profile, source, additionalEmployers }) =>
        source !== group.source &&
        [profile, ...additionalEmployers.map((item) => item.profile)].every(
          (item) => compareCompanyIdentity(item, group.profile) === "match",
        ),
    );
    if (
      matches.length === 1 &&
      !matches[0].additionalEmployers.some(
        ({ source }) => source === group.source,
      )
    ) {
      matches[0].additionalEmployers.push(group);
    } else {
      result.push({ ...group, additionalEmployers: [] });
    }
  }
  return result;
}

function evidenceLinks(entry) {
  const { profile, webHeadcount, webContact, businessIdentity } = entry;
  return new Map([
    ["website", profile.website],
    ["headcount", webHeadcount?.source_url],
    ["phone", webContact?.phone_source_url],
    ...Object.entries(businessIdentity ?? {}).map(([field, observation]) =>
      [field, observation?.source_url]),
    ...entryJobs(entry).map((job) => [job.external_id, job.source_url]),
  ].filter(([, url]) => url));
}

function resolvedChecks(before, after, criteria) {
  if (after.status === "excluded") return [];
  const missing = qualificationBlockers(after, criteria);
  return Object.entries(qualificationBlockers(before, criteria))
    .filter(([field, blocked]) => blocked && !missing[field])
    .map(([field]) => field);
}

function recordProviderImpact(impact, entry, before, after, criteria) {
  impact.enriched++;
  for (const field of resolvedChecks(before, after, criteria)) {
    impact.resolved_fields[field] = (impact.resolved_fields[field] ?? 0) + 1;
  }
  if (before.status === "review" && after.status === "ready") {
    impact.promotedKeys.add(sourceKey(entry));
  }
}

/**
 * DISCOVERY: Acquire leads within the requested region, terms and result limit. Use an optional
 * canonical preview and progress reporter. Return entries, source diagnostics and usage counters.
 */
export async function collectLeads(
  db,
  config,
  limit,
  fetchImpl,
  websiteLookup,
  exa = createExaClient(config, fetchImpl),
  {
    region = "",
    municipality,
    terms = [],
    criteria = [],
    preview,
    publish,
    readPage = cacheWebsitePages(),
  } = {},
) {
  publish?.("sources", "active", "Datenquellen werden abgerufen.");
  const domains = linkedEmployerDomains(db);
  const discoveryStarted = Date.now();
  const known = knownLeadIdentities(db);
  const cache = researchCache(db);
  const enabled = new Set(config.discoverySources ?? discovery.sources);
  const scoped = Boolean(region || terms.length);
  const warningSet = new Set();
  let sourcesComplete = false;
  const warn = (message) => {
    if (warningSet.has(message)) return;
    warningSet.add(message);
    publish?.(
      sourcesComplete ? "identity" : "sources",
      "active",
      message,
      undefined,
      message,
    );
  };
  const wikiWarning =
    "Wikidata-Firmensuche teilweise nicht verfügbar. Die Suche wird mit den verfügbaren Daten fortgesetzt.";
  const wikidata = wikidataQueries(config, cache, fetchImpl, ({ status }) => {
    if (status !== "success") warn(wikiWarning);
  });
  const headquarters =
    enabled.has("wikidata") &&
    (await resolveGermanHeadquarters(region, config, fetchImpl, municipality));
  const customSearch = criteria.length > 0;
  const nationwide = !region && !customSearch;
  const keyword = keywordMatcher(terms);
  const scope = municipality?.id ?? placeKey(region);
  const pool = customSearch
    ? null
    : `candidate:${scope ? scope + ":" : ""}${JSON.stringify(keyword.scope)}`;
  if (enabled.has("wikidata") && region && !headquarters)
    warn("Wikidata konnte den Suchort keinem eindeutigen Firmensitz zuordnen.");
  const cachedRows = pool ? cache.candidates(pool, 300) : [];
  const cachedCandidates = new Map(
    cachedRows
      .slice()
      .sort((a, b) => a.researchedAt - b.researchedAt)
      .flatMap((row) => row.keys.map((key) => [key, row])),
  );
  const skippedRecent = new Set();
  // CACHE: Skip recent candidates with unchanged jobs. Allow fresh evidence or a recovery window
  // to reopen them.
  const needsResearch = (entry) => {
    if (
      !recentCandidate(
        cachedCandidates,
        entry,
        entryJobs(entry),
        discoveryStarted,
      )
    )
      return true;
    skippedRecent.add(sourceKey(entry));
    return false;
  };
  const useSizeSeeds = !customSearch || criteria.includes("size");
  const wikiOptions = {
    limit: headquarters
      ? Math.min(discovery.wikidataSeeds, 30)
      : discovery.wikidataSeeds,
    requireWebsite: !customSearch,
    headquarters,
    state: !municipality && isStateSearch(region),
    requireGermanSeat: criteria.includes("seat"),
    employeeRange: useSizeSeeds ? scoring.employeeRange : null,
    includeEmail: false,
  };
  const rankEntry = (entry) => {
    const rank = rankForResearch(entry);
    if (
      terms.length &&
      (entryJobs(entry).some((job) => keyword.job(job)) ||
        (entry.profile.industries ?? []).some(keyword.match))
    )
      rank.researchRank += 20;
    if (!customSearch) return rank;
    const { call } = qualifyEntry(entry);
    const confirmed = criteria.filter(
      (key) => call.search_criteria[key],
    ).length;
    return {
      ...rank,
      researchRank:
        confirmed * 100 + Math.max(-40, Math.min(40, rank.researchRank / 5)),
    };
  };
  // ICP FILTERING: Avoid spending research resources on confirmed exclusions during standard
  // discovery. Explicit audits may still inspect them.
  const canResearch = ({ excluded }) => customSearch || !excluded.length;
  const includeVacancy = (rank) =>
    canResearch(rank) &&
    (customSearch || scoped || rank.signal || rank.canVerifyOnWebsite);
  const employeeSince = `${new Date().getUTCFullYear() - scoring.maxHeadcountAgeYears}-01-01`;
  const register = createOpenRegister(config.openRegisterApiKey, fetchImpl, {
    enabled: config.openRegisterEnabled,
    maxCredits: config.openRegisterMaxCredits,
    cache,
  });
  const registerMode = config.openRegisterMode ?? "both";
  const primaryCategory = headquarters ? "regional" : "general";
  const primaryKey = headquarters ? "regional:" + headquarters : "general";
  // COMPANY-FIRST: Build the Wikidata seed cohort using the resolved region and available
  // company-size filters.
  const generalSeeds = async () => {
    const options = {
      ...wikiOptions,
      after: customSearch
        ? lastWikidataQid(db)
        : (cache.read("wikidata:progress", primaryKey) ?? null),
    };
    const { profiles, advance } = await wikidata.query(
      primaryCategory,
      options,
      {
        cacheKey: customSearch ? undefined : primaryKey,
        fallback: { ...options, limit: 12, compact: true },
      },
    );
    if (advance && !customSearch)
      cache.write(
        "wikidata:progress",
        primaryKey,
        profiles.at(-1)?.external_id ?? null,
        90,
      );
    if (
      advance &&
      headquarters &&
      !wikiOptions.state &&
      !customSearch &&
      profiles.length < Math.min(limit, 10)
    ) {
      try {
        const regional = await wikidata.query(
          "regional_industry",
          {
            ...wikiOptions,
            employeeRange: null,
            limit: 12,
            industryIds: regionalIndustryIds,
          },
          { cacheKey: primaryKey + ":industry" },
        );
        return [
          ...new Map(
            [...profiles, ...regional.profiles].map((profile) => [
              profile.external_id,
              profile,
            ]),
          ).values(),
        ];
      } catch {
        // The size-filtered regional page remains usable.
      }
    }
    return profiles;
  };
  // The regional seed uses headquarters. Vacancy filters still use the published job location.
  // REGIONAL SEARCH: Company acquisition uses registered headquarters and vacancy acquisition uses
  // advertised job geography.
  const tasks = [
    ...(enabled.has("arbeitnow")
      ? [1, 2, 3].map((page) => [
          "arbeitnow",
          "Arbeitnow",
          fetchJobs(100, fetchImpl, domains, page, {
            includeEmail: false,
            verifiedGermanRegion: headquarters && region,
          }),
        ])
      : []),
    ...(enabled.has("wikidata") && (!region || headquarters)
      ? [["wikidata", "Wikidata-Firmensuche", generalSeeds()]]
      : []),
    ...(enabled.has("wikidata") &&
    useSizeSeeds &&
    !headquarters &&
    !customSearch &&
    !region &&
    (limit > 10 || !scoped)
      ? [
          [
            "wikidata",
            "Wikidata-Firmensuche",
            wikidata
              .query(
                "dated",
                { ...wikiOptions, employeeSince },
                {
                  cacheKey: "dated",
                  fallback: { ...wikiOptions, limit: 16, compact: true },
                },
              )
              .then(({ profiles }) => profiles),
          ],
        ]
      : []),
    ...(nationwide && enabled.has("wikidata")
      ? [
          [
            "wikidata",
            "Wikidata-Firmensuche",
            fetchIndustrySeeds(
              { ...wikiOptions, employeeSince },
              cache,
              wikidata.query,
            ),
          ],
        ]
      : []),
    ...publicSources
      .filter(([source]) => enabled.has(source))
      .map(([source, label]) => [
        source,
        label,
        fetchPublicJobs(source, fetchImpl, terms, region, () => {
          warn(label + ": Ein Teil der Suchabfragen war nicht verfügbar.");
        }),
      ]),
  ];
  const timings = [];
  // ERROR HANDLING: Let sources complete independently and carry partial failures into
  // diagnostics.
  const requests = await Promise.allSettled(
    tasks.map(async ([source, label, request], index) => {
      try {
        const rows = await request;
        publish?.("sources", "active", label + ": Abruf abgeschlossen.");
        return rows;
      } catch (error) {
        if (source !== "wikidata")
          warn(label + ": Eine Abfrage war nicht verfügbar.");
        throw error;
      } finally {
        timings[index] = Date.now() - discoveryStarted;
      }
    }),
  );
  const provider = new Map();
  for (const [index, result] of requests.entries()) {
    const [source, label] = tasks[index];
    if (!provider.has(source))
      provider.set(source, {
        label,
        rows: new Map(),
        errors: 0,
        batches: 0,
        latency: 0,
      });
    const feed = provider.get(source);
    feed.batches++;
    feed.latency = Math.max(feed.latency, timings[index]);
    if (result.status === "rejected") feed.errors++;
    else for (const item of result.value) feed.rows.set(item.external_id, item);
  }

  const companySeeds = [...(provider.get("wikidata")?.rows.values() ?? [])];
  const inRegion = (job) => matchesPlace(job.location, region, municipality);
  const accepts = (job) =>
    inRegion(job) && (!terms.length || Boolean(keyword.job(job)));
  const recheckBefore = Date.now() - 3 * 86_400_000;
  const isNew = ({ profile, jobs, source }) =>
    !known.identities.has(`${source}:${profile.external_id}`) ||
    jobs.some((job) => {
      const saved = known.jobs.get(job.external_id);
      return (
        !saved ||
        job.signals.some((signal) => !saved.signals.includes(signal)) ||
        (job.active_verified_at &&
          !(Date.parse(saved.active_verified_at) >= recheckBefore))
      );
    });
  // SIGNAL-FIRST: Group vacancy evidence by employer before applying identity and research
  // budgets.
  const rawEmployers = [...provider]
    .filter(([source]) => source !== "wikidata")
    .flatMap(([source, feed]) =>
      groupEmployers(
        [...feed.rows.values()].filter((job) => {
          const saved = known.jobs.get(job.external_id);
          const expiry = job.expires_at ?? saved?.expires_at;
          return (
            !saved?.closed_at &&
            (!expiry || Date.parse(expiry) > Date.now()) &&
            accepts(job)
          );
        }),
        source,
      ),
    );
  const groupedEmployers = groupAcrossSources(rawEmployers);
  const employers = groupedEmployers.filter(
    (entry) =>
      (isNew(entry) || entry.additionalEmployers.some(isNew)) &&
      needsResearch(entry),
  );
  const registerStarted = Date.now();
  const registerSearchAllowed = useSizeSeeds && registerMode !== "enrichment" &&
    !municipality?.ambiguous && (!isStateSearch(region) || municipality);
  // COMPANY-FIRST: Use registry search as a separate acquisition path when the configured role and
  // available credits permit it.
  const registerSeeds = registerSearchAllowed
    ? await register.discover({
          region,
          known: known.identities,
          limit: nationwide ? 12 : 5,
          preferredNames: employers
            .filter((item) => rankForResearch(item).signal)
            .map(({ profile }) => profile.name),
          includeEnrichment: registerMode !== "discovery",
      })
    : [];
  const registerLatency = Date.now() - registerStarted;
  const feedsUnavailable =
    !registerSeeds.length &&
    requests.every((result) => result.status === "rejected");
  if (feedsUnavailable && !cachedRows.length) {
    throw new SourceError("Keine Datenquelle war erreichbar.", {
      wikidata_queries: wikidata.diagnostics,
    });
  }
  publish?.("sources", "completed", "Datenquellen ausgewertet.", {
    found: rawEmployers.length + companySeeds.length + registerSeeds.length,
  });
  publish?.(
    "identity",
    "active",
    "Unternehmensidentitäten werden abgeglichen.",
    { duplicates: rawEmployers.length - groupedEmployers.length },
  );
  sourcesComplete = true;
  publish?.(
    "prefilter",
    "active",
    "ICP-Vorfilterung und Website-Prüfung gestartet.",
  );
  const preliminaries = variedSources(
    employers
      .map(rankEntry)
      .sort((a, b) => b.researchRank - a.researchRank)
      .filter(canResearch),
    8,
  );
  // A bounded homepage check helps prioritize expensive research without making an exclusion by itself.
  const sites = websiteLookup
    ? []
    : preliminaries
        .filter(
          ({ entry }) =>
            entry.profile.website ||
            entryJobs(entry).some(({ website_hint }) => website_hint),
        )
        .slice(0, discovery.siteChecks);
  for (let offset = 0; offset < sites.length; offset += discovery.concurrency) {
    const batch = sites.slice(offset, offset + discovery.concurrency);
    await Promise.all(
      batch.map(({ entry }) => screenCompanySite(entry, readPage)),
    );
    publish?.("prefilter", "active", "Websites für die Vorauswahl geprüft.", {
      screened: offset + batch.length,
    });
  }
  const rankedEmployers = employers
    .map(rankEntry)
    .sort((a, b) => b.researchRank - a.researchRank);
  const candidates = variedSources(rankedEmployers.filter(includeVacancy), 8)
    .map(({ entry }) => entry)
    .slice(
      0,
      Math.max(limit, config.discoveryCandidates ?? discovery.candidates),
    );
  const wiki = new Map(
    companySeeds.map((profile) => [profile.external_id, profile]),
  );
  if (enabled.has("wikidata") && candidates.length) {
    const linked = [
      ...new Set(
        candidates
          .map(
            ({ source, profile }) =>
              source === "arbeitnow" &&
              known.linkedQids.get(profile.external_id),
          )
          .filter(Boolean),
      ),
    ];
    const names = candidates
      .slice(0, nationwide ? discovery.identityLookup : limit > 10 ? 72 : 24)
      .filter(
        ({ source, profile }) =>
          source !== "arbeitnow" || !known.linkedQids.has(profile.external_id),
      )
      .map(({ profile }) => profile.name);
    const matches = await Promise.allSettled([
      ...[0, 24, 48]
        .filter((offset) => offset < names.length)
        .map((offset) =>
          wikidata.query("identity", {
            limit: 48,
            names: names.slice(offset, offset + 24),
            requireWebsite: true,
            includeEmail: false,
          }),
        ),
      ...[0, 50, 100]
        .filter((offset) => offset < linked.length)
        .map((offset) =>
          wikidata.query("identity", {
            limit: 50,
            qids: linked.slice(offset, offset + 50),
            includeEmail: false,
          }),
        ),
    ]);
    if (matches.some((result) => result.status === "rejected"))
      warn("Einige Wikidata-Zuordnungen konnten nicht geprüft werden.");
    for (const match of matches.flatMap(
      (result) => result.value?.profiles ?? [],
    ))
      wiki.set(match.external_id, match);
  }

  const matched = new Set();
  const matchedRegister = new Set();
  // DISCOVERY: Attach uniquely matched seeds before allocating research, with both source IDs.
  for (const seed of registerSeeds) {
    const matches = companySeeds.filter((profile) =>
      compareCompanyIdentity(seed.profile, profile) === "match");
    if (matches.length !== 1) continue;
    const [profile] = matches;
    if (registerSeeds.some((other) => other !== seed &&
        compareCompanyIdentity(other.profile, profile) === "match")) continue;
    matched.add(profile.external_id);
    seed.additionalEmployers = [{ source: "wikidata", profile, jobs: [] }];
  }
  const options = candidates.map((candidate) => {
    const { source, profile: employer, jobs, additionalEmployers } = candidate;
    const registered = registerSeeds.filter(
      ({ profile }) =>
        compareCompanyIdentity(employer, profile) === "match" &&
        additionalEmployers.every(
          (item) => compareCompanyIdentity(item.profile, profile) === "match",
        ),
    );
    if (
      registered.length === 1 &&
      !matchedRegister.has(registered[0].profile.external_id)
    ) {
      const seed = registered[0];
      matchedRegister.add(seed.profile.external_id);
      return {
        ...seed,
        jobs: [],
        additionalEmployers: [candidate, ...additionalEmployers, ...(seed.additionalEmployers ?? [])],
        siteSector: candidate.siteSector,
        siteSize: candidate.siteSize,
      };
    }
    const profile = matchCompany(
      employer,
      [...wiki.values()],
      source === "arbeitnow"
        ? known.linkedQids.get(employer.external_id)
        : null,
    );
    if (!profile || matched.has(profile.external_id)) return candidate;
    matched.add(profile.external_id);
    return source === "arbeitnow"
      ? {
          source: "wikidata",
          profile,
          employer,
          jobs,
          additionalEmployers,
          siteSector: candidate.siteSector,
          siteSize: candidate.siteSize,
        }
      : {
          source: "wikidata",
          profile,
          jobs: [],
          additionalEmployers: [candidate, ...additionalEmployers],
          siteSector: candidate.siteSector,
          siteSize: candidate.siteSize,
        };
  });
  const ranked = options
    .map(rankEntry)
    .sort((a, b) => b.researchRank - a.researchRank);
  const seedRanks = [
    ...registerSeeds.filter(
      ({ profile }) => !matchedRegister.has(profile.external_id),
    ),
    ...companySeeds
      .filter(
        (profile) =>
          !matched.has(profile.external_id) &&
          !known.identities.has(`wikidata:${profile.external_id}`),
      )
      .map((profile) => ({ source: "wikidata", profile })),
  ].map(rankEntry);
  const targets = seedRanks
    .filter(
      (rank) =>
        canResearch(rank) &&
        (customSearch ||
          rank.score.reasons[0].status === "matched" ||
          (headquarters &&
            rank.entry.profile.website &&
            rank.entry.profile.industries.length)) &&
        needsResearch(rank.entry),
    )
    .sort(
      (a, b) =>
        b.researchRank - a.researchRank ||
        Number(b.entry.source === "openregister") -
          Number(a.entry.source === "openregister") ||
        a.entry.profile.name.localeCompare(b.entry.profile.name, "de"),
    )
    .map(({ entry }) => entry);
  const eligibleVacancies = ranked.filter(
    (rank) => includeVacancy(rank) && needsResearch(rank.entry),
  );
  // Nationwide research follows evidence rank. Source diversity still applies when screening websites.
  const vacancyPool = (
    nationwide
      ? eligibleVacancies
      : variedSources(eligibleVacancies, Math.max(4, Math.floor(limit / 5)))
  ).map(({ entry }) => entry);
  // DISCOVERY: Research can inspect more candidates than the requested number of saved profiles.
  const researchLimit = Math.max(
    limit,
    config.discoveryResearch ?? discovery.researched,
  );
  const share = nationwide
    ? (config.companyFirstPercent ?? discovery.companyFirstPercent)
    : 25;
  const active = [...targets, ...vacancyPool];
  const shortage = active.length < limit;
  const exaAvailable = exa.canResearch?.() ?? exa.configured;
  const availableCredits = registerMode === "discovery" ? 0 : await register.available();
  const researchProviders = {
    website: !websiteLookup,
    exa: exaAvailable,
    register: registerMode !== "discovery" && register.canResearch,
    ollama: Boolean(config.ollamaModel),
  };
  // CACHE: Reuse recent evidence for promising candidates and find saved reviews with a genuinely
  // new research path.
  const resumed = resumeCandidates(
    cachedRows,
    known.identities,
    active,
    shortage ? limit : Math.min(5, limit),
    discoveryStarted,
    shortage ? Infinity : 2,
  );
  const revisits = revisitReviewCandidates(
    cachedRows,
    known.identities,
    active,
    researchProviders,
    discoveryStarted,
  );
  if (feedsUnavailable && !resumed.length && !revisits.length) {
    throw new SourceError("Keine Datenquelle war erreichbar.", {
      wikidata_queries: wikidata.diagnostics,
    });
  }
  const toResearch = allocateResearch(
    targets,
    vacancyPool,
    researchLimit - resumed.length - revisits.length,
    share,
  );
  const prefiltered = customSearch
    ? []
    : [
        ...new Map(
          [...rankedEmployers, ...ranked, ...seedRanks]
            .filter(({ excluded }) => excluded.length)
            .map((item) => [sourceKey(item.entry), item]),
        ).values(),
      ];
  publish?.(
    "identity",
    "completed",
    "Quellenübergreifender Abgleich abgeschlossen.",
  );
  publish?.("prefilter", "completed", "ICP-Vorfilterung abgeschlossen.", {
    excluded: prefiltered.length,
  });
  publish?.("research", "active", "Unternehmensrecherche läuft.", {
    total: resumed.length + revisits.length + toResearch.length,
    researched: 0,
  });
  const webSearch = createCompanyWebSearch(exa);
  const publicSearch = { search: async () => [] };
  const publicRegister = { research: async () => ({}) };
  // API COSTS: Keep the first full research pass on public evidence. Optional providers are
  // considered for targeted work.
  const publicConfig = { ...config, ollamaModel: "" };
  const wantedReady = Math.ceil(limit * discovery.readyTargetRatio);
  let entries;
  let checkingSignals = false;
  const researchOptions = {
    fetchImpl,
    websiteLookup,
    readPage,
    acceptsJob: accepts,
    criteria,
    onSignals: () => {
      if (!checkingSignals)
        publish?.(
          "signals",
          "active",
          "Kaufsignale werden auf aktuellen Quellen geprüft.",
        );
      checkingSignals = true;
    },
    // Industry and training evidence may match independently of a vacancy. Keep scoped
    // first-party vacancies available to qualification and apply keyword relevance at selection.
    acceptsOfficialJob: (job) => inRegion(job),
  };
  // KEYWORD MATCHING: Apply the selected terms and region to attributed evidence without
  // discarding useful first-party signal candidates early.
  const relevant = ({ entry, call }) => {
    const facts = entry.businessIdentity ?? {};
    const jobsInRegion =
      region || terms.length ? entryJobs(entry).filter(inRegion) : [];
    if (
      region &&
      facts.city?.source_url &&
      !matchesPlace(facts.city.value, region, municipality) &&
      !jobsInRegion.length
    )
      return false;
    if (!terms.length) return true;
    const fromJobs = jobsInRegion
      .filter((job) => jobTiming(job, new Date()))
      .map((job) => keyword.job(job))
      .find((match) => match?.source_url);
    const published = [
      facts.industry,
      facts.core_activity,
      facts.business_description,
      facts.training_benefit,
      facts.digital_initiative,
      call.signal && { value: call.signal.label, source_url: call.signal.url },
    ].flatMap((fact) => {
      if (
        !fact?.source_url ||
        facts.site_identity_conflict ||
        (facts.industry_conflict && fact === facts.industry)
      )
        return [];
      for (const excerpt of [fact.value, fact.excerpt]) {
        const term = keyword.match(excerpt);
        if (term)
          return [
            { term, excerpt, source_url: fact.source_url, basis: "company" },
          ];
      }
      return [];
    })[0];
    const match =
      fromJobs ?? published ?? (entry.reused ? entry.keywordMatch : null);
    if (!match) return false;
    entry.keywordMatch = match;
    entry.businessIdentity = {
      ...facts,
      keyword_match: { ...match, value: match.term },
    };
    return true;
  };
  // HEADCOUNT: Check cited Wikidata estimates before promoting a candidate without newer exact
  // local size evidence.
  const reviewedQualification = async (entry) => {
    const result = qualifyEntry(entry);
    if (
      result.call.status !== "ready" ||
      entry.source !== "wikidata" ||
      websiteLookup ||
      hasNewerExactHeadcount(
        entry.webHeadcount,
        entry.profile.employee_count_as_of,
      )
    )
      return result;
    const caveat = await approximateWikidataHeadcount(entry.profile, {
      fetchImpl,
      readPage,
      userAgent: config.wikidataUserAgent,
    });
    if (!caveat) return result;
    entry.businessIdentity = {
      ...entry.businessIdentity,
      employee_conflict: caveat,
    };
    return qualifyEntry(entry);
  };
  const fromPool = await Promise.all(
    [...resumed, ...revisits].map(reviewedQualification),
  );
  const researched = [...fromPool];
  // LIVE PROGRESS: Report provisional research counters so the dashboard can distinguish
  // investigation from final saved results.
  const reportResearch = (activity, message) => {
    const counts = { ready: 0, review: 0, excluded: prefiltered.length };
    for (const { call } of researched) counts[call.status]++;
    publish?.(activity, "active", message, {
      ...counts,
      researched: researched.length,
    });
  };
  if (fromPool.length)
    reportResearch("research", "Gespeicherte Recherchebelege erneut bewertet.");
  for (
    let offset = 0;
    offset < toResearch.length;
    offset += discovery.concurrency
  ) {
    const outcome = await Promise.all(
      toResearch
        .slice(offset, offset + discovery.concurrency)
        .map(async (entry) => {
          const started = Date.now();
          try {
            await researchLead(entry, publicConfig, {
              ...researchOptions,
              exa: { configured: false },
              webSearch: publicSearch,
              register: publicRegister,
            });
          } catch {
            // ERROR HANDLING: Mark the failed candidate and keep other researched results usable.
            entry.enrichmentFailed = true;
          }
          entry.researchMs = Date.now() - started;
          return reviewedQualification(entry);
        }),
    );
    researched.push(...outcome);
    reportResearch(
      "research",
      "Unternehmensrecherche und Signalprüfung aktualisiert.",
    );
    const matching = researched.filter(relevant);
    if (
      customSearch &&
      matching.filter(({ call }) => matchesSearchCriteria(call, criteria))
        .length >= limit
    ) {
      const selected = selectCustomMatches(matching, criteria, limit, preview);
      if (selected.unique === limit) {
        entries = selected.entries;
        break;
      }
    } else if (
      !customSearch &&
      matching.length >= limit &&
      matching.filter(({ call }) => call.status === "ready").length >=
        wantedReady
    ) {
      const selected = chooseEntries(matching, limit);
      const canonical = preview?.(selected) ?? {
        unique: selected.length,
        ready: wantedReady,
      };
      if (canonical.unique === limit && canonical.ready >= wantedReady) {
        entries = selected;
        break;
      }
    }
  }
  publish?.("research", "completed", "Unternehmensrecherche abgeschlossen.");
  const impact = {
    exa: { selected: 0, enriched: 0, resolved_fields: {}, promotedKeys: new Set() },
    openregister: { selected: 0, enriched: 0, resolved_fields: {}, promotedKeys: new Set() },
  };
  const followup = [];
  const targetMet = Boolean(entries);
  if (!entries) {
    const rankedFollowups = researched
      .map((result, index) => {
        const blockers = qualificationBlockers(result.call, criteria);
        const sources = followupSources(result.entry, blockers, researchProviders);
        const {
          size,
          core_activity: core,
          phone,
        } = result.call.qualification_checks;
        return {
          result,
          index,
          blockers,
          sources,
          verifiedSme: size && core && phone,
          missing: missingEvidenceCount(blockers),
        };
      })
      .filter(
        ({ result, missing, sources, blockers }) =>
          result.call.status === "review" &&
          missing > 0 &&
          (missing <= (nationwide ? 2 : 3) ||
            ((sources.exa || sources.register) && promisingProviderCandidate(blockers))) &&
          !result.entry.businessIdentity?.site_identity_conflict &&
          !result.entry.businessIdentity?.dedup_review &&
          Object.values(sources).some(Boolean),
      )
      .sort(
        (a, b) =>
          a.missing - b.missing ||
          Number(b.verifiedSme) - Number(a.verifiedSme) ||
          Number(b.blockers.headcount) - Number(a.blockers.headcount) ||
          b.result.score.total - a.result.score.total,
      );
    const near = rankedFollowups.filter(({ missing }) => missing <= (nationwide ? 2 : 3));
    const related = rankedFollowups.filter(({ missing }) => missing > (nationwide ? 2 : 3));
    // TARGETED RESEARCH: Give a small part of the existing budget to strong candidates with
    // several related gaps, even if the near-ready queue could fill all ten slots.
    const candidates = [...near.slice(0, 2), ...related.slice(0, 2), ...near.slice(2), ...related.slice(2)]
      .slice(0, 10);
    const enrich = async ({ result: { entry }, index, blockers, sources }) => {
      const before = researched[index].call;
      const started = Date.now();
      try {
        entry.followupFields = Object.keys(blockers).filter(
          (key) => blockers[key],
        );
        const rememberAttempt = (name, missing) => {
          const attempted = entry.researchTrail.providers;
          attempted[name] = [...new Set([...(attempted[name] ?? []),
            ...Object.keys(missing).filter((field) => missing[field])])];
        };
        const research = async (missing, { exa: ai, search, registry, ollama }) => {
          await researchLead(entry, ollama ? config : publicConfig, {
            ...researchOptions, exa: ai, webSearch: search, register: registry,
            followup: missing,
          });
          researched[index] = await reviewedQualification(entry);
        };
        // API COSTS: Apply verified register data first so Exa only sees the remaining gaps.
        const useRegister = sources.register && (!sources.exa || !entry.profile.website ||
          blockers.headcount || blockers.seat || blockers.management || blockers.group || blockers.identity);
        if (useRegister) {
          impact.openregister.selected++;
          let registerEvidence = false;
          const registry = { research: async (profile) => {
            const facts = await register.research(profile);
            registerEvidence = Boolean(facts.identity);
            return facts;
          } };
          await research(blockers, { exa: { configured: false }, search: publicSearch, registry });
          if (registerEvidence) {
            rememberAttempt("register", blockers);
            recordProviderImpact(impact.openregister, entry, before, researched[index].call, criteria);
          }
        }
        const intermediate = researched[index].call;
        const missing = qualificationBlockers(intermediate, criteria);
        const useExa = sources.exa && (exa.canResearch?.() ?? exa.configured);
        if (intermediate.status === "review" &&
            (useExa || sources.ollama || (!useRegister && sources.website))) {
          const priorLinks = evidenceLinks(entry);
          const suggested = new Set();
          let contacted = false;
          let interrupted = false;
          let accepted = false;
          let localAttempt = false;
          if (useExa) impact.exa.selected++;
          const ai = {
            ...exa, configured: useExa,
            async json(input) {
              const answer = await exa.json(input);
              contacted ||= answer.status === 200;
              interrupted ||= answer.status !== 200;
              return answer;
            },
            recordEvidence(provider, task, valid, reason) {
              exa.recordEvidence?.(provider, task, valid, reason);
              if (provider === "exa") accepted ||= valid;
              if (provider === "ollama") localAttempt = true;
            },
          };
          const search = useExa ? { search: (name, terms) => webSearch.search(name, terms, (status, urls) => {
            contacted ||= status === 200;
            interrupted ||= status !== 200;
            for (const { href } of urls) suggested.add(href);
          }) } : publicSearch;
          await research(missing, { exa: ai, search, registry: publicRegister, ollama: sources.ollama });
          if (contacted && !interrupted) rememberAttempt("exa", missing);
          if (localAttempt) rememberAttempt("ollama", missing);
          // SOURCE VALIDATION: A search hit only counts if the normal research path used its URL.
          const website = publicWebsiteUrl(entry.profile.website);
          const verifiedSearch = [...evidenceLinks(entry)].some(([field, url]) =>
            priorLinks.get(field) !== url && (suggested.has(url) ||
              (field === "website" && website && [...suggested].some((href) =>
                sameWebsite(new URL(href), website)))));
          if (accepted || verifiedSearch) {
            recordProviderImpact(impact.exa, entry, intermediate, researched[index].call, criteria);
          }
        }
      } catch {
        entry.enrichmentFailed = true;
      }
      entry.researchMs = (entry.researchMs ?? 0) + Date.now() - started;
      const after = researched[index].call;
      return {
        fields: Object.keys(blockers).filter((key) => blockers[key]),
        resumed: Boolean(entry.reused),
        resolved: resolvedChecks(before, after, criteria),
        improved:
          missingEvidenceCount(qualificationBlockers(after, criteria)) <
          missingEvidenceCount(qualificationBlockers(before, criteria)),
        ready: before.status === "review" && after.status === "ready",
      };
    };
    const parallel = availableCredits >= 11 ? 1 : 3;
    if (candidates.length)
      publish?.("followup", "active", "Vertiefte Recherche gestartet.", {
        followup: 0,
      });
    for (let offset = 0; offset < candidates.length; offset += parallel) {
      followup.push(
        ...(await Promise.all(
          candidates.slice(offset, offset + parallel).map(enrich),
        )),
      );
      reportResearch(
        "followup",
        "Vertiefte Recherche und Bewertung aktualisiert.",
      );
      publish?.("followup", "active", "Zusätzliche Belege geprüft.", {
        followup: followup.length,
      });
    }
    if (candidates.length)
      publish?.("followup", "completed", "Vertiefte Recherche abgeschlossen.");
  }
  if (checkingSignals)
    publish?.("signals", "completed", "Kaufsignale bewertet.");
  const matching = researched.filter(relevant);
  entries ??= customSearch
    ? selectCustomMatches(matching, criteria, limit, preview).entries
    : chooseEntries(matching, limit);
  publish?.(
    "save",
    "active",
    "Qualifizierung und Speicherung werden vorbereitet.",
  );
  if (pool) rememberCandidates(cache, pool, researched, entries);
  const researchedPreview =
    researched.length && preview
      ? preview(researched.map(({ entry }) => entry))
      : null;
  const researchCoverage = researchedPreview?.metrics;
  // QUALIFICATION: A provisional promotion only counts if the canonical record still qualifies.
  const summarizeImpact = ({ promotedKeys, ...metrics }) => ({
    ...metrics,
    promoted: researchedPreview?.readyBySource
      ? new Set([...promotedKeys].map((key) => researchedPreview.readyBySource.get(key)).filter(Boolean)).size
      : promotedKeys.size,
  });
  const warnings = [...warningSet];
  if (webSearch.blockedStatus)
    warnings.push(
      `Exa-Websuche nicht verfügbar (HTTP ${webSearch.blockedStatus}). Firmenwebsites und Wikipedia wurden weiter geprüft.`,
    );
  const openregister = register.summary();
  if (openregister.enabled && !registerSearchAllowed) {
    openregister.discovery_reason = registerMode === "enrichment" || !useSizeSeeds
      ? "discovery_disabled" : "regional_scope";
  }
  if (openregister.issue) warnings.push(`OpenRegister: ${openregister.issue}.`);
  const exaDiagnostics = exa.diagnostics?.();
  const idleReason = (selected) => targetMet ? "target_met" :
    selected ? "no_new_evidence" : "no_suitable_candidates";
  return {
    entries,
    warnings,
    positive: entries.filter((entry) =>
      ["high", "medium"].includes(qualifyEntry(entry).score.priority),
    ).length,
    openregister,
    discovery: {
      found: rawEmployers.length + companySeeds.length + registerSeeds.length,
      keyword_matches: terms.length ? matching.length : null,
      wikidata_queries: wikidata.diagnostics,
      source_grouped:
        groupedEmployers.length + companySeeds.length + registerSeeds.length,
      prefiltered: prefiltered.length,
      screened: sites.length,
      researched: researched.length,
      freshly_researched: researched.length - fromPool.length,
      reused: fromPool.length,
      skipped_recent: skippedRecent.size,
      allocation: Object.fromEntries(
        ["company", "signal"].map((path) => {
          const cohort = researched.filter(
            ({ entry }) => entry.researchPath === path,
          );
          return [
            path,
            {
              researched: cohort.length,
              ready: cohort.filter(({ call }) => call.status === "ready")
                .length,
            },
          ];
        }),
      ),
      researched_ready:
        researchCoverage?.ready ??
        researched.filter(({ call }) => call.status === "ready").length,
      researched_unique:
        researchCoverage?.unique ??
        new Set(researched.map(({ entry }) => sourceKey(entry))).size,
      researched_funnel: researchCoverage && {
        eligible_size: researchCoverage.eligible_size,
        verified_signal: researchCoverage.verified_signal,
        known_core: researchCoverage.known_core,
        non_it: researchCoverage.non_it,
        verified_phone: researchCoverage.verified_phone,
        verified_office: researchCoverage.verified_office,
        industry_percent: researchCoverage.industry_percent,
        management_percent: researchCoverage.management_percent,
        all_mandatory: researchCoverage.all_mandatory,
        evidence_intersection: researchCoverage.evidence_intersection,
        provider_attribution: researchCoverage.provider_attribution,
        sector_yield: researchCoverage.sector_yield,
      },
      followup: {
        attempted: followup.length,
        improved: followup.filter((item) => item.improved).length,
        resumed: followup.filter((item) => item.resumed).length,
        ready: followup.filter((item) => item.ready).length,
        requested_fields: reasonCounts(followup.map((item) => item.fields)),
        resolved_fields: reasonCounts(followup.map((item) => item.resolved)),
      },
      optional_providers: {
        exa: { ...exaDiagnostics, ...exa.summary?.(), ...summarizeImpact(impact.exa), discovered: 0,
          reason: exaDiagnostics?.reason ??
            (!exaDiagnostics?.requests ? idleReason(impact.exa.selected) : null) },
        openregister: { ...openregister, ...summarizeImpact(impact.openregister), discovered: registerSeeds.length,
          reason: openregister.reason ??
            (!openregister.data_requests ?
              idleReason(impact.openregister.selected) : null) },
      },
      providers: Object.fromEntries(
        [
          ...provider,
          ...(registerSeeds.length
            ? [
                [
                  "openregister",
                  {
                    batches: 1,
                    errors: 0,
                    rows: new Map(
                      registerSeeds.map(({ profile }) => [
                        profile.external_id,
                        profile,
                      ]),
                    ),
                    latency: registerLatency,
                  },
                ],
              ]
            : []),
        ].map(([source, feed]) => [
          source,
          {
            batches:
              source === "wikidata"
                ? wikidata.diagnostics.length
                : feed.batches,
            failed_batches:
              source === "wikidata"
                ? wikidata.diagnostics.filter(({ status }) =>
                    ["cached", "failed"].includes(status),
                  ).length
                : feed.errors,
            returned: feed.rows.size,
            acquisition_ms: feed.latency,
            candidates:
              source === "wikidata"
                ? companySeeds.length
                : source === "openregister"
                  ? registerSeeds.length
                  : rawEmployers.filter((entry) => entry.source === source)
                      .length,
            grouped:
              source === "wikidata"
                ? companySeeds.length
                : source === "openregister"
                  ? registerSeeds.length
                  : groupedEmployers.filter((entry) => entry.source === source)
                      .length,
            researched: researched.filter(
              ({ entry }) => entry.source === source,
            ).length,
            research_ms: researched
              .filter(({ entry }) => entry.source === source)
              .reduce((sum, { entry }) => sum + (entry.researchMs ?? 0), 0),
            eligible_size: researched.filter(
              ({ entry, call }) =>
                entry.source === source && call.qualification_checks.size,
            ).length,
            eligible_core: researched.filter(
              ({ entry, call }) =>
                entry.source === source &&
                call.qualification_checks.core_activity,
            ).length,
            verified_office: researched.filter(
              ({ entry, call }) =>
                entry.source === source && call.qualification_checks.office,
            ).length,
            verified_signals: researched.filter(
              ({ entry, call }) =>
                entry.source === source && call.qualification_checks.signal,
            ).length,
            excluded: researched.filter(
              ({ entry, call }) =>
                entry.source === source && call.status === "excluded",
            ).length,
            verified_size_and_signal: researched.filter(
              ({ entry, call }) =>
                entry.source === source &&
                call.search_criteria.size &&
                call.signal,
            ).length,
            websites: researched.filter(
              ({ entry }) => entry.source === source && entry.profile.website,
            ).length,
            blockers: reasonCounts(
              researched
                .filter(
                  ({ entry, call }) =>
                    entry.source === source && call.status === "review",
                )
                .map(({ call }) => call.reasons),
            ),
            ready: researched.filter(
              ({ entry, call }) =>
                entry.source === source && call.status === "ready",
            ).length,
          },
        ]),
      ),
      excluded:
        prefiltered.length +
        researched.filter(({ call }) => call.status === "excluded").length,
      enrichment_failures: researched.filter(
        ({ entry }) => entry.enrichmentFailed,
      ).length,
      excluded_reasons: reasonCounts([
        ...prefiltered.map(({ excluded }) => excluded),
        ...researched
          .filter(({ call }) => call.status === "excluded")
          .map(({ call }) => call.reasons),
      ]),
      review_reasons: reasonCounts(
        researched
          .filter(({ call }) => call.status === "review")
          .map(({ call }) => call.reasons),
      ),
    },
    websites: entries.filter((entry) => entry.profile.website).length,
    with_headcounts: entries.filter(
      ({ profile, webHeadcount, businessIdentity }) =>
        profile.employee_count != null ||
        webHeadcount ||
        businessIdentity?.employee_range,
    ).length,
    with_contacts: entries.filter(
      ({ profile, employer, webContact }) =>
        webContact?.email ||
        webContact?.phone ||
        [profile, employer].some((item) =>
          item?.evidence.some(({ field }) => field.startsWith("contact_")),
        ),
    ).length,
  };
}

/**
 * ICP FILTERING: Apply explicit research criteria to previewed canonical records. A merge can add
 * or invalidate evidence before final selection.
 */
function selectCustomMatches(researched, criteria, limit, preview) {
  let eligible = researched.filter(({ call }) =>
    matchesSearchCriteria(call, criteria),
  );
  // A merge can change the evidence. Recheck the canonical record before saving it.
  while (eligible.length) {
    const entries = chooseEntries(eligible, limit, true);
    if (!preview) return { entries, unique: entries.length };
    const { unique, matchedKeys } = preview(entries);
    const rejectedKeys = new Set(
      entries.map(sourceKey).filter((key) => !matchedKeys.has(key)),
    );
    if (!rejectedKeys.size) return { entries, unique };
    eligible = eligible.filter(
      ({ entry }) => !rejectedKeys.has(sourceKey(entry)),
    );
  }
  return { entries: [], unique: 0 };
}

/**
 * QUALIFICATION: Give call-ready candidates first claim, then consider review leads with the
 * strongest evidence. Explicit audits can retain a small exclusion sample.
 */
function chooseEntries(researched, limit, includeExcluded = false) {
  const byScore = (a, b) =>
    b.score.total - a.score.total ||
    Number(b.score.preferred_size) - Number(a.score.preferred_size) ||
    a.entry.profile.name.localeCompare(b.entry.profile.name, "de");
  const ready = researched
    .filter(({ call }) => call.status === "ready")
    .sort(byScore)
    .slice(0, limit);
  const nearReady = ({ call }) => {
    const fields = call.data_completeness.fields;
    return (
      3 * Number(call.search_criteria.size) +
      3 * Number(fields.signal) +
      2 * Number(fields.phone) +
      Number(call.search_criteria.office) +
      Number(fields.core_activity)
    );
  };
  const review = researched
    .filter(({ call }) => call.status === "review")
    .sort(
      (a, b) =>
        nearReady(b) - nearReady(a) ||
        b.call.data_completeness.known - a.call.data_completeness.known ||
        Number(Boolean(b.call.signal)) - Number(Boolean(a.call.signal)) ||
        byScore(a, b),
    );
  if (!includeExcluded)
    return [...ready, ...review.filter(({ entry }) => !entry.revisit)]
      .slice(0, limit)
      .map(({ entry }) => entry);
  const excluded = [
    ...new Map(
      researched
        .filter(({ call }) => call.status === "excluded")
        .map((item) => [sourceKey(item.entry), item]),
    ).values(),
  ];
  // Reserve a small audit sample after giving ready companies first claim on the batch.
  const auditSlots = Math.min(
    excluded.length,
    Math.floor(limit / 10),
    limit - ready.length,
  );
  return [
    ...ready,
    ...review.slice(0, limit - ready.length - auditSlots),
    ...excluded,
    ...review.slice(limit - ready.length - auditSlots),
  ]
    .slice(0, limit)
    .map(({ entry }) => entry);
}

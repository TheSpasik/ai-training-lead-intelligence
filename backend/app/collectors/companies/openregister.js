/**
 * COMPANY-FIRST: Use OpenRegister for filtered German company discovery and targeted legal-entity
 * enrichment within the included credit allowance.
 */

import {
  organizationEmail,
  organizationPhone,
  websiteDomain,
} from "../evidence/organization-contacts.js";
import { publicWebsiteUrl } from "../websites/public-website.js";
import { companyNameKey } from "../websites/web-search.js";
import { normalizeName } from "./wikidata.js";
import {
  compareCompanyIdentity,
  legalNameParts,
  registerKey,
} from "../evidence/company-identity.js";
import { excludedIndustries, scoring } from "../../config/lead-rules.js";
import { industryCategory } from "../evidence/industry.js";
import { placeKey } from "./german-region.js";

const endpoint = "https://api.openregister.de";
const german = /^(?:DE|DEU|Deutschland|Germany)$/i;
const validId = (id) =>
  typeof id === "string" && /^DE-[A-Z0-9-]{5,60}$/.test(id);
const domain = (website) => website?.hostname.replace(/^www\./, "");
const sameLegalName = (left, right) =>
  left.brand && left.brand === right.brand && left.form === right.form;
// INDUSTRY: Use WZ 2025 divisions for discovery and give the company's primary code more weight in classification.
const traditionalSectors = new Map([
  [
    "Produktion und Industrie",
    ["10", "20", "22", "23", "25", "26", "27", "31"],
  ],
  ["Maschinenbau", ["28"]],
  ["Energieversorgung", ["35"]],
  ["Bauwesen und Handwerk", ["41", "42", "43"]],
  ["Handel und E-Commerce", ["46", "47"]],
  ["Logistik und Transport", ["49", "50", "52", "53"]],
  ["Immobilien", ["68"]],
  ["Dienstleistungen", ["55", "56", "77", "81", "82"]],
  ["Gesundheitswesen", ["86", "87"]],
  // Social services can cover distinct business models. Classify them from the detailed evidence.
  [null, ["88"]],
]);
const divisionCategories = new Map(
  [...traditionalSectors].flatMap(([sector, codes]) =>
    codes.map((code) => [code, sector]),
  ),
);
const discoveryDivisions = [
  [
    "10",
    "20",
    "22",
    "23",
    "25",
    "26",
    "27",
    "28",
    "31",
    "49",
    "50",
    "52",
    "53",
  ],
  ["35", "41", "42", "43", "68", "77", "81", "82"],
  ["46", "47", "55", "56", "86", "87", "88"],
];

/**
 * API COSTS: Create a run-scoped client from the key, credit ceiling and optional cache. Return
 * discovery, enrichment and usage diagnostics with shared reservation accounting.
 */
export function createOpenRegister(
  key,
  fetchImpl = fetch,
  { maxCredits = 180, cache, enabled = true } = {},
) {
  const active = Boolean(key && enabled);
  const resolved = new Map();
  const details = new Map();
  const holdings = new Map();
  let credits;
  let remaining = 0;
  let included = null;
  let spent = 0;
  let blocked = null;
  let searchIssue = null;
  let lookupIssue = null;
  let providerIssue = null;
  let discoveryReason = null;
  const usage = {
    discovery: 0,
    enrichment: 0,
    details_cache_hits: 0,
    screened: 0,
    details_checked: 0,
    credit_requests: 0,
    data_requests: 0,
    successful_credits: 0,
    rejected: {},
  };
  const reject = (reason) => {
    usage.rejected[reason] = (usage.rejected[reason] ?? 0) + 1;
    return null;
  };

  async function send(path, body) {
    usage[path === "/v1/credits" ? "credit_requests" : "data_requests"]++;
    try {
      const response = await fetchImpl(new URL(path, endpoint), {
        redirect: "error",
        signal: AbortSignal.timeout(6000),
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${key}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      });
      if (response.ok) return await response.json();
      providerIssue = response.status === 429 ? "rate_limit" :
        response.status === 402 ? "insufficient_credits" : "provider_error";
      if (
        [401, 403].includes(response.status) &&
        path.startsWith("/v1/search/lookup?")
      ) {
        lookupIssue = `Webseitenabgleich HTTP ${response.status}`;
      } else if ([401, 402, 429].includes(response.status))
        blocked = `HTTP ${response.status}`;
      if (path === "/v1/search/company")
        searchIssue = `HTTP ${response.status}`;
      if (path === "/v1/credits") blocked ??= `HTTP ${response.status}`;
      await response.body?.cancel();
    } catch {
      providerIssue = "provider_error";
      if (path === "/v1/credits")
        blocked = "Kontingent konnte nicht geprüft werden";
      if (path === "/v1/search/company")
        searchIssue = "Suchanfrage fehlgeschlagen";
    }
    return null;
  }

  // API COSTS: Establish the real included allowance before reserving credits for company data.
  async function checkCredits() {
    if (!active || maxCredits === 0 || blocked) return;
    credits ??= send("/v1/credits").then((usage) => {
      if (!Number.isSafeInteger(usage?.remaining_credits))
        blocked ??= "Kontingent unbekannt";
      else {
        included = Math.max(0, usage.remaining_credits);
        remaining = Math.min(maxCredits, included);
      }
    });
    await credits;
  }

  // API COSTS: Reserve the request cost before sending and attribute usage to discovery or
  // enrichment.
  async function request(path, cost, body, activity = "enrichment") {
    if (!active || blocked || maxCredits === 0) return null;
    await checkCredits();
    if (blocked || cost > remaining) {
      return null;
    }
    remaining -= cost;
    spent += cost;
    usage[activity] += cost;
    const result = await send(path, body);
    if (result) usage.successful_credits += cost;
    return result;
  }

  function matchIdentity(profile) {
    const name = profile.business_identity?.legal_name?.value ?? profile.name;
    const legal = legalNameParts(name);
    const matchKey = `${legal.brand}:${legal.form}:${profile.business_identity?.register_identity?.value ?? ""}:${placeKey(profile.city ?? profile.business_identity?.city?.value)}`;
    return { name, legal, matchKey };
  }

  // IDENTITY MATCHING: Require a supported legal name plus corroborating identifiers before paying
  // for details.
  async function exactMatch(profile, allowRequest) {
    const { name, legal, matchKey } = matchIdentity(profile);
    if (!active || !legal.form) return null;
    const saved = cache?.read("register:match", matchKey);
    if (saved !== undefined) return saved;
    if (!allowRequest) return null;
    if (!resolved.has(matchKey))
      resolved.set(
        matchKey,
        request(
          `/v1/autocomplete/company?query=${encodeURIComponent(name)}`,
          1,
        ).then((search) => {
          const matches = (
            Array.isArray(search?.results) ? search.results : []
          ).filter(
            ({ name, company_id, country, address }) =>
              typeof name === "string" &&
              sameLegalName(legalNameParts(name), legal) &&
              validId(company_id) &&
              german.test(address?.country ?? country ?? ""),
          );
          const expectedRegister =
            profile.business_identity?.register_identity?.value;
          const expectedCity = placeKey(
            profile.city ?? profile.business_identity?.city?.value,
          );
          const checked = matches.filter((candidate) => {
            const id = registerKey(
              `${candidate.register_type ?? ""} ${candidate.register_number ?? ""}`,
              candidate.register_court,
            );
            const city = placeKey(candidate.address?.city);
            return (
              (!id || !expectedRegister || id === expectedRegister) &&
              (!city || !expectedCity || city === expectedCity)
            );
          });
          const match =
            checked.length === 1
              ? { company_id: checked[0].company_id, country: "DE" }
              : null;
          if (Array.isArray(search?.results))
            cache?.write("register:match", matchKey, match, 7);
          return match && checked[0];
        }),
      );
    return resolved.get(matchKey);
  }

  // CACHE: Reuse verified detail records before considering another provider request.
  async function detail(candidate, activity) {
    const id = candidate?.company_id;
    if (!validId(id)) return null;
    const cached = cache?.read("register:detail", id);
    if (cached) {
      usage.details_cache_hits++;
      return { ...cached, website: publicWebsiteUrl(cached.website) };
    }
    if (!details.has(id) && remaining < 10) return null;
    if (!details.has(id))
      details.set(
        id,
        request(`/v1/company/${id}`, 10, undefined, activity).then(
          (company) => {
            if (company?.id !== id || typeof company.name?.name !== "string")
              return null;
            usage.details_checked++;
            const found = {
              id,
              name: company.name.name,
              status: company.status,
              ...companyFacts(company, candidate),
            };
            cache?.write(
              "register:detail",
              id,
              {
                ...found,
                website: found.website?.href,
                contact: {
                  phone: found.contact.phone,
                  phone_source_url: found.contact.phone_source_url,
                },
              },
              14,
            );
            return found;
          },
        ),
      );
    return details.get(id);
  }

  // ICP FILTERING: Investigate ownership where the available register facts leave a material group
  // question.
  async function checkGroup(company, pending = false) {
    if ((!pending && !company.identity.group_unclear) || company.identity.parent_company)
      return company.identity;
    const stored = cache?.read("register:holding", company.id);
    if (stored)
      return {
        ...company.identity,
        group_unclear: null,
        controlled_company: stored,
      };
    if (!holdings.has(company.id)) {
      holdings.set(
        company.id,
        request(`/v1/company/${company.id}/holdings`, 10).then((result) => {
          if (
            result?.company_id !== company.id ||
            !Array.isArray(result.holdings)
          )
            return null;
          const today = new Date().toISOString().slice(0, 10);
          const controlled = result.holdings.find(
            ({ company_id, percentage_share, relation_type, start, end }) =>
              validId(company_id) &&
              company_id !== company.id &&
              relation_type === "shareholder" &&
              Number.isFinite(percentage_share) &&
              percentage_share > 50 &&
              percentage_share <= 100 &&
              (!start || start <= today) &&
              (!end || end > today),
          );
          if (!controlled) return null;
          const fact = {
            value: `Kontrollierte Gesellschaft (${controlled.percentage_share} % Beteiligung laut OpenRegister)`,
            source_url: company.identity.legal_name.source_url,
            additional_sources: [
              `https://openregister.de/company/${controlled.company_id}`,
            ],
          };
          cache?.write("register:holding", company.id, fact, 7);
          return fact;
        }),
      );
    }
    const controlled = await holdings.get(company.id);
    return controlled
      ? {
          ...company.identity,
          group_unclear: null,
          controlled_company: controlled,
        }
      : company.identity;
  }

  return {
    summary: () => ({
      configured: Boolean(key),
      enabled: active,
      available: !active || maxCredits === 0 || blocked ? false :
        usage.successful_credits ? true :
        providerIssue || (included !== null && Math.min(included, maxCredits) < 10) ? false : null,
      included_credits: included,
      requests: usage.credit_requests + usage.data_requests,
      credit_requests: usage.credit_requests,
      data_requests: usage.data_requests,
      discovery_reason: discoveryReason,
      credits_reserved: spent,
      credits_for_successful_requests: usage.successful_credits,
      reason: !key ? "missing_key" : !enabled ? "disabled" : maxCredits === 0 ? "zero_budget" :
        providerIssue ?? (blocked ? "provider_error" : null) ??
        (!usage.data_requests && usage.details_cache_hits ? "cached_evidence" :
          included !== null && included < 11 && !spent ? "insufficient_credits" :
          included !== null && remaining < 11 && spent ? "budget_exhausted" : null),
      issue: blocked ?? searchIssue ?? lookupIssue,
      discovery_credits: usage.discovery,
      enrichment_credits: usage.enrichment,
      screened: usage.screened,
      details_checked: usage.details_checked,
      details_cache_hits: usage.details_cache_hits,
      discovery_rejections: usage.rejected,
    }),
    async available() {
      await checkCredits();
      return blocked ? 0 : remaining;
    },
    // CACHE: A previously matched register record can remain actionable below the live lookup minimum.
    canResearch(profile) {
      if (!active || maxCredits === 0) return false;
      const { legal, matchKey } = matchIdentity(profile);
      const knownId = validId(profile.external_id) ? profile.external_id :
        cache?.read("register:match", matchKey)?.company_id;
      if (knownId && (cache?.read("register:detail", knownId) || details.has(knownId))) return true;
      if (blocked) return false;
      return knownId ? remaining >= 10 :
        (legal.form && remaining >= 11) ||
        (!lookupIssue && remaining >= 20 && Boolean(publicWebsiteUrl(profile.website)));
    },
    async discover({
      region = "",
      known = new Map(),
      limit = 5,
      preferredNames = [],
      includeEnrichment = true,
    } = {}) {
      if (!active || maxCredits === 0) return [];
      await checkCredits();
      // API COSTS: Keep room for a later targeted company lookup when the included balance permits it.
      if (blocked || remaining < 20) {
        discoveryReason = blocked ? providerIssue ?? "provider_error" : "insufficient_discovery_credits";
        return [];
      }
      const [minimum, maximum] = scoring.employeeRange;
      const preferredMax = Math.min(maximum, scoring.preferredSizeBelow - 1);
      const sector = region
        ? null
        : (cache?.read("register:cursor", "de-sector") ?? 0) %
          discoveryDivisions.length;
      const key = region ? placeKey(region) : `de:${sector}`;
      const progress = cache?.read("register:cursor", key) ?? {
        page: 1,
        wide: false,
        searched: 0,
      };
      const search = ({ page, wide }) =>
        request(
          "/v1/search/company",
          10,
          {
            filters: [
              {
                field: "employees",
                min: String(
                  wide ? Math.max(minimum, preferredMax + 1) : minimum,
                ),
                max: String(wide ? maximum : preferredMax),
              },
              { field: "status", value: "active" },
              { field: "has_open_insolvency", value: "false" },
              {
                field: "industry_codes",
                values:
                  sector === null
                    ? [...divisionCategories.keys()]
                    : discoveryDivisions[sector],
              },
              ...(region ? [{ field: "city", value: region.trim() }] : []),
            ],
            pagination: { page, per_page: 50 },
          },
          "discovery",
        );
      const readResults = ({ results } = {}) =>
        Array.isArray(results)
          ? results.filter(
              (row) =>
                validId(row.company_id) &&
                !known.has(`openregister:${row.company_id}`) &&
                typeof row.name === "string" &&
                row.active === true &&
                german.test(row.address?.country ?? row.country ?? "") &&
                (!region || placeKey(row.address?.city) === placeKey(region)),
            )
          : [];
      const result = await search(progress);
      const records = readResults(result ?? {});
      if (Array.isArray(result?.results)) {
        const nextPage =
          progress.page < Math.min(result.pagination?.total_pages ?? 1, 20)
            ? progress.page + 1
            : 1;
        const searched = (progress.searched ?? 0) + 1;
        const turn = nextPage === 1 || searched % 4 === 0;
        cache?.write(
          "register:cursor",
          key,
          {
            page: nextPage,
            wide: turn ? !progress.wide : progress.wide,
            searched,
          },
          30,
        );
        if (sector !== null)
          cache?.write("register:cursor", "de-sector", sector + 1, 30);
      }
      if (
        !records.length &&
        !progress.wide &&
        remaining >= 20 &&
        !searchIssue &&
        preferredMax < maximum
      ) {
        records.push(
          ...readResults((await search({ page: 1, wide: true })) ?? {}),
        );
      }
      usage.screened = records.length;
      const preferred = new Set(preferredNames.map(companyNameKey));
      const buckets = new Map();
      for (const row of new Map(
        records.map((item) => [item.company_id, item]),
      ).values()) {
        const sector = industryCategory(row.purpose) ?? "unknown";
        const group = buckets.get(sector) ?? [];
        group.push(row);
        buckets.set(sector, group);
      }
      const ordered = [...buckets.values()]
        .flatMap((bucket) => bucket.slice(0, 2))
        .sort(
          (a, b) =>
            Number(preferred.has(companyNameKey(b.name))) -
            Number(preferred.has(companyNameKey(a.name))),
        );
      ordered.push(
        ...[...buckets.values()].flatMap((bucket) => bucket.slice(2)),
      );
      const reserve =
        includeEnrichment && remaining >= 30
          ? Math.max(11, Math.floor(remaining * 0.3))
          : 0;
      const slots = Math.min(limit, Math.floor((remaining - reserve) / 10));
      const selected = ordered
        .filter((row) => !cache?.read("register:screened", row.company_id))
        .slice(0, slots);
      if (!selected.length && !searchIssue) discoveryReason = ordered.length ?
        "cached_evidence" : "no_suitable_candidates";
      const entries = await Promise.all(
        selected.map(async (row) => {
          const company = await detail(row, "discovery");
          if (!company) return reject("no_company_detail");
          cache?.write("register:screened", row.company_id, true, 14);
          if (company.status !== "active") return reject("inactive");
          if (
            !sameLegalName(
              legalNameParts(company.name),
              legalNameParts(row.name),
            )
          )
            return reject("name_mismatch");
          const { identity, website, headcount, contact } = company;
          const category =
            industryCategory(identity.industry?.value) ??
            industryCategory(identity.business_description?.value);
          if (
            identity.closed ||
            identity.parent_company ||
            excludedIndustries.has(category)
          )
            return reject("excluded_activity_or_status");
          if (
            identity.seat_country?.value !== "DE" ||
            (region && placeKey(identity.city?.value) !== placeKey(region))
          ) {
            return reject("seat_unverified");
          }
          if (!headcount) return reject("headcount_missing_or_conflicting");
          if (
            Number(headcount.observed_on.slice(0, 4)) <
            new Date().getUTCFullYear() - scoring.maxHeadcountAgeYears
          ) {
            return reject("outdated_headcount");
          }
          if (headcount.count < minimum || headcount.count > maximum)
            return reject("headcount_out_of_range");
          const source_url = identity.legal_name.source_url;
          const evidence = [
            { field: "seat_country", value: "DE" },
            {
              field: "employee_count",
              value: headcount.count,
              observed_on: headcount.observed_on,
            },
          ];
          if (category) evidence.push({ field: "industry", value: category });
          if (contact.phone)
            evidence.push({ field: "contact_phone", value: contact.phone });
          if (website) evidence.push({ field: "website", value: website.href });
          return {
            source: "openregister",
            profile: {
              external_id: company.id,
              name: company.name,
              normalized_name: normalizeName(company.name),
              source_url,
              country_code: "DE",
              city: identity.city?.value,
              website: website?.href ?? null,
              domain: websiteDomain(website?.href),
              industries: category ? [category] : [],
              employee_count: headcount.count,
              employee_count_as_of: headcount.observed_on,
              evidence,
              business_identity: identity,
            },
            businessIdentity: identity,
            webHeadcount: headcount,
            webContact: contact,
          };
        }),
      );
      return entries.filter(Boolean);
    },
    async research(profile) {
      if (!active || maxCredits === 0) return {};
      await checkCredits();
      const record = validId(profile.external_id) ? { company_id: profile.external_id } :
        await exactMatch(profile, !blocked && remaining >= 11);
      const website = publicWebsiteUrl(profile.website);
      const candidate =
        record ??
        (website &&
          !lookupIssue &&
          remaining >= 20 &&
          (await request(
            `/v1/search/lookup?url=${encodeURIComponent(website.origin)}`,
            10,
          )));
      const company = await detail(candidate);
      if (!company) return {};
      const providerWebsite = company.website;
      const observedName = legalNameParts(company.name);
      const expectedName = legalNameParts(
        profile.business_identity?.legal_name?.value ?? profile.name,
      );
      const sameBrand =
        observedName.brand === expectedName.brand && !expectedName.form;
      if (
        !sameLegalName(observedName, expectedName) &&
        !(sameBrand && website && domain(website) === domain(providerWebsite))
      ) {
        return {};
      }
      const { identity, contact, headcount } = company;
      const facts = { identity, contact, headcount, website: providerWebsite };
      const expectedRegister =
        profile.business_identity?.register_identity?.value;
      const observedRegister = facts.identity.register_identity?.value;
      if (
        expectedRegister &&
        observedRegister &&
        expectedRegister !== observedRegister
      )
        return {};
      const sameRegister = Boolean(
        expectedRegister && expectedRegister === observedRegister,
      );
      const expectedCity = placeKey(
        profile.city ?? profile.business_identity?.city?.value,
      );
      if (
        expectedCity &&
        facts.identity.city &&
        placeKey(facts.identity.city.value) !== expectedCity &&
        !sameRegister
      )
        return {};
      if (
        website &&
        providerWebsite &&
        domain(website) !== domain(providerWebsite) &&
        !sameRegister
      )
        return {};
      if (
        compareCompanyIdentity(profile, {
          name: company.name,
          country_code: facts.identity.seat_country?.value,
          business_identity: facts.identity,
        }) === "distinct"
      )
        return {};
      return { ...facts, identity: await checkGroup(company, Boolean(profile.business_identity?.group_unclear)) };
    },
  };
}

/**
 * DATA ENRICHMENT: Convert one matched register record into sourced company, management,
 * industry, headcount and contact observations.
 */
function companyFacts(company, match) {
  const source_url = `https://openregister.de/company/${company.id}`;
  const fact = (value) => ({ value, source_url });
  const address = company.address ?? match.address;
  const identity = { legal_name: fact(company.name.name) };
  const { register_type, register_number, register_court } =
    company.register ?? {};
  const registerId = registerKey(
    `${register_type ?? ""} ${register_number ?? ""}`,
    register_court,
  );
  if (registerId)
    identity.register_identity = {
      ...fact(registerId),
      label: `${register_type} ${register_number} · ${register_court}`,
    };
  if (german.test(address?.country ?? match.country ?? "")) {
    identity.seat_country = fact("DE");
    if (typeof address?.city === "string" && address.city.trim())
      identity.city = fact(address.city.trim());
    if (address?.street && address?.postal_code && address?.city) {
      identity.registered_address = fact(
        `${address.street}, ${address.postal_code} ${address.city}`,
      );
    }
  }
  const representatives = Array.isArray(company.representation)
    ? company.representation
    : [];
  const directors = [
    ...new Set(
      representatives
        .filter(
          ({ role, type, end_date, start_date, name }) =>
            ["DIRECTOR", "OWNER"].includes(role) &&
            type !== "legal_person" &&
            !end_date &&
            (!start_date ||
              start_date.slice(0, 10) <=
                new Date().toISOString().slice(0, 10)) &&
            typeof name === "string" &&
            name.trim(),
        )
        .map(({ name }) => name.trim()),
    ),
  ];
  if (directors.length) identity.management = fact(directors.join(", "));
  const primary = company.industry_codes?.WZ2025?.find((item) => item.primary);
  const code = typeof primary?.code === "string" ? primary.code : "";
  const category =
    industryCategory(primary?.label_de) ??
    divisionCategories.get(code.slice(0, 2));
  const industry = category ?? primary?.label_de;
  if (industry)
    identity.industry = {
      ...fact(industry),
      excerpt: primary.label_de ?? `WZ 2025 ${primary.code}`,
      basis: "register_purpose",
    };
  const purpose = company.purpose?.purpose ?? match.purpose;
  if (typeof purpose === "string" && purpose.trim()) {
    identity.business_description = fact(purpose.trim().slice(0, 280));
    const sector = industryCategory(purpose);
    if (sector && !industryCategory(industry))
      identity.industry = {
        ...fact(sector),
        excerpt: identity.business_description.value,
        basis: "register_purpose",
      };
  }
  if (company.status === "inactive" || company.status === "liquidation")
    identity.closed = fact(company.status);
  if (
    Array.isArray(company.insolvencies) &&
    company.insolvencies.some(({ current_status }) =>
      ["preliminary", "opened", "plan_supervised"].includes(current_status),
    )
  )
    identity.closed = fact("Laufendes Insolvenzverfahren");
  if (company.profit_transfer_agreement?.company_id)
    identity.parent_company = fact("Aktiver Gewinnabführungsvertrag");
  if (
    !identity.parent_company &&
    Array.isArray(company.asset_spin_offs) &&
    company.asset_spin_offs.some(({ company_id }) => validId(company_id))
  ) {
    identity.group_unclear = fact(
      "Ausgliederung im Handelsregister belegt. Aktuelle Beteiligung prüfen.",
    );
  }
  const indicators = Array.isArray(company.indicators)
    ? company.indicators
    : [];
  const reported = indicators
    .filter(
      ({ employees, date }) =>
        Number.isSafeInteger(employees) &&
        employees > 0 &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        date <= new Date().toISOString().slice(0, 10),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  const latest = reported[0];
  const headcount =
    latest &&
    reported
      .filter((item) => item.date === latest.date)
      .every(({ employees }) => employees === latest.employees)
      ? {
          count: latest.employees,
          observed_on: latest.date,
          source_url,
          approximate: false,
        }
      : undefined;
  const website = publicWebsiteUrl(company.contact?.website_url);
  const email =
    website &&
    organizationEmail(company.contact?.email ?? "", [
      website.hostname.replace(/^www\./, ""),
    ]);
  const phone = organizationPhone(company.contact?.phone ?? "");
  const contact = {};
  if (email) Object.assign(contact, { email, email_source_url: source_url });
  if (phone && !/^(?:\+49|0)1[567]/.test(phone))
    Object.assign(contact, { phone, phone_source_url: source_url });
  return { identity, website, headcount, contact };
}

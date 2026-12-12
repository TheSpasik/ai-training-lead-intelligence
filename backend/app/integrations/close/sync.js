/**
 * CLOSE CRM: Synchronize an explicit subset of live profiles to the verified Close test
 * organization.
 */

import { organizationPhone } from "../../collectors/evidence/organization-contacts.js";
import { publicWebsiteUrl } from "../../collectors/websites/public-website.js";
import { CloseError, createCloseClient, listCloseObjects } from "./client.js";
import { inspectCloseConnection } from "./connection.js";

const sourceFieldName = "Lead Intelligence Source ID";
const statusNames = {
  ready: "Anrufbereit",
  review: "Mensch prüft",
  excluded: "Aussortiert",
};
const stageNames = Object.fromEntries(
  Object.entries(statusNames).map(([key, label]) => [key, "Lead Intelligence · " + label]),
);
/**
 * CLOSE CRM: Define all, call-ready and human-review scopes enforced server-side.
 */
export const closeScopes = ["all", "ready", "review"];
const priorities = {
  high: "Hoch",
  medium: "Mittel",
  low: "Niedrig",
  review: "Zu prüfen",
};
const noteStart = "[AI Training Lead Intelligence]";
const noteEnd = "[/AI Training Lead Intelligence]";
const companyContact = {
  name: "Geschäftszentrale",
  title: "AI Training Lead Intelligence",
};
const fatal = new Set([
  "authorization",
  "rate_limit",
  "unavailable",
  "invalid_response",
]);
const textKey = (value) =>
  value?.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("de");
const host = (value) =>
  publicWebsiteUrl(
    value && !value.includes("://") ? "https://" + value : value,
  )?.hostname.replace(/^www\./u, "");
const fieldKey = ({ id }) => "custom." + id;

function internationalPhone(value, german) {
  const phone = typeof value === "string" && organizationPhone(value);
  if (!phone) return null;
  if (phone.startsWith("+")) return phone;
  return german ? "+49" + phone.slice(1) : null;
}

async function leadFields(request) {
  const fields = await listCloseObjects(request, "custom_field/lead/");
  const sources = fields.filter(({ name }) => name === sourceFieldName);
  if (sources.length > 1 || (sources.length && sources[0].type !== "text")) {
    throw new CloseError("source_field");
  }
  const source =
    sources[0] ??
    (await request("custom_field/lead/", "POST", {
      name: sourceFieldName,
      type: "text",
    }));
  if (!/^cf_[a-z0-9]+$/iu.test(source?.id))
    throw new CloseError("invalid_response");
  return { source, fields: fields.filter(({ id }) => id !== source.id) };
}

function condition(field, value) {
  return {
    type: "field_condition",
    field,
    condition: { type: "text", mode: "full_words", value },
  };
}

/**
 * DEDUPLICATION: Search for a stable source key or a uniquely matching CSV-era company. Stop when
 * exact source identity or name and website cannot resolve ambiguity.
 */
async function findLead(request, source, company, keys) {
  const field = { type: "custom_field", custom_field_id: source.id };
  const name = {
    type: "regular_field",
    object_type: "lead",
    field_name: "display_name",
  };
  const query = {
    type: "and",
    queries: [
      { type: "object_type", object_type: "lead" },
      {
        type: "or",
        queries: [
          ...keys.map((key) => condition(field, key)),
          condition(name, company.name),
        ],
      },
    ],
  };
  const fieldName = fieldKey(source);
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 5; page++) {
    const result = await request("data/search/", "POST", {
      query,
      cursor,
      _limit: 100,
      _fields: { lead: ["id", "display_name", "name", "url", fieldName] },
    });
    if (
      !Array.isArray(result?.data) ||
      !(result.cursor === null || typeof result.cursor === "string")
    ) {
      throw new CloseError("invalid_response");
    }
    rows.push(...result.data);
    cursor = result.cursor;
    if (cursor === null) break;
  }
  if (cursor) throw new CloseError("ambiguous");

  // Close search returns possible matches. Only exact source IDs or an unambiguous CSV-era match can be reused.
  const exact = rows.filter((row) => keys.includes(row[fieldName]));
  const names = rows.filter(
    (row) => textKey(row.name ?? row.display_name) === textKey(company.name),
  );
  if (exact.length === 1 && !names.some(({ id }) => id !== exact[0].id))
    return exact[0];
  if (exact.length) throw new CloseError("ambiguous");
  if (!names.length) return null;
  const domain = host(company.website);
  if (
    names.length === 1 &&
    !names[0][fieldName] &&
    domain &&
    host(names[0].url) === domain
  )
    return names[0];
  throw new CloseError("ambiguous");
}

/**
 * CLOSE CRM: Replace only the managed project note while preserving the team's existing description.
 */
function description(company, oldDescription) {
  const { call, score, business_identity: facts } = company;
  const links = [
    ...new Set(
      [
        call.signal?.url,
        call.signal?.additional_url,
        company.contact?.phone_source_url,
        company.employee_count_source_url,
        call.management?.source_url,
        ...company.sources.map(({ source_url }) => source_url),
      ].filter((url) => publicWebsiteUrl(url)),
    ),
  ].slice(0, 12);
  const size = facts.employee_conflict
    ? null
    : company.employee_count != null
      ? (company.employee_count_approximate ? "ca. " : "") +
        company.employee_count
      : facts.employee_range?.value;
  const summary = [
    "Anrufstatus: " + statusNames[call.status],
    "Kontaktfreigabe nicht geprüft.",
    "Score: " + score.total + "/100 · Datenabdeckung: " + score.coverage + "%",
    company.industries.length && "Branche: " + company.industries.join(", "),
    company.city && "Unternehmenssitz: " + company.city,
    size &&
      "Mitarbeitende: " +
        size +
        (company.employee_count_as_of
          ? " (Stand " + company.employee_count_as_of + ")"
          : ""),
    call.management && "Geschäftsführung: " + call.management.value,
    call.status !== "ready" &&
      call.reasons.length &&
      "Prüfung: " + call.reasons.join("; "),
    call.status !== "excluded" && call.signal && "Signal: " + call.signal.label,
    call.status === "ready" && call.hook && "Opener: " + call.hook,
    links.length && "Quellen: " + links.join(" "),
  ].filter(Boolean);
  const block = [noteStart, ...summary, noteEnd].join("\n");
  const previous = oldDescription ?? "";
  const start = previous.indexOf(noteStart);
  const end = previous.indexOf(noteEnd, start + noteStart.length);
  // Keep the team's description in place and replace only the section the integration owns.
  return start !== -1 && end !== -1
    ? previous.slice(0, start) + block + previous.slice(end + noteEnd.length)
    : [previous, block].filter(Boolean).join("\n\n");
}

function customValues(company, fields) {
  const values = {
    "Lead Intelligence Call Status": statusNames[company.call.status],
    "Lead Intelligence Score": company.score.total,
    "Lead Intelligence Priority": priorities[company.score.priority],
    "Lead Intelligence Coverage (%)": company.score.coverage,
    "Lead Intelligence Industry": company.industries.join(", "),
    "Lead Intelligence Employees":
      !company.employee_count_approximate &&
      !company.business_identity.employee_conflict
        ? company.employee_count
        : null,
    "Lead Intelligence Headcount Date": company.business_identity.employee_conflict
      ? null
      : company.employee_count_as_of,
    "Lead Intelligence Headcount Range": company.business_identity.employee_conflict
      ? null
      : company.business_identity.employee_range?.value,
    "Lead Intelligence Vacancies": company.jobs.length,
    "Lead Intelligence Country": company.country_code,
    "Lead Intelligence Score Version": company.score.version,
  };
  const fieldsWithValues = {};
  for (const field of fields) {
    if (
      !Object.hasOwn(values, field.name) ||
      !/^cf_[a-z0-9]+$/iu.test(field.id)
    )
      continue;
    const value = values[field.name];
    if (value == null || value === "") {
      if (["text", "number", "choices"].includes(field.type))
        fieldsWithValues[fieldKey(field)] = null;
      continue;
    }
    if (field.type === "text")
      fieldsWithValues[fieldKey(field)] = String(value);
    if (field.type === "number" && Number.isFinite(value))
      fieldsWithValues[fieldKey(field)] = value;
    if (
      field.type === "choices" &&
      !field.accepts_multiple_values &&
      field.choices?.includes(value)
    ) {
      fieldsWithValues[fieldKey(field)] = value;
    }
  }
  return fieldsWithValues;
}

async function syncPhone(request, leadId, phone) {
  const contacts = await listCloseObjects(request, "contact/", {
    lead_id: leadId,
    _fields: "id,name,title,phones",
  });
  if (
    contacts.some(({ phones }) =>
      phones?.some(
        ({ phone: current }) =>
          internationalPhone(current, phone.startsWith("+49")) === phone,
      ),
    )
  )
    return false;
  const managed = contacts.filter(
    ({ name, title }) =>
      name === companyContact.name && title === companyContact.title,
  );
  const phones = [{ phone, type: "office" }];
  if (!managed.length) {
    await request("contact/", "POST", {
      lead_id: leadId,
      ...companyContact,
      phones,
    });
  } else {
    const [existing] = managed;
    if (
      managed.length !== 1 ||
      !/^cont_[a-z0-9]+$/iu.test(existing.id) ||
      existing.phones?.length > 1 ||
      existing.phones?.some(({ type }) => type !== "office")
    )
      throw new CloseError("ambiguous");
    await request("contact/" + existing.id + "/", "PUT", { phones });
  }
  return true;
}

function clearIdentity(company) {
  return (
    company.sources.length &&
    !company.business_identity.dedup_review &&
    !company.business_identity.site_identity_conflict
  );
}

/**
 * CLOSE CRM: Limit both new and existing leads to the chosen scope and exclude demo profiles.
 */
function selectScope(companies, scope) {
  return companies.filter(
    ({ is_demo, call }) =>
      !is_demo && (scope === "all" || call.status === scope),
  );
}

/**
 * CLOSE CRM: Return selected and unambiguous counts for each scope without writing to Close.
 */
export function closeScopeCounts(companies) {
  return Object.fromEntries(
    closeScopes.map((scope) => {
      const rows = selectScope(companies, scope);
      return [
        scope,
        {
          selected: rows.length,
          eligible: rows.filter(clearIdentity).length,
          excluded: rows.filter(({ call }) => call.status === "excluded")
            .length,
        },
      ];
    }),
  );
}

/**
 * CLOSE CRM: Map review or excluded leads to dedicated qualification stages when the sync needs them.
 */
function closeStages(request, target) {
  let stages;
  return async (kind) => {
    stages ??= await listCloseObjects(request, "status/lead/");
    const label = stageNames[kind];
    const matches = stages.filter(
      (stage) => textKey(stage.label) === textKey(label),
    );
    if (matches.length > 1) throw new CloseError("lead_status");
    const stage =
      matches[0] ?? (await request("status/lead/", "POST", { label }));
    if (
      !/^stat_[a-z0-9]+$/iu.test(stage?.id) ||
      stage.organization_id !== target ||
      stage.label !== label
    ) {
      throw new CloseError("lead_status");
    }
    if (!matches.length) stages.push(stage);
    return stage.id;
  };
}

/**
 * CLOSE CRM: Create or update one matched lead. Only a source-ID match allows an existing lead to
 * move to a non-ready stage.
 */
async function syncLead(request, { source, fields }, company, stageFor) {
  const keys = [
    ...new Set(
      company.sources.map(
        ({ source, external_id }) => source + ":" + external_id,
      ),
    ),
  ];
  const existing = await findLead(request, source, company, keys);
  const ready = company.call.status === "ready";
  // Only a stable source ID authorizes moving an existing lead into a research or excluded stage.
  if (!ready && existing && !keys.includes(existing[fieldKey(source)]))
    return "ambiguous";

  const url = publicWebsiteUrl(company.website)?.href;
  // Use E.164 so a German national number is independent of the Close organization's phone defaults.
  const country =
    company.business_identity.seat_country?.value ?? company.country_code;
  const phone =
    ready &&
    company.call.data_completeness.fields.phone &&
    internationalPhone(company.contact?.phone, country === "DE");
  const values = {
    [fieldKey(source)]: existing?.[fieldKey(source)] ?? keys[0],
    ...customValues(company, fields),
  };
  if (!existing) {
    const payload = {
      name: company.name,
      description: description(company),
      ...values,
    };
    if (!ready) payload.status_id = await stageFor(company.call.status);
    if (url) payload.url = url;
    if (phone)
      payload.contacts = [
        { ...companyContact, phones: [{ phone, type: "office" }] },
      ];
    const created = await request("lead/", "POST", payload);
    if (!/^lead_[a-z0-9]+$/iu.test(created?.id))
      throw new CloseError("invalid_response");
    return "created";
  }

  if (!/^lead_[a-z0-9]+$/iu.test(existing.id))
    throw new CloseError("invalid_response");
  const path = "lead/" + existing.id + "/";
  const fieldsToRead = [
    "id",
    "description",
    "url",
    "status_id",
    "status_label",
    ...Object.keys(values),
  ].join(",");
  const current = await request(
    path + "?" + new URLSearchParams({ _fields: fieldsToRead }),
  );
  if (current?.id !== existing.id) throw new CloseError("invalid_response");
  if (current[fieldKey(source)] && !keys.includes(current[fieldKey(source)]))
    throw new CloseError("ambiguous");
  if (current[fieldKey(source)])
    values[fieldKey(source)] = current[fieldKey(source)];
  values.description = description(company, current.description);
  if (
    !ready ||
    [stageNames.review, stageNames.excluded].includes(current.status_label)
  ) {
    values.status_id = await stageFor(company.call.status);
  }
  if (!current.url && url && ready) values.url = url;
  const patch = Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) => (current[key] ?? null) !== value,
    ),
  );
  if (Object.keys(patch).length) await request(path, "PUT", patch);
  const phoneUpdated = phone && (await syncPhone(request, existing.id, phone));
  return Object.keys(patch).length || phoneUpdated ? "updated" : "unchanged";
}

/**
 * CLOSE CRM: Check identity, scope, connection and communication safeguards before serial writes.
 * Return counts by created, updated, unchanged, skipped, ambiguous or failed result.
 */
export async function syncCloseCompanies(
  companies,
  apiKey,
  fetchImpl,
  testOrganization,
  confirmedId,
  scope = "ready",
) {
  if (!closeScopes.includes(scope)) throw new CloseError("invalid_scope");
  const live = selectScope(companies, scope);
  const configured = Boolean(
    apiKey && /^orga_[a-z0-9]+$/iu.test(testOrganization ?? ""),
  );
  const result = {
    configured,
    scope,
    selected: live.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    ambiguous: 0,
    failed: 0,
    issue: null,
  };
  if (!configured)
    return {
      ...result,
      failed: live.length,
      issue: !apiKey
        ? "missing_key"
        : !testOrganization
          ? "missing_organization"
          : "invalid_organization",
    };
  if (!live.length) return result;
  const clear = live.filter(clearIdentity);
  result.skipped = live.length - clear.length;
  if (!clear.length) return result;
  const request = createCloseClient(apiKey, fetchImpl);
  let fields;
  try {
    // SECURITY: Recheck the confirmed organization, inactive sequences and paused webhooks before the first write.
    if (confirmedId && confirmedId !== testOrganization)
      throw new CloseError("test_organization");
    const connection = await inspectCloseConnection(
      apiKey,
      testOrganization,
      fetchImpl,
      request,
    );
    if (!connection.available) throw new CloseError(connection.issue);
    fields = await leadFields(request);
  } catch (error) {
    return {
      ...result,
      failed: clear.length,
      issue: error.code ?? "unavailable",
    };
  }
  const stageFor = closeStages(request, testOrganization);
  // CLOSE CRM: Serialize writes so later matches can see leads already created during this run.
  for (const [index, company] of clear.entries()) {
    try {
      result[await syncLead(request, fields, company, stageFor)]++;
    } catch (error) {
      const code = error.code ?? "unavailable";
      if (code === "ambiguous") {
        result.ambiguous++;
      } else {
        result.issue = code;
        result.failed++;
        if (fatal.has(code)) {
          result.failed += clear.length - index - 1;
          break;
        }
      }
    }
  }
  return result;
}

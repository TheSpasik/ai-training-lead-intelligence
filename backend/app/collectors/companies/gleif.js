/**
 * IDENTITY MATCHING: Use GLEIF legal-entity records to corroborate a named company, its
 * registered seat, lifecycle or active parent.
 */

import { legalNameParts } from "../evidence/company-identity.js";
import { placeKey } from "./german-region.js";

const endpoint = "https://api.gleif.org/api/v1/lei-records";
const lei = /^[A-Z0-9]{20}$/;

/**
 * SOURCE VALIDATION: Fetch an optional GLEIF result. A failed or invalid response provides no new
 * register evidence.
 */
async function getRecord(url, fetchImpl) {
  try {
    const response = await fetchImpl(new URL(url), {
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
      headers: { Accept: "application/vnd.api+json" },
    });
    if (response.ok) return await response.json();
    await response.body?.cancel();
  } catch {
    // ERROR HANDLING: A GLEIF lookup failure leaves the available company observations usable.
  }
  return null;
}

/**
 * IDENTITY MATCHING: Look up the company by legal identity and use the registered place when
 * available. Return sourced facts only when the entity matches clearly.
 */
export async function researchLegalEntity(profile, fetchImpl = fetch) {
  const name = profile.business_identity?.legal_name?.value ?? profile.name;
  const expected = legalNameParts(name);
  if (!expected.form) return {};
  const expectedCity = placeKey(
    profile.business_identity?.city?.value ?? profile.city,
  );
  const find = async (label) => {
    const search = new URL(endpoint);
    search.search = new URLSearchParams({
      "filter[entity.legalName]": label,
      "filter[entity.legalAddress.country]": "DE",
      "page[size]": "10",
    });
    const result = await getRecord(search, fetchImpl);
    if (
      !Array.isArray(result?.data) ||
      result.links?.next ||
      result.meta?.pagination?.lastPage > 1
    )
      return null;
    return result.data.filter((record) => {
      const entity = record?.attributes?.entity;
      const reported = legalNameParts(entity?.legalName?.name);
      return (
        lei.test(record?.id) &&
        entity?.legalAddress?.country === "DE" &&
        reported.brand === expected.brand &&
        reported.form === expected.form &&
        (!expectedCity || expectedCity === placeKey(entity.legalAddress.city))
      );
    });
  };
  let matches = await find(name);
  // IDENTITY MATCHING: Try legal-form variants because the provider name filter distinguishes abbreviations from spelled-out forms.
  if (matches?.length === 0 && expected.brand.length >= 5)
    matches = await find(expected.brand);
  if (!matches) return {};
  if (matches.length !== 1) return {};
  const [record] = matches;
  const origin = `${endpoint}/${record.id}`;
  const facts = {
    seat_country: { value: "DE", source_url: origin },
    lei: { value: record.id, source_url: origin },
    legal_name: {
      value: record.attributes.entity.legalName.name,
      source_url: origin,
    },
  };
  const { city, addressLines, postalCode } =
    record.attributes.entity.legalAddress ?? {};
  if (typeof city === "string" && city.trim())
    facts.city = { value: city.trim(), source_url: origin };
  if (Array.isArray(addressLines) && addressLines[0] && postalCode && city) {
    facts.registered_address = {
      value: `${addressLines[0]}, ${postalCode} ${city}`,
      source_url: origin,
    };
  }
  if (record.attributes.entity.status === "INACTIVE")
    facts.closed = { value: "Rechtseinheit inaktiv", source_url: origin };
  const relationshipUrl = `${endpoint}/${record.id}/direct-parent-relationship`;
  const response = await getRecord(relationshipUrl, fetchImpl);
  const relationship = response?.data?.attributes?.relationship;
  if (
    relationship?.status === "ACTIVE" &&
    relationship.type === "IS_DIRECTLY_CONSOLIDATED_BY" &&
    relationship.startNode?.id === record.id &&
    relationship.endNode?.id &&
    relationship.endNode.id !== record.id
  ) {
    facts.parent_company = {
      value: "Direkte Konzernzugehörigkeit laut GLEIF",
      source_url: relationshipUrl,
    };
  }
  return facts;
}

/**
 * IDENTITY MATCHING: Compare company records using registry keys, legal names and corroborating
 * context before linking sources.
 */

import { organizationPhone, websiteDomain } from "./organization-contacts.js";

/**
 * IDENTITY MATCHING: Normalize German and related legal-form spellings so a typography difference
 * cannot split the same identity.
 */
const forms = [
  [
    /\b(?:gmbh|gesellschaft mit beschraenkter haftung) ?(?:und |u )?co ?kg$/,
    "gmbh-co-kg",
  ],
  [/\b(?:ug|unternehmergesellschaft)(?: haftungsbeschraenkt)?$/, "ug"],
  [/\b(?:ggmbh|gemeinnuetzige gmbh)$/, "ggmbh"],
  [/\b(?:gmbh|gesellschaft mit beschraenkter haftung)$/, "gmbh"],
  [/\b(?:ag|aktiengesellschaft)$/, "ag"],
  [/\b(?:kg|kommanditgesellschaft)$/, "kg"],
  [/\b(?:ohg|offene handelsgesellschaft)$/, "ohg"],
  [/\b(?:gbr|gesellschaft buergerlichen rechts)$/, "gbr"],
  [/\b(?:se|e ?k|e ?v|ltd|inc|llc|bv|sarl)$/, null],
];

function identityKey(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("ä", "ae")
    .replaceAll("ö", "oe")
    .replaceAll("ü", "ue")
    .replaceAll("ß", "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * IDENTITY MATCHING: Return normalized brand and legal form. Keep the form separate because the
 * same brand can represent different companies.
 */
export function legalNameParts(value) {
  const name = identityKey(value)
    .replace(/\bg m b h\b/g, "gmbh")
    .replace(/\ba g$/u, "ag");
  const rule = forms.find(([pattern]) => pattern.test(name));
  if (!rule) return { brand: name, form: "" };
  const suffix = name.match(rule[0])[0];
  return {
    brand: name.slice(0, -suffix.length).trim(),
    form: rule[1] ?? suffix.replaceAll(" ", ""),
  };
}

/**
 * IDENTITY MATCHING: Build a key from the register number and court. The court disambiguates
 * similar numbers.
 */
export function registerKey(number, court) {
  const entry = String(number ?? "")
    .toUpperCase()
    .match(/\b(HR[AB]|PR|VR|GNR)\s*[- ]?\s*(\d{1,12})(?:\s*([A-Z]{1,3}))?\s*$/);
  const location = identityKey(court)
    .replace(/^(?:registergericht|amtsgericht|ag)\s+/u, "")
    .replace(/^berlin charlottenburg$/, "charlottenburg");
  return entry && location
    ? `${location}:${entry[1]}${Number(entry[2])}${entry[3] ?? ""}`
    : null;
}

const internationalPhone = (value) => {
  const phone = typeof value === "string" && organizationPhone(value);
  return phone && (phone.startsWith("0") ? `+49${phone.slice(1)}` : phone);
};

function oneTypo(a, b) {
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 8)
    return false;
  const first = [...a].findIndex((character, index) => character !== b[index]);
  if (first < 0) return true;
  if (a.length === b.length) {
    return (
      a.slice(first + 1) === b.slice(first + 1) ||
      (a[first] === b[first + 1] &&
        a[first + 1] === b[first] &&
        a.slice(first + 2) === b.slice(first + 2))
    );
  }
  return a.length > b.length
    ? a.slice(first + 1) === b.slice(first)
    : b.slice(first + 1) === a.slice(first);
}

function keys(company) {
  const facts = company.business_identity ?? {};
  const rawSources =
    company.sources ??
    (company.source
      ? [{ source: company.source, external_id: company.external_id }]
      : []);
  const qids = rawSources
    .filter(({ source }) => source === "wikidata")
    .map(({ external_id }) => external_id)
    .filter(Boolean);
  const declared = facts.legal_name?.value;
  const names = [declared ?? company.name].filter(Boolean).map(legalNameParts);
  return {
    names,
    declared,
    qids,
    register: facts.register_identity?.value,
    lei: facts.lei?.value,
    domain: facts.site_identity_conflict
      ? null
      : company.website
        ? websiteDomain(company.website)
        : company.domain,
    city: identityKey(
      facts.city?.value ??
        company.city ??
        company.evidence?.find(({ field }) => field === "city")?.value,
    ),
    address: identityKey(facts.registered_address?.value).replace(
      /strasse\b/gu,
      "str",
    ),
    phone: internationalPhone(company.contact?.phone),
    country: facts.seat_country?.value ?? company.country_code,
  };
}

/**
 * DEDUPLICATION: Return match, distinct or review for two profiles. Prefer strong identifiers.
 * Shared domain, phone or a similar name alone cannot authorize a merge.
 */
export function compareCompanyIdentity(first, second) {
  const a = keys(first);
  const b = keys(second);
  const qid = a.qids.some((id) => b.qids.includes(id));
  if (
    (a.qids.length && b.qids.length && !qid) ||
    (a.register && b.register && a.register !== b.register) ||
    (a.lei && b.lei && a.lei !== b.lei)
  )
    return "distinct";
  if (
    qid ||
    (a.register && a.register === b.register) ||
    (a.lei && a.lei === b.lei)
  )
    return "match";

  const sameDomain = Boolean(a.domain && a.domain === b.domain);
  const sameCity = Boolean(a.city && a.city === b.city);
  const sameAddress = Boolean(a.address && a.address === b.address);
  const samePhone = Boolean(a.phone && a.phone === b.phone);
  const conflictingCity = Boolean(a.city && b.city && a.city !== b.city);
  const conflictingCountry =
    a.country &&
    b.country &&
    a.country !== "ZZ" &&
    b.country !== "ZZ" &&
    a.country !== b.country;
  const names = a.names.flatMap((left) =>
    b.names.map((right) => ({ left, right })),
  );
  if (
    conflictingCountry ||
    (a.names[0]?.form &&
      b.names[0]?.form &&
      a.names[0].form !== b.names[0].form)
  )
    return "distinct";
  const exact = names.some(
    ({ left, right }) =>
      left.brand &&
      left.brand === right.brand &&
      (!left.form || !right.form || left.form === right.form),
  );
  const legal = names.some(
    ({ left, right }) =>
      left.brand &&
      left.brand === right.brand &&
      left.form &&
      left.form === right.form,
  );
  const nearby = names.some(
    ({ left, right }) =>
      left.form && left.form === right.form && oneTypo(left.brand, right.brand),
  );
  if (
    !conflictingCity &&
    ((legal && (sameDomain || sameCity || sameAddress)) ||
      (exact && (sameAddress || (sameDomain && (sameCity || samePhone)))) ||
      (nearby &&
        !(a.declared && b.declared) &&
        sameAddress &&
        (sameDomain || samePhone)))
  )
    return "match";
  if (
    exact ||
    (nearby && (sameDomain || sameCity || samePhone)) ||
    sameDomain ||
    samePhone
  )
    return "review";
  return "distinct";
}

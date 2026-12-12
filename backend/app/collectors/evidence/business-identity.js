/**
 * IDENTITY MATCHING: Extract the legal identity, registered seat, management and office-work
 * evidence from an employer's public pages.
 */

import { legalNameParts, registerKey } from "./company-identity.js";
import { hasLegalName } from "../companies/wikidata.js";
import { officeWorkFact } from "./office-work.js";

const namePart = "[\\p{Lu}][\\p{L}’'\\-]{1,39}";
/**
 * SOURCE VALIDATION: Recognize published leadership roles in legal and management text so
 * unrelated names do not become contacts.
 */
const director = new RegExp(
  `^(?:(?:Dr(?:\\.-Ing)?|Prof|Dipl[.-]Ing)\\.\\s+)*(?:${namePart}\\s+(?:(?:von|van|de|zu|zur)\\s+)?){1,4}${namePart}$`,
  "u",
);
const role =
  /^(?:(?:gesetzlich |vertretungsberechtigt )?vertreten durch|gesetzliche vertretung|vertretungsberechtigte(?:r| Personen?)?|geschäftsführ(?:er(?:in(?:nen)?)?|ung)|managing directors?|geschäftsführende[r]? Gesellschafter(?:in)?|Vorstand|Inhaber(?:in)?|owner)(?:\s*\([^)]{1,40}\))?\s*[:\-–]?\s*(.*)$/iu;
const titles = /\s*\((?:CEO|CTO|CFO|COO|CCO|Geschäftsführ[^)]*)\)\s*$/iu;
const diploma = /^(?:Dipl\.-(?:Ing|Kfm)\.)(?:\s*\(FH\))?\s*/iu;
const legalPage =
  /\/(?:[a-z]{2}\/)?(?:[^/]+[-_])?(?:impressum|imprint|legal-notice)(?:[/.#_-]|$)/iu;
const managementPage =
  /\/(?:geschaeftsfuehrung|geschäftsführung|unternehmensleitung|management|executive-leadership)\/?$/iu;

/**
 * IDENTITY MATCHING: Return sourced facts from the verified page and its parsed content. Use the
 * expected employer to keep facts attached to the right company.
 */
export function businessIdentity(page, parsed, employer) {
  const lines = parsed.plain
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean);
  const origin = page.url.href;
  const facts = {};
  const office = officeWorkFact(page, parsed, employer);
  if (office) facts.office_work = office;
  const imprint =
    legalPage.test(page.url.pathname) ||
    /\b(?:Impressum|Imprint|Legal Notice)\b/i.test(parsed.heading);
  if (
    imprint ||
    /^\/(?:[a-z]{2}\/)?(?:$|unternehmen|ueber|über|company|about|konzernstruktur|beteiligungen)/iu.test(
      page.url.pathname,
    )
  ) {
    const parent = lines.find(
      (line) =>
        /^(?:ein(?:e)? )?(?:Tochtergesellschaft|Unternehmen|Teil|Marke) (?:der|des) [^!?]{2,100}(?:Gruppe|Konzerns?|Group|Corporation)\b/iu.test(
          line,
        ) ||
        /^(?:wir sind|die [^!?]{2,75} (?:gmbh|ag) ist) (?:ein Unternehmen|ein Teil|eine Tochtergesellschaft) (?:der|des) [^!?]{2,110}(?:Gruppe|Konzerns?|Group)\b/iu.test(
          line,
        ) ||
        /\b(?:und gehört|wir gehören|gehört seit \d{4}) (?:seit \d{4} )?zur [^!?]{2,90}(?:holding|gruppe|group|konzern)\b/iu.test(
          line,
        ) ||
        /^(?:zum [^!?]{2,65}konzern gehören (?:die |unsere )?vollkonsolidierten tochter|(?:wir sind )?(?:die |ein |eine )?[^!?]{0,40}handelsgruppe des [^!?]{2,55}konzerns)\b/iu.test(
          line,
        ) ||
        /^als teil (?:der|des) [^.!?]{2,100}\b(?:gmbh|ag|holding|group|gruppe)\b[^.!?]{0,250}\b(?:ist|sind)\b[^.!?]{2,100}\b(?:gruppe|group|konzern)\b/iu.test(
          line,
        ),
    );
    if (parent)
      facts.parent_company = {
        value: parent.slice(0, 180),
        source_url: origin,
      };
    const venture = lines.find((line) =>
      /(?:^|[.!?]\s+)(?:wir sind|[\p{L}\p{N} .&-]{2,60} ist) (?:das|ein) joint[- ]venture (?:von|zwischen) /iu.test(
        line,
      ),
    );
    if (!parent && venture)
      facts.group_unclear = {
        value: venture.slice(0, 180),
        source_url: origin,
      };
  }
  if (
    !imprint &&
    /^\/(?:[a-z]{2}\/?)?$/iu.test(page.url.pathname) &&
    employer
  ) {
    // REGIONAL SEARCH: Accept a homepage seat statement only when it explicitly names the legal employer.
    const expected = legalNameParts(employer);
    if (
      expected.form &&
      lines.some((line) => {
        const statement =
          /\b(?:firmen|unternehmens|gesellschafts)sitz (?:der|des) (.{2,100}?) (?:liegt|ist|befindet sich) in (?:deutschland|germany)\b/iu.exec(
            line,
          );
        if (!statement) return false;
        const declared = legalNameParts(statement[1]);
        return (
          declared.form === expected.form && declared.brand === expected.brand
        );
      })
    )
      facts.seat_country = { value: "DE", source_url: origin };
  }
  if (!imprint && !managementPage.test(page.url.pathname)) return facts;
  const privacy = lines.findIndex((line) =>
    /^(?:Datenschutzbeauftragte|Aufsichtsbehörde|zuständige Aufsicht|data protection officer)/iu.test(
      line,
    ),
  );
  const corporate = privacy < 0 ? lines : lines.slice(0, privacy);
  const names = new Set();
  for (const [index, line] of corporate.entries()) {
    const match = role.exec(line);
    if (!match) continue;
    const inline = match[1]
      .replace(
        /^(?:die |den )?(?:Geschäftsführer(?:in)?|Geschäftsführung|Inhaber(?:in)?|Owner)\s*:?\s*/iu,
        "",
      )
      .trim();
    for (const [offset, line] of (inline
      ? [inline, ...corporate.slice(index + 1, index + 4)]
      : corporate.slice(index + 1, index + 5)
    ).entries()) {
      if (role.test(line)) break;
      const values = line
        .split(/\s+(?:und|and|&)\s+|[,;]/iu)
        .map((part) =>
          part.trim().replace(titles, "").replace(diploma, "").trim(),
        )
        .filter(Boolean);
      if (
        !values.length ||
        values.some(
          (name) =>
            !director.test(name) ||
            /register|handelsregister|amtsgericht|datenschutz|haftung|kontakt|anschrift|vertretung|geschäftsführung|aufmessung|behörde|\b(?:gmbh|ag|kg|ug|se)\b/iu.test(
              name,
            ),
        )
      )
        break;
      for (const value of values) names.add(value);
      if (offset === 0 && inline.includes(";")) break;
    }
  }
  if (names.size)
    facts.management = { value: [...names].join(", "), source_url: origin };
  if (!imprint) return facts;
  const germanAddress =
    /^(?:D[E]?[- ])?\d{5}\s+(\p{Lu}[\p{L}\p{M} .()/-]{1,60}?)(?:,\s*(?:Germany|Deutschland))?$/u;
  const germanRegister =
    /(?:Registergericht|Amtsgericht)\s*:?\s*\p{Lu}|\bHR[AB]\s*\d+/u;
  const organizations = parsed.organizations;
  const legalNames = [
    ...new Set(
      organizations
        .map((org) => org.legalName)
        .filter((value) => typeof value === "string" && hasLegalName(value)),
    ),
  ];
  if (!legalNames.length)
    legalNames.push(
      ...new Set(
        corporate
          .slice(0, 25)
          .filter(
            (line) =>
              line.length <= 110 &&
              hasLegalName(line) &&
              !/^(?:verantwortlich|vertreten|anbieter dieser|kontakt|impressum|powered by)/iu.test(
                line,
              ),
          ),
      ),
    );
  if (legalNames.length === 1)
    facts.legal_name = { value: legalNames[0], source_url: origin };
  const courtLine = corporate
    .map(
      (line) =>
        /^(?:Registergericht\s*:?\s*)?Amtsgericht\s*:?\s+(.+)$/iu.exec(
          line,
        )?.[1] ?? /^Registergericht\s*:?\s+(.+)$/iu.exec(line)?.[1],
    )
    .find(Boolean);
  const court = courtLine?.split(/[,;]|\bHR[AB]\b/u)[0].trim();
  const number = corporate
    .map((line) => line.match(/\bHR[AB]\s*\d+(?:\s+[A-Z]{1,3})?\b/u)?.[0])
    .find(Boolean);
  const registerId = registerKey(number, court);
  if (registerId)
    facts.register_identity = {
      value: registerId,
      source_url: origin,
      label: `${number} · ${court}`,
    };
  const countries = new Set(
    organizations
      .map((org) => org.address?.addressCountry)
      .map((country) => (typeof country === "string" ? country : country?.name))
      .filter(Boolean),
  );
  const germanCountry = /^(?:DE|DEU|Deutschland|Germany)$/i;
  const foreignCodes = {
    österreich: "AT",
    austria: "AT",
    schweiz: "CH",
    switzerland: "CH",
    niederlande: "NL",
    netherlands: "NL",
    frankreich: "FR",
    france: "FR",
    luxemburg: "LU",
    "united kingdom": "GB",
  };
  if (countries.size === 1) {
    const declared = [...countries][0].trim();
    const code =
      foreignCodes[declared.toLowerCase()] ??
      (/^[A-Z]{2}$/.test(declared) && declared !== "EU" ? declared : null);
    if (code && !germanCountry.test(code))
      facts.seat_country = { value: code, source_url: origin };
  } else if (countries.size > 1) {
    facts.seat_conflict = {
      value: "Widersprüchliche Sitzangaben",
      source_url: origin,
    };
  }
  const register = lines.findIndex((line) => germanRegister.test(line));
  const thirdParty = lines.findIndex((line) =>
    /^(?:Datenschutzbeauftragte|Aufsichtsbehörde)/iu.test(line),
  );
  const addressEnd =
    register >= 0 ? register + 1 : thirdParty >= 0 ? thirdParty : lines.length;
  const businessLines = lines.slice(0, addressEnd);
  const addresses = businessLines
    .map((line) => germanAddress.exec(line))
    .filter(Boolean);
  const declaredSeat = corporate
    .map((line, index) => {
      const match =
        /^(?:Sitz der Gesellschaft|Gesellschaftssitz|Unternehmenssitz|Geschäftssitz|Registered office)\s*:?[\t ]*(.*)$/iu.exec(
          line,
        );
      if (!match) return null;
      const value = (match[1] || corporate[index + 1] || "").trim();
      return /^\p{Lu}[\p{L}\p{M} .()/-]{1,60}$/u.test(value) ? value : null;
    })
    .find(Boolean);
  if (
    (countries.size &&
      [...countries].every((country) => germanCountry.test(country))) ||
    (!countries.size &&
      (addresses.length || declaredSeat) &&
      (register >= 0 ||
        businessLines.some(
          (line) =>
            germanCountry.test(line) ||
            /,\s*(?:Germany|Deutschland)$/iu.test(line),
        )))
  ) {
    facts.seat_country = { value: "DE", source_url: origin };
    const cities = [
      ...new Set(
        organizations
          .filter((org) =>
            germanCountry.test(
              org.address?.addressCountry?.name ??
                org.address?.addressCountry ??
                "",
            ),
          )
          .map((org) => org.address?.addressLocality)
          .filter((city) => typeof city === "string" && city.trim()),
      ),
    ];
    if (!cities.length && declaredSeat) cities.push(declaredSeat);
    if (!cities.length)
      cities.push(...new Set(addresses.map(([, city]) => city.trim())));
    if (cities.length === 1)
      facts.city = { value: cities[0], source_url: origin };
    const street = organizations
      .map((org) => org.address?.streetAddress)
      .find((value) => typeof value === "string" && value.trim());
    const postcode = organizations
      .map((org) => org.address?.postalCode)
      .find((value) => typeof value === "string" && /^\d{5}$/.test(value));
    const addressLine =
      addresses.length === 1 ? businessLines.indexOf(addresses[0][0]) : -1;
    const printedStreet =
      addressLine > 0 &&
      /\d[\da-z]?(?:\s*[-/]\s*\d+)?$/i.test(businessLines[addressLine - 1])
        ? businessLines[addressLine - 1]
        : null;
    const addressValue =
      street && postcode && cities.length === 1
        ? `${street}, ${postcode} ${cities[0]}`
        : printedStreet && `${printedStreet}, ${businessLines[addressLine]}`;
    if (addressValue)
      facts.registered_address = { value: addressValue, source_url: origin };
  }
  const liquidation = lines.find((line) =>
    /^(?:Unternehmensstatus\s*:\s*(?:Insolvenz|in Liquidation)|(?:Die )?.{2,95}\b(?:GmbH|AG|UG|KG|SE)\s+(?:i\.\s*L\.|in Liquidation))\s*\.?$/iu.test(
      line,
    ),
  );
  if (liquidation)
    facts.closed = { value: liquidation.slice(0, 180), source_url: origin };
  return facts;
}

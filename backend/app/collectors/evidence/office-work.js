/**
 * OFFICE WORK: Extract concrete office and knowledge-work responsibilities from identifiable
 * employer departments and activities.
 */

import { legalNameParts } from "./company-identity.js";
import { entities, internalHtml } from "../websites/html.js";
import { words } from "../vacancies/signals.js";

/**
 * OFFICE WORK: Recognize departments and duties such as accounting, purchasing, administration
 * and technical planning.
 */
const department =
  "buchhaltung|rechnungswesen|finanzabteilung|verwaltung|personalabteilung|personalwesen|einkauf|beschaffung|vertrieb|verkauf|innendienst|kundenservice|kundendienst|kundenbetreuung|auftrags(?:abwicklung|bearbeitung)|projektmanagement|arbeitsvorbereitung|technische planung|konstruktion|technisches büro|ingenieurbüro|administration|accounting|purchasing|procurement|sales|customer service|human resources|project management|engineering office|order processing";
const activity = words(department);
const owner = words("unser(?:e[rsnm]?)?|our");
const internalRole = words(
  "abteilung|team|ansprechpartner(?:in|innen)?|leitung|mitarbeitende|zuständig|verantwortlich|department|staff|responsible|head of",
);
const ownDepartment = words(
  `(?:unser(?:e[rsnm]?)?|our)\\s+(?:(?:eigen\\w*|intern\\w*|technisch\\w*|kaufmännisch\\w*|zentral\\w*)\\s+){0,2}(?:${department})`,
);
const disqualifying =
  /^(?:unsere (?:kunden|partner)|our (?:customers|clients|partners))\b|(?:für (?:dritte|(?:unsere |externe )?kunden|mandanten)|for (?:our |external )?(?:customers|clients)|referenz(?:kunde|projekt)|ausgelagert|outsourc|vakanz|stellenangebot|bewerb|wir suchen|we are hiring|kein(?:e|en)? eigene|ehemalig|formerly|fachbeitrag|webinar)/iu;
const privateDetails = /@|(?:\+\d|\b0\d{2,})[\d ()/-]{5,}/u;
const ownOperation =
  /\b(?:wir|unser(?:e[rsnm]?)? (?:team|büro|ingenieure|konstrukteur\w*|disponent\w*|mitarbeitend\w*)|we|our (?:team|staff|engineers))\s+(?:(?:selbst|intern|eigenständig|täglich|zudem|auch|unter anderem|in-house)\s+)?(?:planen|projektieren|berechnen|konstruieren|verwalten|bearbeiten|verbuchen|erfassen|disponieren|koordinieren|erstellen|kalkulieren|prüfen|manage|plan|coordinate|prepare|process|design)\b/iu;
const officeOutput =
  /(?:gebäudeinstallationen|(?:technische|elektrotechnische|statische) (?:zeichnun\w+|planun\w+|berechnun\w+|dokumentation)|(?:schalt|stromlauf|bau|montage|fahr|touren)plän\w*|(?:baustellen|fertigungs)planung|wohnanlagen|mietverträ\w+|betriebskosten|buchhaltung|eingangsrechnun\w+|lohnabrechnun\w+|bestellun\w+|aufträ\w+|angebote|einsatzpläne|reparaturaufträ\w+|bestellfreigab\w+|kundenanfrag\w+|(?:technical|engineering) (?:drawings?|documentation)|purchase orders?|rental agreements?|service requests?|invoices)/iu;
const thirdPartyOperation =
  /^(?:unsere (?:kunden|partner)|our (?:customers|clients|partners))\b|(?:externe (?:dienstleister|anbieter)|durch (?:einen|unsere) partner|external (?:providers|contractors)|referenz(?:kunde|projekt)|fallstudie|kundengeschichte|ausgelagert|outsourc|vakanz|stellenangebot|bewerb|wir suchen|we are hiring|ehemalig|formerly|kein(?:e|en)? eigene|\b(?:nicht|ohne)\b)/iu;
/**
 * OFFICE WORK: Match first-party page paths likely to contain organizational roles or
 * responsibilities.
 */
export const officePage =
  /\/(?:team|ansprechpartner|abteilungen|organisation|organigramm|mitarbeitende|unternehmensstruktur|contact|kontakt|ueber-uns|über-uns|about(?:-us)?|unternehmen)(?:[\/_-]|\.html?$|$)/iu;
const excludedPage =
  /\/(?:impressum|imprint|datenschutz|privacy|karriere|careers?|jobs?|stellenangebote|news|blog|aktuelles|referenzen)(?:[\/_-]|\.html?$|$)/iu;
const servicePage =
  /\/(?:leistungen|dienstleistungen|services|geschäftsfelder|produkte)(?:[\/_-]|\.html?$|$)/iu;
const serviceDutyHeading =
  /^(?:technische planung und konstruktion|konstruktion und technische dokumentation|elektrotechnische planung|statische berechnungen|technische bauplanung|kaufmännische auftragsabwicklung|verwaltung von (?:wohnanlagen|mietobjekten)|transportplanung und disposition|tourenplanung und disposition)$/iu;
const organisationHeading =
  /^(?:unser team|(?:unsere|ihre) (?:abteilungen|ansprechpartner|organisation)|organisation(?:sstruktur)?|organigramm|team|our (?:team|departments)|departments)\b/iu;
const departmentHeading = new RegExp(
  `^(?:(?:abteilung|team|leitung|leiter(?:in)?|department|head of)\\s*[:–-]?\\s*)?(?:${department})(?:\\s*(?:und|&|and|/)\\s*(?:${department}))?(?:\\s*\\(?(?:abteilung|team|department)\\)?)?$`,
  "iu",
);

const clean = (text) => text.replace(/\s+/gu, " ").trim();

/**
 * OFFICE WORK: Test whether the text supports an actual employer office duty. Generic office
 * references and marketing language are insufficient.
 */
export function explicitOfficeDuty(text) {
  if (
    typeof text !== "string" ||
    text.length > 280 ||
    /^["„“»«]/u.test(text) ||
    privateDetails.test(text)
  )
    return false;
  const departmentDuty =
    !disqualifying.test(text) &&
    activity.test(text) &&
    owner.test(text) &&
    (ownDepartment.test(text) ||
      (internalRole.test(text) &&
        /(?:übernimmt|betreut|bearbeitet|koordiniert|verantwortet|handles|manages|coordinates)/iu.test(
          text,
        )));
  // Work performed by the company can be part of a customer service. The sentence must name its own action and deliverable.
  return (
    departmentDuty ||
    (!thirdPartyOperation.test(text) &&
      ownOperation.test(text) &&
      officeOutput.test(text))
  );
}

/**
 * AI EXTRACTION: Validate a proposed source quote for employer scope and an actual duty beyond
 * the fixed templates.
 */
export function quotedOfficeDuty(text) {
  const scope = words("wir|unser\\w*|we|our");
  return (
    typeof text === "string" &&
    text.length <= 280 &&
    !/^["„“»«]/u.test(text) &&
    !privateDetails.test(text) &&
    !thirdPartyOperation.test(text) &&
    scope.test(text) &&
    (activity.test(text) || officeOutput.test(text)) &&
    /(?:zuständig|verantwort|bearbeit|abwick|erstell|leit(?:et|en)|steuer|betreu|plan|koordinier|betreib|manag|organisier|disponier|kalkulier|rechn)/iu.test(
      text,
    )
  );
}

/**
 * OFFICE WORK: Collect short first-party passages suitable for quote-checked extraction.
 */
export function officeDutyExcerpts(page, parsed) {
  if (excludedPage.test(page.url.pathname)) return [];
  return (parsed.mainText ?? parsed.plain)
    .split(/\n|(?<=[.!?])\s+/u)
    .map(clean)
    .filter(quotedOfficeDuty)
    .slice(0, 6)
    .map((text) => ({ text, source_url: page.url.href }));
}

/**
 * OFFICE WORK: Return a sourced office-work observation from employer-specific structured data,
 * responsibilities or organizational descriptions.
 */
export function officeWorkFact(page, parsed, employer) {
  if (excludedPage.test(page.url.pathname)) return null;
  const expected = legalNameParts(employer);
  const scopedOrg = (parsed.organizations ?? []).filter(
    ({ name, legalName }) => {
      const declared = legalNameParts(legalName ?? name);
      return (
        expected.brand &&
        declared.brand === expected.brand &&
        (!expected.form || expected.form === declared.form)
      );
    },
  );
  const structured = scopedOrg
    .flatMap(({ department: departments }) => [departments].flat())
    .map((item) => item?.name)
    .find(
      (name) => typeof name === "string" && departmentHeading.test(clean(name)),
    );
  if (structured)
    return {
      value: clean(structured),
      source_url: page.url.href,
      basis: "declared_department",
    };

  const html = internalHtml(page.html);
  const content = (
    html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/iu)?.[1] ?? html
  ).replace(
    /<(nav|aside|footer|header|blockquote)\b[^>]*>[\s\S]*?<\/\1>/giu,
    " ",
  );
  const blocks = entities(
    content
      .replace(
        /<\/?(?:div|li|p|section|h[1-6]|br|th|td|dt|dd)\b[^>]*>/giu,
        "\n",
      )
      .replace(/<[^>]*>/gu, " "),
  )
    .split(/\n|(?<=[.!?])\s+/u)
    .map(clean)
    .filter(Boolean)
    .slice(0, 250);
  const sentence = [
    ...blocks,
    ...scopedOrg.map(({ description }) => description),
  ].find(explicitOfficeDuty);
  if (sentence)
    return {
      value: sentence,
      source_url: page.url.href,
      basis: "internal_duty",
    };

  // OFFICE WORK: Treat department labels as evidence only in the employer's own organizational context.
  const headings = [
    ...content.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/giu),
  ]
    .slice(0, 30)
    .map(([, item]) => clean(entities(item.replace(/<[^>]*>/gu, " "))));
  if (servicePage.test(page.url.pathname)) {
    const service = headings.find((title) => serviceDutyHeading.test(title));
    const index = service && blocks.indexOf(service);
    const context =
      typeof index === "number" &&
      blocks.slice(Math.max(index - 1, 0), index + 3).join(" ");
    if (
      context &&
      !thirdPartyOperation.test(context) &&
      !/partner übernehmen|externe unterstützung|über (?:unsere|einen) partner|vermittlung (?:von|an)/iu.test(
        context,
      )
    ) {
      return {
        value: service,
        source_url: page.url.href,
        basis: "published_service",
      };
    }
  }
  const section = blocks.findIndex(
    (title) => title.length <= 60 && organisationHeading.test(title),
  );
  const organisation =
    headings.find((title) => organisationHeading.test(title)) ??
    blocks[section];
  const sectionBlocks =
    section >= 0 ? blocks.slice(section + 1, section + 33) : [];
  const labeled = sectionBlocks.flatMap((label, index) => {
    const listing = sectionBlocks[index + 1];
    return /^(?:zuständig für (?:die bereiche|den bereich)|responsible for)\s*:?$/iu.test(
      label,
    ) &&
      listing?.length < 150 &&
      activity.test(listing) &&
      !privateDetails.test(listing) &&
      !disqualifying.test(listing)
      ? [`${label} ${listing}`]
      : [];
  });
  const unit =
    organisation &&
    (officePage.test(page.url.pathname) ||
      /^\/(?:[a-z]{2}\/?)?$/iu.test(page.url.pathname)) &&
    (sectionBlocks.find((title) => departmentHeading.test(title)) ??
      labeled[0]);
  return unit
    ? {
        value: `${organisation} · ${unit}`,
        source_url: page.url.href,
        basis: "department_heading",
      }
    : null;
}

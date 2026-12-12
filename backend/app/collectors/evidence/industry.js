/**
 * INDUSTRY: Read company activity from public website evidence and map it to the sectors used by
 * the ICP.
 */

/**
 * INDUSTRY: Normalized sector dictionary shared by source normalization, qualification and
 * optional model classification.
 */
const sectors = [
  [
    "Personaldienstleistungen",
    /personaldienstleist|personalvermittl|arbeitnehmerüberlassung|zeitarbeit|recruitment agenc|staffing agenc|(?:fachkräftegewinnung|recruiting) mit einstellungsgarantie|garantierte fachkräftegewinnung für/iu,
  ],
  [
    "Bildung und Weiterbildung",
    /bildungsträger|weiterbildungs[- ]?(?:anbieter|institut)|bildungsanbieter|bildungsinstitut|berufliche weiterbildung|training provider|adult education|bildungsgutschein|zertifikatskurs|^wir bieten weiterbildungen\b|zertifizierte weiterbildungen?\b|weiterbildung (?:zum|zur|in|für)\b/iu,
  ],
  [
    "Kanzleien",
    /rechtsanwal|anwaltskanzlei|law firm|steuerberat|tax advisory|wirtschaftsprüf|^kanzlei$/iu,
  ],
  [
    "Architekturbüros",
    /architekturbüro|architekt(?:en|innen)büro|architectural (?:practice|firm)|^(?:architektur|architecture)$/iu,
  ],
  [
    "IT und Software",
    /it[- ](?:dienstleist|beratung|systemhaus|service)|it[- ] und .{0,26}beratung|managed (?:it )?services? provider|information technology consulting|(?:beratung auf dem gebiet|dienstleistungen) der informationstechnologie|it consulting|programmierungstätigkeiten|software[- ]?(?:entwickl|herstell|development|consulting|publishing|anbieter|produkte| company)|software as a service|saas[- ](?:plattform|anbieter)|software (?:for|für)|entwick(?:lung|eln) von software|entwicklung und vertrieb von software|web development agency|(?:atlassian|devops|sap)[- ]?(?:consulting|beratung|partner)|(?:managed (?:php )?(?:cloud )?hosting|platform as a service)|(?:ki|ai)\s*(?:&|und|and)\s*automation[- ](?:agentur|agency)|^(?:software|informationstechnologie|computer programming)$/iu,
  ],
  [
    "Logistik und Transport",
    /logistik|\btransport(?:dienst|logistik|unternehmen|ation)?\b|spedition|freight forward|supply chain services|paket(?:dienst|versand|zustellung)|parcel (?:delivery|shipping)|fracht|lager(?:haltung|logistik)|stückgut|güterverkehr/iu,
  ],
  [
    "Maschinenbau",
    /maschinenbau|maschinenhersteller|anlagenbau|sondermaschinen|mechanical engineering|machine manufactur/iu,
  ],
  [
    "Gesundheitswesen",
    /gesundheits(?:wesen|versorgung|dienstleist|pflege)|medizinische versorgung|fachklinik|pflegeeinrichtung|gesundheitsdienstleister|health ?care|medical care|pflegedienst|arztpraxis|krankenhaus/iu,
  ],
  [
    "Finanzdienstleistungen",
    /finanzdienstleist|asset[- ]?manage(?:r|ment)|vermögensverwalt|fondsboutique|kapitalverwaltungsgesellschaft|investment management|bankwesen|kreditvermittl|darlehensvermittl|kurzzeitkredit|versicherungsmakler|versicherungsvermittlung|versicherungsunternehmen|insurance broker|insurance carrier/iu,
  ],
  [
    "Immobilien",
    /immobilien|hausverwaltung|facility[- ]?management|property management|real estate/iu,
  ],
  [
    "Energieversorgung",
    /energieversorgung|erneuerbare energien|photovoltaik(?:anlagen)?|windenergieanlagen|renewable energy|stromversorgung|energieerzeugung|energieversorger|solar(?:anlagen|energie)|solar (?:panels|energy|systems)/iu,
  ],
  [
    "Bauwesen und Handwerk",
    /bauunternehmen|bauwesen|hochbau|tiefbau|generalunternehmer|construction company|handwerksbetrieb|dachdeckerei|elektroinstallation|schreinerei|sanitärtechnik|baumaschinenvermietung|vermietung von baumaschinen|construction equipment rental/iu,
  ],
  [
    "Handel und E-Commerce",
    /großhandel|einzelhandel|fachhandel|versandhandel|lebensmittelhandel|wholesal|elektronisch(?:er|en) handel|online[- ]handel|e[- ]commerce|onlineshop|webshop|stahlhandel|stahlhändler|steel trad(?:er|ing)|\bretail\b|^(?:handel|trading)$/iu,
  ],
  [
    "Marketing und Kommunikation",
    /marketingagentur|werbeagentur|kommunikationsagentur|pr[- ]agentur|digital marketing agency|publishing|verlag|medienproduktion|videoproduktion|werbetechnik|filmproduktion/iu,
  ],
  [
    "Unternehmensberatung",
    /unternehmensberatung|managementberatung|management consulting|business consulting|strategieberatung|^beratung$/iu,
  ],
  [
    "Produktion und Industrie",
    /produktion und industrie|verarbeitend(?:es|e) gewerbe|metallverarbeitung|kunststoff(?:technik|verarbeitung)|technische kunststoffe|spritzguss|fertigungsbetrieb|fertigung von|herstell(?:er|ung) von|manufactur(?:ing|er)|baustoffhersteller|medizintechnik|laborgeräte|biotechnolog|pharmaunternehmen|lebensmittelproduktion|fahrzeugbau|elektrotechnik|industrie · fertigung|\b(?:produzier(?:en|t)|fertigen|lohnfertigung)\b/iu,
  ],
  [
    "Dienstleistungen",
    /hotelbetrieb|gastgewerbe|veranstaltungsservice|reiseveranstalter|tour operator|hospitality group|gebäudereinigung|reinigungsdienst|gastronomie|sicherheitsdienst/iu,
  ],
];

/**
 * INDUSTRY: Expose the vocabulary used to validate classified sectors.
 */
export const industryCategories = sectors.map(([value]) => value);
const offer =
  /\b(?:wir (?:sind|bieten|entwickeln|verkaufen|vertreiben|liefern|produzieren|fertigen|betreiben|transportieren|beraten)|unser(?:e[rs]?)? (?:kerngeschäft|angebot|unternehmen|geschäft|leistungen)|spezialisiert auf|entwickelt und produziert|ist ein(?:e)?|our (?:core business|company|services)|we (?:are|offer|build|manufacture|provide|sell)|specializ\w+ in|gegenstand des unternehmens)\b/iu;
const contextOnly =
  /\b(?:wir (?:nutzen|verwenden|setzen auf)|für unsere eigenen abläufe|im eigenen betrieb|unser interner?|we (?:use|rely on)|our internal|kundenreferenz|referenzkunde|success story|case study|partnerunternehmen)\b/iu;
const excludedPage =
  /karriere|career|\/jobs?\b|stellenangebote|datenschutz|privacy|\/(?:blog|news|aktuelles|pressemitteilungen|magazin)(?:\/|$)|kunden(?:stimmen|geschichten|referenzen)|customer-stories|case-stud(?:y|ies)|\/referenzen\b/iu;
const legalPage = /impressum|imprint|legal-notice/iu;
const servicePage =
  /leistungen|services|produkte|products|angebot|lösungen|loesungen|solutions/iu;
const ownOperation =
  /\b(?:wir (?:bieten|betreiben|transportieren|produzieren|fertigen|behandeln|versorgen|liefern)|unser kerngeschäft|(?:ist|sind) ein(?:e)?(?: [\p{L}-]+){0,3} weiterbildungs[- ]?(?:institut|anbieter)|we (?:provide|offer|run|operate|transport|manufacture|treat)|our core business|gegenstand des unternehmens)\b/iu;
const softwareProduct =
  /\b(?:(?:ki|ai)[-\s]+(?:sprachassistent|software|app|companion|voice assistant|documentation assistant)|(?:pflegedokumentations|sprachassistenz|workflow)[-\s]?(?:app|software)|(?:unsere|our)\s+(?:[\p{L}-]+[-\s]+){0,2}(?:software|app)\s+(?:für|for|helps|automatisiert|automates)|(?:wir (?:entwickeln|vertreiben|verkaufen)|we (?:develop|sell|build))\b.{0,60}\b(?:software|saas|mobil(?:e|en) app)\b)/iu;
const analyticsProduct =
  /\b(?:AI\s*(?:&|and)\s*Advanced Analytics|KI[- ]gestützte Analytik)\b.{0,125}\b(?:digital twins?|device management|equipment management|inspection management)\b/iu;
const productDetail = /\/(?:products?|produkte)\/[^/]+/iu;
const useOnly =
  /\b(?:nutzt|nutzen|setz(?:t|en) .{0,45} ein|setz(?:t|en) auf|setz(?:t|en) .{0,20} voraus|uses|using|adopted|implements internally)\b/iu;
const audienceOnly =
  /^(?:für (?:die |den |das )?|for (?:the )?|unsere (?:kunden|partner)|kunden (?:aus|in)\b|wir (?:beliefern|beraten|unterstützen) (?:kunden|unternehmen) (?:aus|in)\b|branchen und kunden|industrie[ -]lösungen für)/iu;
const physicalOperation =
  /\b(?:wir (?:fertigen|produzieren|transportieren|behandeln|reparieren|verarbeiten)|we (?:manufacture|transport|treat|repair|cultivate))\s+[\p{L}]|^(?:gegenstand des unternehmens(?: ist)?[\s:]+)?(?:herstellung|fertigung|reparatur|bearbeitung|verarbeitung|montage|instandhaltung) (?:und (?:vertrieb|montage|reparatur) )?(?:von|für) (?:[^\n]{6,160})/iu;
const materialObject =
  /\b(?:metall\w*|kunststoff\w*|anlagen|maschinen|bauteil\w*|gehäuse|möbel|fahrzeug\w*|gebäude\w*|dach\w*|schalt\w*|strom\w*|werkzeug\w*|verpack\w*|komponenten|textilien|lebensmittel|wohn\w*|fracht|metal|tools|machinery|buildings?|equipment)\b/iu;
const technicalOffer =
  /\b(?:sap[- ]?(?:beratung(?:shaus)?|consulting)|managed (?:php )?(?:cloud )?hosting|(?:ki|ai)\s*(?:&|und|and)\s*automation[- ](?:agentur|agency)|it[- ] und .{0,26}beratung|wir (?:betreiben|bieten) .{0,34}(?:hosting|rechenzentren)|software company|platform as a service|iot connectivity platform)\b/iu;
const staffingOffer =
  /^(?:wir (?:sind|bieten) .{0,90})?(?:recruiting|fachkräftegewinnung) mit einstellungsgarantie\b|^garantierte fachkräftegewinnung für\b|^(?:wir besetzen stellen|wir vermitteln fachkräfte) für (?:unsere )?(?:kunden|unternehmen|arbeitgeber)\b/iu;

function sellsSoftware(text) {
  return (
    (softwareProduct.test(text) || technicalOffer.test(text)) &&
    !useOnly.test(text) &&
    !contextOnly.test(text)
  );
}

/**
 * INDUSTRY: Normalize a published category or phrase to the first recognized sector label.
 */
export function industryCategory(value) {
  if (typeof value !== "string") return null;
  if (staffingOffer.test(value.trim())) return "Personaldienstleistungen";
  return (
    sectors.find(
      ([category]) => category.toLowerCase() === value.trim().toLowerCase(),
    )?.[0] ??
    sectors.find(([, pattern]) => pattern.test(value))?.[0] ??
    null
  );
}

// ICP FILTERING: Classify what the employer offers or operates. Its internal use of software is compatible with a non-IT core business.
/**
 * INDUSTRY: Extract sourced statements from company copy and metadata. Tag ownership and
 * explicitness so internal tool use and client examples do not dominate.
 */
export function businessText(page, parsed) {
  if (excludedPage.test(page.url.pathname)) return [];
  const clean = (value) =>
    value
      ?.replace(/[\p{L}\p{N}._+'-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 280);
  const isLegal = legalPage.test(page.url.pathname);
  const isService = servicePage.test(page.url.pathname);
  const purpose =
    /gegenstand des unternehmens|unternehmensgegenstand|berufsbezeichnung\s*:\s*(?:kredit|darlehens)vermittler/iu;
  const lines = (isLegal ? parsed.plain : (parsed.mainText ?? parsed.plain))
    .split("\n")
    .map(clean)
    .filter(Boolean)
    .slice(0, 220)
    .flatMap((line, index, blocks) => {
      if (isLegal)
        return purpose.test(line)
          ? [line + (line.length < 50 ? ` ${blocks[index + 1] ?? ""}` : "")]
          : [];
      return line
        .split(/(?<=[.!?])\s+/u)
        .filter(
          (part) =>
            offer.test(part) ||
            technicalOffer.test(part) ||
            staffingOffer.test(part) ||
            (isService &&
              physicalOperation.test(part) &&
              materialObject.test(part)) ||
            (isService && part.length >= 12 && industryCategory(part)),
        );
    })
    .filter((line) => !contextOnly.test(line) && !audienceOnly.test(line));
  const descriptions = isLegal
    ? []
    : [
        ...parsed.organizations.map((org) => org.description),
        parsed.description,
        ...(parsed.headings
          ?.filter(
            ({ tag, text }) =>
              isService || tag !== "h2" || technicalOffer.test(text),
          )
          .map(({ text }) => text) ?? [parsed.heading]),
      ]
        .filter((item) => typeof item === "string")
        .map(clean)
        .filter(
          (line) =>
            (line.length >= 20 || Boolean(industryCategory(line))) &&
            !contextOnly.test(line) &&
            !audienceOnly.test(line),
        );
  const observations = [...new Set([...lines, ...descriptions])].map(
    (text) => ({
      text,
      source_url: page.url.href,
      explicit:
        offer.test(text) ||
        staffingOffer.test(text) ||
        ((isService || isLegal) &&
          physicalOperation.test(text) &&
          materialObject.test(text)) ||
        (isService && Boolean(industryCategory(text))),
      owned_product:
        (sellsSoftware(text) &&
          (offer.test(text) ||
            isService ||
            descriptions.includes(text) ||
            technicalOffer.test(text))) ||
        (productDetail.test(page.url.pathname) &&
          analyticsProduct.test(text) &&
          !useOnly.test(text)),
      owned_operation:
        (ownOperation.test(text) ||
          staffingOffer.test(text) ||
          (isLegal && purpose.test(text))) &&
        !sellsSoftware(text),
      concrete_operation:
        physicalOperation.test(text) &&
        materialObject.test(text) &&
        !/\b(?:software|saas|webapps?|digital(?:e[rsnm]?) (?:plattformen?|anwendungen?))\b/iu.test(
          text,
        ) &&
        !sellsSoftware(text) &&
        !useOnly.test(text) &&
        (!/^(?:herstellung|fertigung|reparatur|bearbeitung|verarbeitung|montage|instandhaltung)/iu.test(
          text,
        ) ||
          isService ||
          isLegal),
      ...(isLegal ? { purpose: true } : {}),
    }),
  );
  return observations
    .sort((a, b) => evidenceStrength(b) - evidenceStrength(a))
    .slice(0, 8);
}

function evidenceStrength({ owned_product, owned_operation, explicit }) {
  return owned_product || owned_operation ? 2 : explicit ? 1 : 0;
}

/**
 * INDUSTRY: Return the strongest industry evidence or a conflict when the same page shows
 * competing activities.
 */
export function industryFact(page, parsed) {
  if (excludedPage.test(page.url.pathname)) return null;
  const structured = parsed.organizations
    .map((org) => org.industry)
    .filter(
      (value) =>
        typeof value === "string" && value.trim() && value.length <= 120,
    );
  const explicit = parsed.plain
    .match(/(?:^|\n)\s*(?:Branche|Industry)\s*:\s*([^\n]{2,100})/iu)?.[1]
    ?.trim();
  const candidates = [...structured, explicit]
    .filter(Boolean)
    .map((excerpt) => ({ value: industryCategory(excerpt), excerpt }))
    .filter(({ value }) => value);
  const source_url = page.url.href;
  if (new Set(candidates.map(({ value }) => value)).size > 1)
    return { conflict: true, source_url };
  if (candidates.length)
    return { ...candidates[0], source_url, basis: "published" };
  const texts = businessText(page, parsed);
  const matching = texts
    .filter(({ text }) => !useOnly.test(text))
    .map(({ text, explicit, owned_operation, purpose }) => ({
      value: industryCategory(text),
      excerpt: text,
      explicit,
      owned_operation,
      ...(purpose && owned_operation ? { basis: "legal_purpose" } : {}),
    }))
    .filter(({ value }) => value);
  const explicitMatches = matching.filter(({ explicit }) => explicit);
  const declaredOperations = [
    ...new Set(
      explicitMatches
        .filter(({ owned_operation }) => owned_operation)
        .map(({ value }) => value),
    ),
  ];
  const competingOperations =
    declaredOperations.filter(
      (value) =>
        value !== "Dienstleistungen" &&
        (value !== "Produktion und Industrie" ||
          !declaredOperations.includes("Maschinenbau")),
    ).length > 1;
  const mixedOffer =
    explicitMatches.some(({ value }) => value === "IT und Software") &&
    explicitMatches.some(({ value }) => value !== "IT und Software");
  if (competingOperations || mixedOffer) {
    return {
      conflict: true,
      source_url,
      material: competingOperations || declaredOperations.length > 0,
    };
  }
  const match = matching.find(({ explicit }) => explicit) ?? matching[0];
  if (match)
    return {
      value: match.value,
      source_url,
      basis: match.basis ?? "website",
      excerpt: match.excerpt,
      explicit: match.explicit,
      owned_operation: match.owned_operation,
    };
  return null;
}

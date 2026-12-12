/**
 * DATABASE: Seed a reproducible, entirely fictional portfolio dataset.
 * Websites and email addresses use IANA example domains. Telephone numbers are
 * from the Bundesnetzagentur's reserved Berlin range for media productions.
 */

import { normalizeName } from "../../collectors/companies/wikidata.js";

const profiles = [
  {
    key: "taktfarn-fertigung",
    name: "Taktfarn Fertigung GmbH",
    industry: "Produktion und Industrie",
    employees: 42,
    activity: "Fertigung von Metallbauteilen mit eigener technischer Planung und Einkauf.",
    jobs: [
      ["KI für die interne Fertigungsplanung", ["ai"]],
      ["Technischer Einkauf", []],
      ["Personalentwicklung für das Fertigungsteam", ["training"]],
    ],
  },
  {
    key: "kieselkompass-logistik",
    name: "Kieselkompass Logistik GmbH",
    industry: "Logistik und Transport",
    employees: 85,
    activity: "Regionale Transportplanung mit Disposition und Kundenservice.",
    jobs: [["Prozessautomatisierung in der Disposition", ["automation"]]],
  },
  {
    key: "regalfunke-handel",
    name: "Regalfunke Handel GmbH",
    industry: "Handel und E-Commerce",
    activity: "Fachhandel für Ladenausstattung mit Auftragsbearbeitung.",
    jobs: [["Digitale Auftragsbearbeitung", ["digitalization"]]],
  },
  {
    key: "buerowelle-verwaltung",
    name: "Bürowelle Verwaltungsservice GmbH",
    industry: "Dienstleistungen",
    employees: 23,
    activity: "Externe Büroorganisation, Buchhaltung und Dokumentenverwaltung für kleine Betriebe.",
    conflictingSize: true,
    jobs: [["Kaufmännische Assistenz", []]],
  },
  {
    key: "nordtakt-prozessservice",
    name: "Nordtakt Prozessservice GmbH",
    industry: "Unternehmensberatung",
    employees: 32,
    activity: "Prozessberatung und Projektmanagement für Produktionsbetriebe.",
    duplicate: "nordtakt-prozessberatung",
    jobs: [["Projektleitung für Prozessverbesserung", ["process"]]],
  },
  {
    key: "nordtakt-prozessberatung",
    name: "Nordtakt Prozessberatung GmbH",
    industry: "Unternehmensberatung",
    employees: 34,
    activity: "Organisationsberatung und Projektmanagement für Produktionsbetriebe.",
    duplicate: "nordtakt-prozessservice",
    jobs: [],
  },
  {
    key: "codefalter-software",
    name: "Codefalter Software GmbH",
    industry: "IT und Software",
    employees: 270,
    activity: "Entwicklung und Vertrieb von Softwareprodukten als Kerngeschäft.",
    softwareVendor: true,
    jobs: [["ERP-Anwendungsbetreuung", ["erp"]]],
  },
];

/**
 * DATABASE: Use stable fixture IDs and sample dates relative to the import.
 * The ambiguous identity and conflicting headcount remain visible for review.
 */
export function demoEntries(now = new Date()) {
  return profiles.map(
    ({ key, name, industry, employees, activity, conflictingSize, duplicate, softwareVendor, jobs }, index) => {
      const website = `https://${key}.example.com/`;
      const snapshot = new Date(now);
      snapshot.setUTCDate(snapshot.getUTCDate() - (index + 1) * 2);
      const observedOn = snapshot.toISOString().slice(0, 10);
      const fact = (value, page = "unternehmen") => ({
        value,
        source_url: website + page,
        observed_on: observedOn,
      });
      return {
        profile: {
          external_id: key,
          source_url: website,
          name,
          normalized_name: normalizeName(name),
          country_code: "DE",
          website,
          domain: new URL(website).hostname,
          industries: [industry],
          employee_count: employees ?? null,
          employee_count_as_of: employees ? observedOn : null,
          evidence: [
            { field: "name", value: name },
            { field: "website", value: website },
            { field: "industry", ...fact(industry) },
            ...(employees ? [{ field: "employee_count", ...fact(employees) }] : []),
          ],
        },
        businessIdentity: {
          seat_country: fact("DE", "impressum"),
          core_activity: fact(activity),
          business_description: fact(activity),
          office_work: fact(activity),
          ...(softwareVendor ? { it_core: fact(true) } : {}),
          ...(conflictingSize ? {
            employee_conflict: {
              ...fact("Widersprüchliche fiktive Angaben: 23 oder 280 Mitarbeitende"),
              additional_sources: [website + "presse"],
            },
          } : {}),
          ...(duplicate ? {
            dedup_review: fact(`Mögliche Dublette: ${profiles.find((item) => item.key === duplicate).name}`),
          } : {}),
        },
        contact: {
          name: `Demo-Geschäftsleitung ${String(index + 1).padStart(2, "0")}`,
          email: `demo.${key}@example.com`,
          phone: `+49302312590${index + 1}`,
        },
        jobs: jobs.map(([title, signals], jobIndex) => {
          const published = new Date(now);
          published.setUTCDate(published.getUTCDate() - index - jobIndex - 1);
          return {
            external_id: `demo/${key}/${jobIndex + 1}`,
            title: `[DEMO] ${title}`,
            location: "Berlin · Demo",
            source_url: `${website}karriere/stelle-${jobIndex + 1}`,
            published_at: published.toISOString(),
            signals,
          };
        }),
      };
    },
  );
}

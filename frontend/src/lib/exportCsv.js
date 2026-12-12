/**
 * CSV EXPORT: Serialize filtered canonical companies for the two dashboard downloads with safe
 * spreadsheet encoding.
 */

import { callLabels, priorityNames } from "./leadLabels.js";
import { compareCompanyScore } from "../features/dashboard/company-filters.js";

const uniqueCompanies = (companies) => [
  ...new Map(
    companies.map((company) => [company.id ?? company, company]),
  ).values(),
];

/**
 * CSV EXPORT: Create Close CSV rows with stable source IDs, evidence and public contacts. Mark
 * demo rows and leave live email cells empty.
 */
export function closeCsv(companies) {
  const rows = [
    [
      "Company Name",
      "Website",
      "Contact Name",
      "Contact Email",
      "Contact Phone",
      "Lead Description",
      "custom.Lead Intelligence Score",
      "custom.Lead Intelligence Priority",
      "custom.Lead Intelligence Coverage (%)",
      "custom.Lead Intelligence Industry",
      "custom.Lead Intelligence Employees",
      "custom.Lead Intelligence Headcount Date",
      "custom.Lead Intelligence Vacancies",
      "custom.Lead Intelligence Source ID",
      "custom.Lead Intelligence Country",
      "custom.Lead Intelligence Score Version",
      "custom.Lead Intelligence Headcount Range",
    ],
    ...uniqueCompanies(companies).filter((company) => !company.is_demo).map((company) => {
      const score = company.score;
      const priority = priorityNames[score.priority];
      const source = company.sources[0];
      const countConflict = company.business_identity?.employee_conflict;
      const range =
        !countConflict && company.business_identity?.employee_range?.value;
      const links = [
        ...new Set(
          [
            ...company.sources.map((item) => item.source_url),
            company.contact?.phone_source_url,
            company.employee_count_source_url,
            ...Object.values(company.business_identity ?? {}).map(
              ({ source_url }) => source_url,
            ),
            ...company.jobs.map((job) => job.source_url),
          ].filter(Boolean),
        ),
      ];
      const description = [
        company.employee_count_approximate
          ? `Mitarbeitende laut Quelle: ca. ${company.employee_count}.`
          : "",
        range && `Veröffentlichte Mitarbeiterspanne: ${range}.`,
        `Score ${score.total}/100. Priorität ${priority}. Datenabdeckung ${score.coverage}%.`,
        company.call && `Anrufstatus: ${callLabels[company.call.status]}.`,
        company.call && "Kontaktfreigabe nicht geprüft.",
        company.call?.signal?.label,
        company.call?.hook,
        links.join(" "),
      ]
        .filter(Boolean)
        .join(" ");

      return [
        company.name,
        company.website ?? "",
        company.call?.management?.value ?? company.contact?.name ?? "",
        "",
        company.contact?.phone ?? "",
        description,
        score.total,
        priority,
        score.coverage,
        company.industries.join(", "),
        company.employee_count_approximate || countConflict
          ? ""
          : (company.employee_count ?? ""),
        countConflict ? "" : (company.employee_count_as_of ?? ""),
        company.jobs.length,
        source ? `${source.source}:${source.external_id}` : `lead:${company.id}`,
        company.country_code ?? "",
        score.version,
        range || "",
      ];
    }),
  ];
  return encodeRows(rows, 4);
}

/**
 * CSV EXPORT: Export technically call-ready companies with signal, source and opener. Keep the
 * table order when requested or sort by score.
 */
export function callCsv(companies, { preserveOrder = false } = {}) {
  const ready = uniqueCompanies(companies).filter(
    (company) => company.call?.status === "ready",
  );
  if (!preserveOrder) ready.sort(compareCompanyScore);
  const rows = [
    [
      "Firma",
      "Website",
      "Telefon",
      "Geschäftsführung",
      "Signal",
      "Quelle",
      "Bewertung",
      "Opener-Hook",
    ],
    ...ready.map((company) => [
      company.is_demo ? `[DEMO] ${company.name}` : company.name,
      company.website,
      company.contact?.phone,
      company.call.management?.value,
      company.call.signal?.label,
      company.is_demo
        ? ""
        : [company.call.signal?.url, company.call.signal?.additional_url]
            .filter(Boolean)
            .join(" "),
      `${callLabels[company.call.status]} · ${company.score.total}/100 · Kontaktfreigabe nicht geprüft`,
      company.call.hook,
    ]),
  ];
  return encodeRows(rows, 2);
}

function encodeRows(rows, phoneColumn) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value, index) => encodeCell(value, index === phoneColumn))
          .join(","),
      )
      .join("\r\n")
  );
}

/**
 * SECURITY: Quote and escape spreadsheet cells. Neutralize formula prefixes while preserving
 * valid international phones.
 */
function encodeCell(value, isPhone) {
  const text = String(value ?? "");
  // Keep valid international phone numbers intact and neutralize spreadsheet formulas in free text.
  const internationalPhone = isPhone && /^\+[1-9]\d{6,14}$/.test(text);
  const formula = /^[\s\uFEFF]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text);
  const safe = formula && !internationalPhone ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function downloadCsv(csv, filename) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * CSV EXPORT: Download the current filtered dataset in the Close import format.
 */
export const downloadCloseCsv = (companies) =>
  downloadCsv(closeCsv(companies), "ai-training-close.csv");
/**
 * CSV EXPORT: Download the call list filtered to call-ready companies in the requested order.
 */
export const downloadCallCsv = (companies, options) =>
  downloadCsv(callCsv(companies, options), "ai-training-anrufliste.csv");

/**
 * BUYING SIGNALS: Extract first-party evidence of staff training, internal digital projects and
 * office-team growth.
 */

import { titleSignals, visibleJobText } from "../vacancies/signals.js";
import {
  attribute,
  entities,
  internalHtml,
  links,
  structuredData,
} from "./html.js";
import { publicWebsiteUrl, sameWebsite } from "./public-website.js";

const newsPath =
  /\/(?:news|newsroom|aktuelles|meldungen|presse|pressemitteilungen?|press|magazin|unternehmensnews|blog)(?:\/|$)/iu;
const ownOperation =
  /\b(?:wir haben|wir führen|wir digitalisieren|wir automatisieren|wir setzen|wir starten|wir (?:stellen|migrieren|optimieren|standardisieren)|unser(?:e[rs]?)? (?:team|unternehmen|belegschaft|mitarbeitende)|we have|we are (?:introducing|rolling out|automating|implementing|digitalizing|migrating)|our (?:team|company|staff))\b/iu;
const officeProcess =
  /(?:büro|verwaltung|buchhalt|auftrags(?:bearbeitung|abwicklung)|bestellfreigabe|einkauf|projektmanagement|technische planung|kaufmännisch|kundendienst|kundenservice|geschäftsprozess|\berp[- ]system|warenwirtschaftssystem|sap s\/4hana|back.office|accounts payable|accounting|office|internal process|business process|customer service)/iu;
const change =
  /(?:ein(?:geführ|führ)|(?:ge|zu)?automatisier|digitalisier|umstell|stell.{0,70}\bum\b|standardisier|optimier|migrier|migration|\bsetzen\b.{0,45}\bein\b|(?:implement|introduc|roll(?:ed|ing) out|launch|deploy|switch|automat|digitaliz|digitis))/iu;
const illustrative =
  /\b(?:unsere kunden|our customers|für (?:dritte|kunden)|bei (?:einem|unseren) kunden|kundenprojekt|kundenreferenz|case study|beispielsweise|for example|event|webinar|pressekontakt|stellenangebot|bewerben|prüfen derzeit|in erwägung|nicht|do not use)\b/iu;
const teamGrowth =
  /\b(?:wir haben unser.{0,70}(?:team|abteilung).{0,85}(?:erweitert|vergrößert|ausgebaut)|we have (?:expanded|grown) our.{0,75}(?:team|department))\b/iu;
/**
 * BUYING SIGNALS: Recognize relevant initiative topics for finding candidate pages. The article
 * still needs first-party evidence.
 */
export const initiativeTopic =
  /\berp\b|warenwirtschaft|s\/4hana|digitalis|automation|automatis|prozessoptim|prozessverbesser|weiterbildung|team[-_ ]?(?:wachs|ausbau|erweiter)/iu;
/**
 * BUYING SIGNALS: Find first-party pages likely to publish employer training or development
 * benefits.
 */
export const trainingPage =
  /\/(?:benefits?|arbeiten[-_]bei|mitarbeiter[-_]vorteile|personalentwicklung|weiterbildung[-_]f(?:ü|ue)r[-_]mitarbeitende)(?:[\/_-]|\.html?$|$)/iu;
const trainingOffer =
  /(?:weiterbildungsbudget|(?:weiter|fort)bildung(?:en|sangebote|smöglichkeiten|smaßnahmen)?|fachliche schulung|training (?:allowance|opportunities)|learning budget|professional development)/iu;
const ownTraining =
  /(?:wir (?:bieten|fördern|unterstützen|finanzieren|übernehmen|ermöglichen|investieren)|(?:bieten|fördern|finanzieren|investieren) wir|unser(?:e[rsnm]?)? (?:mitarbeitend|beschäftigt|team)|we (?:offer|support|provide|fund|invest)|our (?:employees|staff|team))/iu;
const companyProfile =
  /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$|\/(?:unternehmen|firmenprofil|ueber-uns|über-uns|about(?:-us)?)(?:\/|\.html?$|$)/iu;
const actualTraining =
  /(?:schulen wir unsere|wir schulen unsere|schulen unsere (?:mitarbeitend|mitarbeiter|beschäftigt|teams?)|regelmäßige (?:interne )?(?:schulungen|fortbildungen) für unsere|we (?:regularly )?train our (?:teams?|employees|staff))/iu;
const trainingFrequency =
  /(?:stetig|regelmäßig|fortlaufend|kontinuierlich|laufend|jährlich|regularly|ongoing|continuously)/iu;
const trainingPurpose =
  /(?:\bkonstruktion\b|technische planung|digitale werkzeuge|geschäftsprozesse|auftrags(?:bearbeitung|abwicklung)|buchhaltung|warenwirtschaft|kundenservice|(?:digital|technical) skills)/iu;

/**
 * BUYING SIGNALS: Return a sourced recruitment benefit when the employer explicitly offers staff
 * training.
 */
export function trainingBenefit(text, url, today = new Date()) {
  const sentences = entities(visibleJobText(text))
    .split(/\n|(?<=[.!?])\s+/u)
    .map((part) => part.trim().replace(/\s+/gu, " "))
    .filter(Boolean);
  const benefitHeading =
    /^(?:was wir bieten|unsere benefits|our benefits|what we offer|persönliche entwicklung|personal development)\s*:?$/iu;
  const acceptable = (part) =>
    part.length <= 240 &&
    trainingOffer.test(part) &&
    !illustrative.test(part) &&
    !/\b(?:keine?n?|ohne|nicht|no|without|optional|abgeschlossene|voraussetzung|required|qualifikation)\b/iu.test(
      part,
    ) &&
    !/\b(?:19|20)\d{2}\b/u.test(part);
  const direct = sentences.find(
    (part) => ownTraining.test(part) && acceptable(part),
  );
  const listed = sentences.flatMap((part, index) => {
    if (!benefitHeading.test(part)) return [];
    const next = sentences
      .slice(index + 1, index + 4)
      .findIndex((line) =>
        /^(?:dein(?:e)? (?:profil|aufgaben)|your (?:profile|responsibilities)|anforderungen)\s*:?$/iu.test(
          line,
        ),
      );
    return sentences
      .slice(index + 1, next < 0 ? index + 4 : index + 1 + next)
      .filter(acceptable)
      .map((line) => part + " " + line);
  });
  const excerpt = direct ?? listed[0];
  return excerpt
    ? { value: excerpt, source_url: url.href, checked_at: today.toISOString() }
    : null;
}

/**
 * BUYING SIGNALS: Return sourced evidence that the employer conducts its own staff training
 * outside a careers listing.
 */
export function publishedTraining(text, url, today = new Date()) {
  if (
    !companyProfile.test(url.pathname) ||
    /\/(?:news|presse|blog|referenzen|karriere|jobs)(?:\/|$)/iu.test(
      url.pathname,
    )
  )
    return null;
  const excerpt = entities(visibleJobText(text))
    .split(/\n|(?<=[.!?])\s+/u)
    .map((part) => part.trim().replace(/\s+/gu, " "))
    .find(
      (part) =>
        part.length <= 280 &&
        actualTraining.test(part) &&
        trainingFrequency.test(part) &&
        trainingPurpose.test(part) &&
        !illustrative.test(part.replace(/\bnicht alles\b/giu, "")) &&
        !/\b(?:keine?n?|ohne|ehemals|früher|geplant|zukünftig|werden wir|möchten|no|without|planned|formerly)\b|(?:19|20)\d{2}/iu.test(
          part,
        ),
    );
  return excerpt
    ? {
        value: excerpt,
        source_url: url.href,
        checked_at: today.toISOString(),
        basis: "published_training",
      }
    : null;
}

/**
 * BUYING SIGNALS: Choose likely first-party news pages for bounded initiative research.
 */
export function companyNewsLinks(page) {
  const scope = internalHtml(page.html);
  return links(scope).flatMap(({ href, label }) => {
    const url = publicWebsiteUrl(href, page.url);
    if (!url || !sameWebsite(page.url, url) || url.href === page.url.href)
      return [];
    return initiativeTopic.test(`${url.pathname} ${label}`) &&
      (companyNewsPath(url) || companyNewsPath(page.url))
      ? [url.href]
      : [];
  });
}

/**
 * BUYING SIGNALS: Recognize article or news paths before spending a page read.
 */
export function companyNewsPath(url) {
  return newsPath.test(url.pathname);
}

function publishedOn(value, today) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(value))
    return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date > today) return null;
  const published = value.slice(0, 10);
  return date.toISOString().slice(0, 10) === published ? published : null;
}

function initiativeFromText(text, date, url) {
  const sentences = entities(visibleJobText(text))
    .split(/\n|(?<=[.!?])\s+/u)
    .map((part) => part.trim().replace(/\s+/gu, " "))
    .filter(Boolean);
  const excerpts = [
    ...sentences,
    ...sentences.slice(1).map((part, index) => sentences[index] + " " + part),
  ].filter(
    (part) =>
      part.length <= 280 &&
      officeProcess.test(part) &&
      !illustrative.test(part),
  );
  const excerpt = excerpts.find(
    (part) => ownOperation.test(part) && change.test(part),
  );
  const growth = () => {
    const report = excerpts.find(
      (part) =>
        teamGrowth.test(part) &&
        !/\b(?:nicht|geplant|planen|not|planned|planning)\b/iu.test(part),
    );
    return report
      ? {
          value: report,
          kind: "team_growth",
          observed_on: date,
          source_url: url.href,
        }
      : null;
  };
  if (!excerpt) return growth();
  const types = titleSignals(excerpt);
  if (/automatisier|automat(?:ed|ing)/iu.test(excerpt))
    types.push("automation");
  if (/digitalisier|digitaliz|digitis/iu.test(excerpt))
    types.push("digitalization");
  if (
    /prozess(?:e|en)? .{0,60}(?:optimier|standardisier)|(?:optimier|standardisier).{0,45}(?:prozess|auftrags|buchhalt|einkauf)/iu.test(
      excerpt,
    )
  )
    types.push("process");
  if (/warenwirtschaftssystem/iu.test(excerpt)) types.push("erp");
  const kind = ["ai", "automation", "erp", "digitalization", "process"].find(
    (type) => types.includes(type),
  );
  return kind
    ? { value: excerpt, kind, observed_on: date, source_url: url.href }
    : growth();
}

function ongoingUpdate(body, initiative, url, today) {
  if (!body || !initiative) return initiative;
  const projectAnchors =
    /\b(?:buchhaltung|eingangsrechnun\w*|auftrags(?:bearbeitung|abwicklung)|bestellfreigabe|einkauf|kundenservice|sap s\/4hana|business central|warenwirtschaftssystem|erp[- ]system|accounts payable|accounting)\b/giu;
  const anchors = [
    ...initiative.value.toLowerCase().matchAll(projectAnchors),
  ].map(([term]) => term);
  for (const [paragraph] of body.matchAll(/<p\b[^>]*>[\s\S]*?<\/p>/giu)) {
    const time = paragraph.match(/<time\b[^>]*>/iu)?.[0];
    const date = publishedOn(time && attribute(time, "datetime"), today);
    if (!date || date <= initiative.observed_on) continue;
    const text = entities(
      visibleJobText(paragraph.replace(/<time\b[^>]*>[\s\S]*?<\/time>/iu, "")),
    )
      .trim()
      .replace(/^(?:update|stand|projektstand|aktualisierung)[\s:–-]*/iu, "");
    if (
      !/^(?:\s*<p\b[^>]*>)\s*(?:update|stand|projektstand|aktualisierung)\b/iu.test(
        paragraph,
      ) ||
      !/\b(?:derzeit|aktuell|momentan|weiterhin|currently|still|ongoing|noch in arbeit)\b/iu.test(
        text,
      ) ||
      /\b(?:abgeschlossen|beendet|geplant|nicht|pausiert|completed|finished|planned|paused)\b/iu.test(
        text,
      )
    )
      continue;
    const status = initiativeFromText(text, date, url);
    // SOURCE VALIDATION: An update can renew signal freshness only when it describes the same kind of company project.
    if (
      status?.kind === initiative.kind &&
      anchors.some((term) => status.value.toLowerCase().includes(term)) &&
      (!initiative.status_confirmed_on || date > initiative.status_confirmed_on)
    ) {
      initiative = {
        ...initiative,
        status_confirmed_on: date,
        status_excerpt: status.value,
      };
    }
  }
  return initiative;
}

/**
 * BUYING SIGNALS: Extract a dated internal initiative or supported ongoing status. Use optional
 * feed evidence without inventing a publication date.
 */
export function readCompanyInitiative(
  { url, html },
  { feedDate, linkedNews = false, today = new Date() } = {},
) {
  if (!feedDate && !linkedNews && !companyNewsPath(url)) return null;
  const articleBody =
    html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/iu)?.[1] ??
    html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/iu)?.[1];
  let date;
  for (const article of structuredData(
    html,
    /(?:^|\/)(?:NewsArticle|Article|BlogPosting)$/i,
  )) {
    const sameArticle = URL.parse(
      article.url ?? article.mainEntityOfPage?.["@id"] ?? url.href,
      url,
    );
    if (
      !sameArticle ||
      sameArticle.origin !== url.origin ||
      sameArticle.pathname.replace(/\/$/u, "") !==
        url.pathname.replace(/\/$/u, "")
    )
      continue;
    const articleDate = publishedOn(article.datePublished, today);
    if (!articleDate) continue;
    date ??= articleDate;
    const text = [article.description, article.articleBody]
      .filter((value) => typeof value === "string")
      .join("\n");
    const evidence = initiativeFromText(text, articleDate, url);
    if (evidence) return ongoingUpdate(articleBody, evidence, url, today);
  }
  const meta = [...html.matchAll(/<meta\b[^>]*>/giu)].find(
    ([tag]) => attribute(tag, "property") === "article:published_time",
  );
  const time = [...html.matchAll(/<time\b[^>]*>/giu)].find(
    ([tag]) => attribute(tag, "itemprop") === "datePublished",
  );
  date ??=
    publishedOn(meta && attribute(meta[0], "content"), today) ??
    publishedOn(time && attribute(time[0], "datetime"), today) ??
    publishedOn(feedDate, today);
  // Exclude clearly labeled updates when finding the original publication evidence.
  const original = articleBody?.replace(
    /<p\b[^>]*>\s*(?:update|stand|projektstand|aktualisierung)\b[\s\S]*?<\/p>/giu,
    "",
  );
  return date && original
    ? ongoingUpdate(
        articleBody,
        initiativeFromText(original, date, url),
        url,
        today,
      )
    : null;
}

/**
 * BUYING SIGNALS: Return the verified status date when present or the original publication
 * observation.
 */
export const initiativeEvidenceDate = (initiative) =>
  initiative.status_confirmed_on ?? initiative.observed_on;

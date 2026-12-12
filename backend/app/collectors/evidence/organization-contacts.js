/**
 * SOURCE VALIDATION: Normalize public company contacts and screen out likely private or unrelated
 * contact values.
 */

/**
 * SOURCE VALIDATION: Accept organization-role addresses on verified domains and exclude
 * individual mailboxes.
 */
const roleMailbox =
  /^(?:info|kontakt|contact|office|service|support|zentrale|empfang|reception|hello|impressum|anfragen|enquiries|sekretariat|sales|vertrieb|beratung|kunden[._-]?service|kundendienst|customer[._-]?(?:service|support)|jobs|careers?|karriere|bewerbung)$/i;

/**
 * SOURCE VALIDATION: Normalize a public role mailbox when it belongs to one of the approved
 * company domains.
 */
export function organizationEmail(raw, domains) {
  const email = raw
    .trim()
    .replace(/^mailto:/i, "")
    .split("?", 1)[0];
  const match =
    /^([a-z]+(?:[._-][a-z]+)*)@([a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,})$/i.exec(
      email,
    );
  if (!match || !roleMailbox.test(match[1])) return null;
  const host = match[2].toLowerCase();
  return [...domains].some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  )
    ? email.toLowerCase()
    : null;
}

/**
 * SOURCE VALIDATION: Normalize the number format. Callers still need evidence that it is the
 * public business contact.
 */
export function organizationPhone(raw) {
  const phone = raw
    .trim()
    .replace(/^tel:/i, "")
    .replace(/^(\+\d{1,3}[ .-]*)\(0\)/, "$1");
  if (!/^[+0][\d .()/\-]+$/.test(phone)) return null;
  const digits = phone.replace(/[^+\d]/g, "").replace(/^00/, "+");
  return /^(?:\+[1-9]\d{6,14}|0[1-9]\d{5,13})$/.test(digits) ? digits : null;
}

/**
 * SOURCE VALIDATION: Identify German mobile prefixes so research can require separate switchboard
 * evidence.
 */
export const germanMobile = /^(?:\+49|0)1[567]/;
/**
 * SOURCE VALIDATION: Identify explicit labels for a company switchboard or general business
 * number.
 */
export const centralContact =
  /^(?:telefonzentrale|(?:telefon\s+)?zentrale|unternehmenskontakt|unternehmenszentrale|geschäftstelefon|zentrale rufnummer|allgemeiner kontakt|hauptnummer|switchboard|company phone|head office(?: phone)?|main (?:office|phone|switchboard))$/iu;

/**
 * SOURCE VALIDATION: Return the normalized hostname of an HTTP(S) URL without embedded
 * credentials.
 */
export function websiteDomain(url) {
  if (!/^https?:\/\//i.test(url) || /\s/u.test(url)) return null;
  const parsed = URL.parse(url);
  if (!parsed || parsed.username || parsed.password) return null;
  return parsed.hostname.replace(/\.$/, "").replace(/^www\./, "") || null;
}

/**
 * SOURCE VALIDATION: Turn distinct verified contact candidates into normalized source facts for
 * storage.
 */
export function contactEvidence(emails, phones) {
  return [
    ...[...new Set(emails)]
      .filter(Boolean)
      .sort()
      .map((value) => ({ field: "contact_email", value })),
    ...[...new Set(phones)]
      .filter(Boolean)
      .sort()
      .map((value) => ({ field: "contact_phone", value })),
  ];
}

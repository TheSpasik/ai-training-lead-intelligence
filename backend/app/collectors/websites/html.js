/**
 * SOURCE VALIDATION: Provide lightweight parsing for public HTML and structured metadata used by
 * first-party collectors.
 */

/**
 * SOURCE VALIDATION: Decode supported HTML entities before examining text or links.
 */
export function entities(value) {
  return value.replace(
    /&(?:amp|nbsp|commat|auml|ouml|uuml|szlig|#(?:x[0-9a-f]+|\d+));/gi,
    (entity) => {
      if (/^&amp/i.test(entity)) return "&";
      if (/^&nbsp/i.test(entity)) return " ";
      if (/^&commat/i.test(entity)) return "@";
      const named = { auml: "ä", ouml: "ö", uuml: "ü", szlig: "ß" }[
        entity.slice(1, -1).toLowerCase()
      ];
      if (named) return /^[A-Z]$/.test(entity[1]) ? named.toUpperCase() : named;
      const code =
        entity[2].toLowerCase() === "x"
          ? parseInt(entity.slice(3, -1), 16)
          : Number(entity.slice(2, -1));
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    },
  );
}

/**
 * SOURCE VALIDATION: Remove non-content elements before extracting public observations.
 */
export function internalHtml(html) {
  return html.replace(
    /<!--[^]*?-->|<(script|style|template|noscript)\b[^>]*>[^]*?<\/\1\s*>/gi,
    " ",
  );
}

/**
 * SOURCE VALIDATION: Return link targets with labels for the bounded company-site crawler.
 */
export function links(html) {
  return Array.from(
    html.matchAll(
      /<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi,
    ),
    (match) => {
      const [, quoted, single, unquoted, label] = match;
      return {
        href: entities(quoted ?? single ?? unquoted).trim(),
        label: entities(label.replace(/<[^>]*>/g, " ")).trim(),
        prefix: html
          .slice(Math.max(0, match.index - 60), match.index)
          .replace(/<[^>]*>/g, " ")
          .trim(),
      };
    },
  );
}

/**
 * SOURCE VALIDATION: Extract matching Schema.org objects from JSON-LD. Malformed snippets leave
 * other observations usable.
 */
export function structuredData(html, matchesType) {
  const matched = [];
  for (const [, block] of html.matchAll(
    /<script\b[^>]*\stype\s*=\s*["']application\/ld\+json["'][^>]*>([^]*?)<\/script\s*>/gi,
  )) {
    try {
      const data = JSON.parse(block);
      const nodes = Array.isArray(data)
        ? data
        : Array.isArray(data?.["@graph"])
          ? data["@graph"]
          : [data];
      matched.push(
        ...nodes.filter((node) =>
          [node?.["@type"]]
            .flat()
            .some((type) => typeof type === "string" && matchesType.test(type)),
        ),
      );
    } catch {
      /* Invalid metadata is ignored independently of other blocks. */
    }
  }
  return matched;
}

/**
 * SOURCE VALIDATION: Read a named attribute from an HTML tag for the evidence parsers.
 */
export function attribute(tag, name) {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  ).exec(tag);
  return match && entities(match[1] ?? match[2] ?? match[3]);
}

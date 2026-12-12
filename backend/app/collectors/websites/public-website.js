/**
 * SECURITY: Fetch bounded public resources for website evidence while enforcing URL, host,
 * transport and robots checks.
 */

import { Resolver } from "node:dns/promises";
import { get } from "node:https";
import { BlockList, isIPv4 } from "node:net";

const blocked = new BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  blocked.addSubnet(prefix, bits, "ipv4");

/**
 * SECURITY: Normalize an allowed web URL or return null. Hostname checks here do not replace the
 * DNS checks at fetch time.
 */
export function publicWebsiteUrl(value, base) {
  if (typeof value !== "string" || value.length > 1200) return null;
  const url = URL.parse(value, base);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    url.port ||
    url.username ||
    url.password
  )
    return null;
  url.hostname = url.hostname.replace(/\.$/, "");
  if (
    isIPv4(url.hostname) ||
    !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(url.hostname)
  )
    return null;
  if (
    /\.(?:internal|local|localhost|test|invalid|example|onion)$/i.test(
      url.hostname,
    )
  )
    return null;
  url.protocol = "https:";
  url.search = "";
  url.hash = "";
  return url;
}

/**
 * SOURCE VALIDATION: Check that a URL stays on the allowed website host after normalizing the www
 * prefix.
 */
export function sameWebsite(a, b) {
  return a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "");
}

/**
 * SECURITY: Cap bytes read from a resource. Research needs a bounded excerpt rather than a full
 * site download.
 */
const maxBytes = 1_500_000;
const requestTimeout = 5000;
const crawler = "AITrainingLeadIntelligence";
const robotsCache = new Map();
const privateProfileHosts =
  /(?:^|\.)(?:linkedin\.com|xing\.com|facebook\.com|instagram\.com)$/i;
const formats = {
  robots: { accept: "text/plain,*/*;q=0.1" },
  html: {
    accept: "text/html,application/xhtml+xml",
    type: /^(?:text\/html|application\/xhtml\+xml)\b/i,
  },
  json: { accept: "application/json", type: /^application\/json\b/i },
  feed: {
    accept: "application/rss+xml,application/atom+xml,application/xml,text/xml",
    type: /^(?:application\/(?:rss\+xml|atom\+xml|xml)|text\/xml)\b/i,
  },
};

/**
 * SECURITY: Resolve and check destinations, pin the accepted IP for the request, and enforce
 * format, timeout and body limits.
 */
async function getPage(url, format) {
  const { accept, type } = formats[format];
  const resolver = new Resolver({ timeout: 1200, tries: 1 });
  const addresses = await resolver.resolve4(url.hostname);
  // SECURITY: Pin the request to the checked address while TLS authenticates the original hostname.
  if (
    !addresses.length ||
    addresses.some(
      (address) => !isIPv4(address) || blocked.check(address, "ipv4"),
    )
  )
    return null;
  return new Promise((resolve, reject) => {
    const request = get(
      url,
      {
        agent: false,
        family: 4,
        signal: AbortSignal.timeout(requestTimeout),
        lookup: (_hostname, _options, callback) =>
          callback(null, addresses[0], 4),
        headers: { Accept: accept, "User-Agent": `${crawler}/0.1` },
      },
      async (response) => {
        const { statusCode, headers } = response;
        if (
          [301, 302, 303, 307, 308].includes(statusCode) &&
          headers.location
        ) {
          response.destroy();
          resolve({ redirect: headers.location });
          return;
        }
        if (format === "robots" && [404, 410].includes(statusCode)) {
          response.destroy();
          resolve({ html: "", url });
          return;
        }
        if (
          statusCode !== 200 ||
          (type && !type.test(headers["content-type"] ?? "")) ||
          (headers["content-encoding"] &&
            headers["content-encoding"] !== "identity") ||
          Number(headers["content-length"]) > maxBytes
        ) {
          response.destroy();
          resolve(null);
          return;
        }
        try {
          const chunks = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > maxBytes) {
              resolve(null);
              return;
            }
            chunks.push(chunk);
          }
          const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(
            headers["content-type"],
          )?.[1];
          const decoder = /^(?:iso-8859-1|windows-1252)$/i.test(charset ?? "")
            ? "windows-1252"
            : "utf-8";
          resolve({
            html: new TextDecoder(decoder).decode(Buffer.concat(chunks, size)),
            url,
          });
        } catch (error) {
          reject(error);
        }
      },
    );
    request.on("error", reject);
  });
}

/**
 * SECURITY: Use the applicable crawler group and most specific path rule to decide whether the
 * resource may be read.
 */
export function robotsAllows(text, pathname) {
  const groups = [];
  let group;
  for (const line of text.split(/\r?\n/u)) {
    const directive =
      /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*?)\s*(?:#.*)?$/i.exec(line);
    if (!directive) continue;
    const [, type, value] = directive;
    if (type.toLowerCase() === "user-agent") {
      if (!group || group.hasRules)
        groups.push((group = { agents: [], rules: [], hasRules: false }));
      group.agents.push(value.toLowerCase());
    } else if (group) {
      group.hasRules = true;
      if (value.startsWith("/"))
        group.rules.push({ allow: type.toLowerCase() === "allow", value });
    }
  }
  const specific = groups.filter(({ agents }) =>
    agents.includes(crawler.toLowerCase()),
  );
  const chosen = specific.length
    ? specific
    : groups.filter(({ agents }) => agents.includes("*"));
  const matches = chosen
    .flatMap(({ rules }) => rules)
    .filter(({ value }) => matchesPath(pathname, value))
    .sort(
      (a, b) =>
        b.value.length - a.value.length || Number(b.allow) - Number(a.allow),
    );
  return matches[0]?.allow ?? true;
}

function matchesPath(pathname, pattern) {
  const end = pattern.endsWith("$");
  const parts = (end ? pattern.slice(0, -1) : pattern).split("*");
  const prefix = parts.shift();
  if (!parts.length)
    return end ? pathname === prefix : pathname.startsWith(prefix);
  if (!pathname.startsWith(prefix)) return false;
  const suffix = end ? parts.pop() : "";
  if (!pathname.endsWith(suffix)) return false;
  const available = pathname.slice(
    prefix.length,
    pathname.length - suffix.length,
  );
  let position = 0;
  for (const part of parts) {
    const index = available.indexOf(part, position);
    if (index < 0) return false;
    position = index + part.length;
  }
  return prefix.length + suffix.length <= pathname.length;
}

async function readRobots(origin) {
  let url = new URL("/robots.txt", origin);
  for (let hops = 0; hops <= 2; hops++) {
    const response = await getPage(url, "robots");
    if (!response?.redirect) return response?.html ?? null;
    const next = publicWebsiteUrl(response.redirect, url);
    if (!next || !sameWebsite(url, next)) return null;
    url = next;
  }
  return null;
}

async function canRead(url) {
  let cached = robotsCache.get(url.origin);
  if (!cached || cached.until <= Date.now()) {
    if (robotsCache.size >= 300)
      robotsCache.delete(robotsCache.keys().next().value);
    cached = {
      until: Date.now() + 3_600_000,
      request: readRobots(url.origin).catch(() => null),
    };
    robotsCache.set(url.origin, cached);
  }
  const robots = await cached.request;
  return robots != null && robotsAllows(robots, url.pathname);
}

/**
 * SECURITY: Apply robots checks, a limited redirect loop and same-site validation before
 * returning a resource.
 */
async function readWebsiteResource(start, format) {
  let url = publicWebsiteUrl(start.href);
  if (url && format === "json") url.search = start.search;
  for (let hops = 0; url && sameWebsite(start, url) && hops <= 2; hops++) {
    try {
      if (privateProfileHosts.test(url.hostname) || !(await canRead(url)))
        return null;
      const response = await getPage(url, format);
      if (!response?.redirect) return response;
      url = publicWebsiteUrl(response.redirect, url);
    } catch (error) {
      // Some CMSs time out on an imprint's old slashless link while serving the canonical path.
      // Only retry a transport timeout. The next iteration checks that path's own robots rules.
      if (
        format !== "html" ||
        error.name !== "AbortError" ||
        !/\/(?:impressum|imprint|legal-notice)$/iu.test(url.pathname)
      )
        return null;
      url.pathname += "/";
    }
  }
  return null;
}

/**
 * DATA ENRICHMENT: Read one allowed HTML page and return the validated final URL and body, or no
 * usable page.
 */
export const readPublicWebsitePage = (url) => readWebsiteResource(url, "html");
/**
 * DATA ENRICHMENT: Read one permitted XML feed or sitemap using the same public-resource
 * controls.
 */
export const readPublicWebsiteFeed = (url) => readWebsiteResource(url, "feed");
/**
 * DATA ENRICHMENT: Read one permitted JSON resource such as a verified employer board feed.
 */
export async function readPublicWebsiteJson(url) {
  const response = await readWebsiteResource(url, "json");
  try {
    return response && JSON.parse(response.html);
  } catch {
    return null;
  }
}

/**
 * CACHE: Share reads of the same URL within a research operation. A limited later attempt can
 * recover from a miss.
 */
export function cacheWebsitePages(read = readPublicWebsitePage) {
  const cache = new Map();
  return (url) => {
    const key = url.href;
    const cached = cache.get(key);
    if (!cached || (cached.retryAt && cached.retryAt <= Date.now())) {
      if (cache.size >= 400) cache.delete(cache.keys().next().value);
      const entry = {};
      // Share in-flight reads. One later attempt can recover from a screening timeout.
      entry.promise = Promise.resolve()
        .then(() => read(url))
        .catch(() => null)
        .then((page) => {
          if (!page && !cached) entry.retryAt = Date.now() + 1500;
          return page;
        });
      cache.set(key, entry);
    }
    return cache.get(key).promise;
  };
}

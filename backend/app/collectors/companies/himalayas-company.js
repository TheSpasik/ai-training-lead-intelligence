/**
 * DATA ENRICHMENT: Retrieve optional company facts for employers already linked to a Himalayas
 * vacancy.
 */

import { companyEmployeeRange } from "../evidence/headcount.js";
import { publicWebsiteUrl } from "../websites/public-website.js";
import { companyNameKey } from "../websites/web-search.js";

/**
 * DATA ENRICHMENT: Match the employer slug and name before returning a website hint or a
 * published employee range. Unavailable or mismatched records yield no facts.
 */
export async function researchHimalayas(entry, fetchImpl) {
  const source = [entry, ...(entry.additionalEmployers ?? [])].find(
    (item) => item.source === "himalayas",
  );
  const slug =
    source?.profile.external_id ??
    entry.profile.sources?.find((item) => item.source === "himalayas")
      ?.external_id;
  if (!slug || !/^[\w-]{1,120}$/.test(slug)) return {};
  try {
    const response = await fetchImpl("https://mcp.himalayas.app/mcp", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(6000),
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get_company_details",
          arguments: { company_slug: slug },
        },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return {};
    }
    const body = await response.text();
    const message = JSON.parse(
      body.match(/^data: (\{[^\n]+\})$/m)?.[1] ?? body,
    );
    const content = message.result?.content?.find(
      (item) => item.type === "text",
    )?.text;
    const name = content?.match(/^# ([^\n]+?)(?:\s*✅[^\n]*)?\s*$/m)?.[1];
    if (!name || companyNameKey(name) !== companyNameKey(entry.profile.name))
      return {};
    const source_url = `https://himalayas.app/companies/${slug}`;
    const size = content.match(/^\*\*Size:\*\*\s*(\d+)\s*[-–]\s*(\d+)\s*$/m);
    const range =
      size &&
      companyEmployeeRange(Number(size[1]), Number(size[2]), source_url);
    const website = publicWebsiteUrl(
      content.match(/\*\*Website:\*\*\s*(https?:\/\/[^\s]+)/i)?.[1],
    );
    return { website, identity: range ? { employee_range: range } : {} };
  } catch {
    return {};
  }
}

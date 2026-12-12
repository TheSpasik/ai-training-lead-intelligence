/**
 * DISCOVERY: Load repository-root settings for sources, budgets, local storage and optional
 * integrations.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { discovery } from "./lead-rules.js";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));
/**
 * AI EXTRACTION: Default local Ollama model. An explicitly empty environment value disables local
 * inference.
 */
export const defaultModel = "qwen3.5:4b";

/**
 * API COSTS: Clamp each Exa request budget and preserve zero as an explicit opt-out.
 */
function requestLimit(value, fallback) {
  const parsed = Number(value ?? fallback);
  return Number.isSafeInteger(parsed) && parsed >= 0
    ? Math.min(parsed, 40)
    : fallback;
}

/**
 * DISCOVERY: Parse integer overrides within the supported bounds. Missing or invalid settings
 * keep their defaults.
 */
function discoveryLimit(value, fallback, maximum, minimum = 10) {
  const parsed = Number(value);
  return typeof value === "string" &&
    value.trim() !== "" &&
    Number.isSafeInteger(parsed) &&
    parsed >= minimum
    ? Math.min(parsed, maximum)
    : fallback;
}

/**
 * DISCOVERY: Return validated runtime settings. Use repository-relative storage and load
 * credentials from the environment.
 */
export function loadConfig() {
  // Resolve .env and relative database paths from the repository root, even when launched inside backend.
  const envFile = resolve(projectRoot, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const port = Number(process.env.PORT ?? 8000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid PORT.");
  return {
    port,
    databasePath: resolve(
      projectRoot,
      process.env.LEAD_DB_PATH || "data/lead-intelligence.sqlite3",
    ),
    wikidataEndpoint:
      process.env.LEAD_WIKIDATA_ENDPOINT ||
      "https://query-next.wikidata.org/sparql",
    wikidataUserAgent:
      process.env.LEAD_WIKIDATA_USER_AGENT ||
      "AITrainingLeadIntelligence/0.1",
    ollamaModel: process.env.LEAD_OLLAMA_MODEL?.trim() ?? defaultModel,
    ollamaTimeoutMs: discoveryLimit(
      process.env.LEAD_OLLAMA_TIMEOUT_MS,
      35_000,
      120_000,
      1000,
    ),
    ollamaMaxTokens: discoveryLimit(
      process.env.LEAD_OLLAMA_MAX_TOKENS,
      256,
      512,
      96,
    ),
    exaApiKey: process.env.EXA_API_KEY?.trim() || null,
    exaEnabled: process.env.LEAD_EXA_ENABLED?.trim().toLowerCase() !== "false",
    exaMaxSearches: requestLimit(process.env.LEAD_EXA_MAX_SEARCHES, 25),
    exaMaxAnswers: requestLimit(process.env.LEAD_EXA_MAX_ANSWERS, 10),
    openRegisterApiKey: process.env.OPENREGISTER_API_KEY?.trim() || null,
    openRegisterEnabled:
      process.env.LEAD_OPENREGISTER_ENABLED?.trim().toLowerCase() !== "false",
    openRegisterMaxCredits: discoveryLimit(
      process.env.LEAD_OPENREGISTER_MAX_CREDITS,
      180,
      500,
      0,
    ),
    closeApiKey: process.env.CLOSE_API_KEY?.trim() || null,
    closeTestOrganization:
      process.env.CLOSE_TEST_ORGANIZATION_ID?.trim() || null,
    discoverySources:
      process.env.LEAD_DISCOVERY_SOURCES?.split(",")
        .map((source) => source.trim())
        .filter(Boolean) ?? discovery.sources,
    discoveryCandidates: discoveryLimit(
      process.env.LEAD_DISCOVERY_CANDIDATES,
      discovery.candidates,
      250,
    ),
    discoveryResearch: discoveryLimit(
      process.env.LEAD_DISCOVERY_RESEARCH,
      discovery.researched,
      150,
    ),
    companyFirstPercent: discoveryLimit(
      process.env.LEAD_COMPANY_FIRST_PERCENT,
      discovery.companyFirstPercent,
      100,
      0,
    ),
  };
}

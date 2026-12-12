/**
 * CLOSE CRM: Check the expected test organization, sequences and webhooks before synchronizing
 * data.
 */

import { createCloseClient, listCloseObjects } from "./client.js";

const organizationId = /^orga_[a-z0-9]+$/iu;
const inactiveSequences = new Set(["inactive", "draft", "paused", "archived"]);

/**
 * CLOSE CRM: Return availability and a safe diagnostic for the configured organization. Missing
 * access or unknown automation state prevents writes.
 */
export async function inspectCloseConnection(
  apiKey,
  configuredId,
  fetchImpl,
  request = apiKey && createCloseClient(apiKey, fetchImpl),
) {
  const organizationConfiguration = !configuredId
    ? "missing"
    : organizationId.test(configuredId)
      ? "configured"
      : "invalid";
  const status = {
    key_configured: Boolean(apiKey),
    organization_configuration: organizationConfiguration,
    authentication: "unchecked",
    organization: null,
    automations: "unchecked",
    available: false,
    issue: null,
  };
  const blocked = (issue) => ({ ...status, issue });
  if (!apiKey) return blocked("missing_key");
  try {
    const identity = await request("me/?_fields=organizations");
    status.authentication = "verified";
    if (!Array.isArray(identity?.organizations))
      return blocked("invalid_response");
    if (identity.organizations.length > 1)
      return blocked("multiple_organizations");
    const [organization] = identity.organizations;
    if (
      !organizationId.test(organization?.id ?? "") ||
      typeof organization.name !== "string" ||
      !organization.name.trim()
    ) {
      return blocked("invalid_response");
    }
    status.organization = {
      id: organization.id,
      name: organization.name.trim(),
    };
    if (organizationConfiguration === "missing")
      return blocked("missing_organization");
    if (organizationConfiguration === "invalid")
      return blocked("invalid_organization");
    if (organization.id !== configuredId) return blocked("test_organization");

    // SECURITY: Check sequences and webhooks because either can trigger communication or external workflow actions.
    const sequences = await listCloseObjects(request, "sequence/", {
      _fields: "status",
    });
    if (sequences.some(({ status }) => !inactiveSequences.has(status))) {
      status.automations = "blocked";
      return blocked("active_workflows");
    }
    const webhooks = await listCloseObjects(request, "webhook/", {
      _fields: "status",
    });
    if (webhooks.some(({ status }) => status !== "paused")) {
      status.automations = "blocked";
      return blocked("active_webhooks");
    }
    return { ...status, automations: "clear", available: true };
  } catch (error) {
    if (status.authentication === "unchecked" && error.code === "authorization")
      status.authentication = "rejected";
    return blocked(error.code ?? "unavailable");
  }
}

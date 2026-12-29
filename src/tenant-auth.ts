import { timingSafeEqual } from "node:crypto";

export type TenantSecrets = ReadonlyMap<string, Buffer>;

const TENANT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export function loadTenantSecrets(rawTenantKeys?: string, legacySecret?: string): TenantSecrets {
  const tenants = new Map<string, Buffer>();

  if (rawTenantKeys) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawTenantKeys);
    } catch {
      throw new Error("WEBAGENT_TENANT_KEYS must be a JSON object mapping tenant IDs to API keys");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("WEBAGENT_TENANT_KEYS must be a JSON object");
    }
    for (const [tenantId, secret] of Object.entries(parsed)) {
      if (!TENANT_ID_PATTERN.test(tenantId)) throw new Error("Tenant IDs may contain only letters, numbers, underscores and hyphens");
      if (typeof secret !== "string" || secret.length < 32) {
        throw new Error(`API key for tenant "${tenantId}" must be at least 32 characters`);
      }
      tenants.set(tenantId, Buffer.from(secret, "utf8"));
    }
  }

  // Backward-compatible single-tenant mode for existing deployments.
  if (!tenants.size && legacySecret) {
    if (legacySecret.length < 32) throw new Error("MCP_SHARED_SECRET must be at least 32 characters");
    tenants.set("default", Buffer.from(legacySecret, "utf8"));
  }
  if (!tenants.size) throw new Error("Configure WEBAGENT_TENANT_KEYS or MCP_SHARED_SECRET");

  return tenants;
}

export function resolveTenantId(authorization: string | undefined, tenants: TenantSecrets): string | undefined {
  if (!authorization?.startsWith("Bearer ")) return undefined;
  const candidate = Buffer.from(authorization.slice(7), "utf8");
  if (!candidate.length) return undefined;

  for (const [tenantId, expected] of tenants) {
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return tenantId;
  }
  return undefined;
}

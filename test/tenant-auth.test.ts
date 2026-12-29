import test from "node:test";
import assert from "node:assert/strict";
import { loadTenantSecrets, resolveTenantId } from "../src/tenant-auth.js";

const alphaKey = "alpha-secret-key-0123456789-abcdef";
const betaKey = "beta-secret-key-0123456789-abcdef";

test("loads tenant-scoped API keys from JSON configuration", () => {
  const tenants = loadTenantSecrets(JSON.stringify({ alpha: alphaKey, beta_2: betaKey }));
  assert.equal(resolveTenantId(`Bearer ${alphaKey}`, tenants), "alpha");
  assert.equal(resolveTenantId(`Bearer ${betaKey}`, tenants), "beta_2");
});

test("rejects malformed tenant configuration and weak API keys", () => {
  assert.throws(() => loadTenantSecrets("not-json"), /JSON object/);
  assert.throws(() => loadTenantSecrets(JSON.stringify({ "bad tenant": alphaKey })), /Tenant IDs/);
  assert.throws(() => loadTenantSecrets(JSON.stringify({ alpha: "short" })), /at least 32 characters/);
});

test("keeps legacy shared-secret deployments in an isolated default tenant", () => {
  const tenants = loadTenantSecrets(undefined, alphaKey);
  assert.equal(resolveTenantId(`Bearer ${alphaKey}`, tenants), "default");
});

test("rejects missing, malformed and unknown bearer tokens", () => {
  const tenants = loadTenantSecrets(JSON.stringify({ alpha: alphaKey }));
  assert.equal(resolveTenantId(undefined, tenants), undefined);
  assert.equal(resolveTenantId("Basic abc", tenants), undefined);
  assert.equal(resolveTenantId("Bearer wrong", tenants), undefined);
});

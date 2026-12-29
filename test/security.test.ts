import test from "node:test";
import assert from "node:assert/strict";
import { validateRemoteUrl } from "../src/security.js";

test("rejects loopback and private IPv4 destinations", async () => {
  await assert.rejects(() => validateRemoteUrl("http://127.0.0.1/"));
  await assert.rejects(() => validateRemoteUrl("http://10.0.0.8/"));
  await assert.rejects(() => validateRemoteUrl("http://192.168.1.1/"));
});

test("rejects local hostnames, unsupported schemes, and URL credentials", async () => {
  await assert.rejects(() => validateRemoteUrl("http://localhost/"));
  await assert.rejects(() => validateRemoteUrl("file:///etc/passwd"));
  await assert.rejects(() => validateRemoteUrl("https://user:pass@example.com/"));
});

test("rejects loopback and IPv4-mapped IPv6", async () => {
  await assert.rejects(() => validateRemoteUrl("http://[::1]/"));
  await assert.rejects(() => validateRemoteUrl("http://[::ffff:7f00:1]/"));
});

import assert from "node:assert/strict";
import test from "node:test";
import { createAuthorizer } from "../agent/auth.mjs";

test("protects UI and APIs with Basic auth when configured", () => {
  const authorize = createAuthorizer({
    requireTailscaleIdentity: false,
    basicAuthUser: "orbit-user",
    basicAuthPassword: "test-password",
  });
  const request = (url, authorization) => ({ url, headers: authorization ? { authorization } : {} });
  const valid = `Basic ${Buffer.from("orbit-user:test-password").toString("base64")}`;
  const invalid = `Basic ${Buffer.from("orbit-user:wrong").toString("base64")}`;

  assert.equal(authorize(request("/", null)), false);
  assert.equal(authorize(request("/api/system", invalid)), false);
  assert.equal(authorize(request("/api/system", valid)), true);
  assert.equal(authorize(request("/api/health", null)), true);
});

test("requires verified identity in Tailscale Serve mode", () => {
  const authorize = createAuthorizer({
    requireTailscaleIdentity: true,
    basicAuthUser: "",
    basicAuthPassword: "",
  });
  assert.equal(authorize({ url: "/", headers: {} }), false);
  assert.equal(authorize({ url: "/", headers: { "tailscale-user-login": "owner@example.com" } }), true);
});

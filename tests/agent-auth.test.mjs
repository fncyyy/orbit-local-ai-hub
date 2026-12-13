import assert from "node:assert/strict";
import test from "node:test";
import { createAuthorizer, validateAccessConfig } from "../agent/auth.mjs";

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
  const request = (remoteAddress, headers = { "tailscale-user-login": "owner@example.com" }) => ({ url: "/", socket: { remoteAddress }, headers });
  for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal(authorize(request(address)), true);
  assert.equal(authorize(request("192.0.2.1")), false);
  assert.equal(authorize(request("127.0.0.1", { "tailscale-user-name": "Display only" })), false);
  assert.equal(authorize(request("127.0.0.1", { "tailscale-user-login": " " })), false);
  assert.equal(authorize(request("127.0.0.1", { "tailscale-user-login": "one, two" })), false);
});


test("dashboard startup rejects incomplete authentication and unprotected remote listeners", () => {
  for (const host of ["127.0.0.1", "::1", "localhost"]) {
    validateAccessConfig({host});
    validateAccessConfig({host, requireTailscaleIdentity: true});
    assert.throws(() => validateAccessConfig({host, basicAuthUser: "fixture"}), /both/);
    assert.throws(() => validateAccessConfig({host, basicAuthPassword: "fixture"}), /both/);
  }
  for (const host of ["0.0.0.0", "::", "100.64.0.3"]) {
    assert.throws(() => validateAccessConfig({host}), /authentication/);
    assert.throws(() => validateAccessConfig({host, requireTailscaleIdentity: true}), /localhost/);
    validateAccessConfig({host, basicAuthUser: "fixture", basicAuthPassword: "fixture"});
  }
});

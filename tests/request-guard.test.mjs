import assert from "node:assert/strict";
import test from "node:test";
import { createRequestGuard, requireAdminJsonContentType } from "../agent/request-guard.mjs";

const guard = createRequestGuard({ bindHost: "192.168.1.10", machineHostname: "orbit-box", allowedHosts: " custom.example, [2001:db8::1] " });
const request = (headers = {}, extra = {}) => ({ method: "POST", url: "/api/services/llama-cpp/stop", headers: { host: "localhost:9472", ...headers }, ...extra });
const rejects = (fn, status) => assert.throws(fn, (error) => error.status === status);

test("Host validation accepts the specified local, tailnet and configured authorities", () => {
  for (const host of ["localhost:123", "app.localhost", "localhost.localdomain", "127.0.0.1:9472", "127.255.1.2", "[::1]:443", "[::ffff:127.0.0.1]", "100.64.0.0", "100.127.255.255:99", "[fd7a:115c:a1e0::1]:9472", "[FD7A:115C:A1E0:ffff::abcd]", "Orbit.Tail.ts.net:443", "orbit.tail.ts.net.", "192.168.1.10:9472", "orbit-box", "CUSTOM.EXAMPLE:80", "[2001:db8::1]:9472"]) {
    assert.ok(guard(request({ host })), host);
  }
  for (const host of [undefined, "", "attacker.example", "localhost.attacker.example", "ts.net", "orbit.ts.net.attacker.example", "100.63.255.255", "100.128.0.0", "[fd7a:115c:a1e1::1]", "[::2]", "localhost@attacker.example", "localhost/path", "localhost\\evil", "localhost,evil", " localhost", "localhost:", "localhost:65536", "localhost:0", "2130706433", "127.1", "999.999.999.999", "%6cocalhost", ["localhost", "evil"]]) {
    rejects(() => guard(request({ host })), 421);
  }
});

test("all admin mutations require same-origin browser metadata while native clients remain supported", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "PROPFIND"]) {
    for (const origin of ["https://attacker.example", "null", "http://localhost:9473", "https://localhost:9472", "http://127.0.0.1:9472", "http://localhost:9472/", "http://localhost:9472?x", "http://localhost:9472#x", "http://user@localhost:9472", "", ["http://localhost:9472"]]) {
      rejects(() => guard(request({ origin }, { method })), 403);
    }
    for (const site of ["cross-site", "same-site", "", "Same-Origin", ["same-origin"]]) rejects(() => guard(request({ "sec-fetch-site": site }, { method })), 403);
    for (const headers of [{}, { origin: "http://localhost:9472" }, { "sec-fetch-site": "same-origin" }, { origin: "http://localhost:9472", "sec-fetch-site": "none" }]) assert.ok(guard(request(headers, { method })));
  }
  assert.ok(guard(request({ host: "localhost:80", origin: "http://localhost" })));
  assert.ok(guard(request({ host: "orbit.tail.ts.net.", origin: "http://orbit.tail.ts.net." })));
  rejects(() => guard(request({ host: "orbit.tail.ts.net.", origin: "http://orbit.tail.ts.net" })), 403);
  for (const method of ["GET", "HEAD", "OPTIONS"]) assert.ok(guard(request({ origin: "null", "sec-fetch-site": "cross-site" }, { method })));
  assert.ok(guard(request({ origin: "null", "sec-fetch-site": "cross-site" }, { url: "/v1/chat/completions" })), "gateway bearer auth is independent of CSRF metadata");
  rejects(() => guard(request({}, { url: "//attacker.example/api/config/reload" })), 400);
  rejects(() => guard(request({}, { url: "http://attacker.example/api/config/reload" })), 400);
});

test("scheme comparison trusts HTTPS forwarding only from the loopback Serve path", () => {
  const serveGuard = createRequestGuard({ bindHost: "127.0.0.1", machineHostname: "orbit-box", requireTailscaleIdentity: true });
  const headers = { host: "orbit.tail.ts.net", origin: "https://orbit.tail.ts.net:443", "x-forwarded-proto": "https", "sec-fetch-site": "same-origin" };
  for (const remoteAddress of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.ok(serveGuard(request(headers, { socket: { remoteAddress } })));
  rejects(() => serveGuard(request(headers, { socket: { remoteAddress: "100.64.0.1" } })), 403);
  rejects(() => guard(request(headers, { socket: { remoteAddress: "127.0.0.1" } })), 403);
  rejects(() => serveGuard(request({ ...headers, "x-forwarded-proto": "https,http" }, { socket: { remoteAddress: "127.0.0.1" } })), 403);
  rejects(() => serveGuard(request({ ...headers, host: "attacker.example", "x-forwarded-host": "orbit.tail.ts.net" }, { socket: { remoteAddress: "127.0.0.1" } })), 421);
  assert.ok(guard(request({ host: "localhost", origin: "https://localhost" }, { socket: { encrypted: true } })));
});

test("nonempty admin bodies require JSON without changing gateway body semantics", () => {
  for (const contentType of [undefined, "text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) rejects(() => requireAdminJsonContentType(request({ "content-type": contentType })), 415);
  for (const contentType of ["application/json", "application/json; charset=utf-8"]) requireAdminJsonContentType(request({ "content-type": contentType }));
  requireAdminJsonContentType(request({}, { url: "/v1/chat/completions" }));
});

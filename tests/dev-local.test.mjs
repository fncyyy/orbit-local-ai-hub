import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { devOptions, localDevEnvironment } from "../scripts/dev-local.mjs";
import { projectRoot } from "../scripts/setup-config.mjs";

test("dev keeps installed credentials and databases isolated even with an explicit real config", () => {
  const inherited = {
    PATH: "/usr/bin",
    ORBIT_CONFIG: "/production/orbit.config.json",
    ORBIT_STATE: "/production/private/orbit-state.json",
    ORBIT_GATEWAY_STATE: "/production/private/gateway-private.json",
    ORBIT_HOST: "100.90.80.70",
    ORBIT_PORT: "19472",
    ORBIT_BASIC_AUTH_USER: "operator",
    ORBIT_BASIC_AUTH_PASSWORD: "private fixture",
    ORBIT_REQUIRE_TAILSCALE_IDENTITY: "true",
  };
  const options = devOptions([], inherited);
  const env = localDevEnvironment(options, options.configPath, inherited);
  assert.equal(env.ORBIT_CONFIG, inherited.ORBIT_CONFIG);
  assert.equal(env.ORBIT_STATE, join(projectRoot, "data/dev/orbit-state.19472.json"));
  assert.equal(env.ORBIT_GATEWAY_STATE, join(projectRoot, "data/dev/gateway-dev.19472.json"));
  assert.equal(env.ORBIT_HOST, "127.0.0.1");
  assert.equal(env.ORBIT_BASIC_AUTH_USER, "");
  assert.equal(env.ORBIT_BASIC_AUTH_PASSWORD, "");
  assert.equal(env.ORBIT_REQUIRE_TAILSCALE_IDENTITY, "false");
  assert.equal(env.PATH, inherited.PATH);
  assert.equal(inherited.ORBIT_STATE, "/production/private/orbit-state.json");
});

import assert from "node:assert/strict";
import test from "node:test";
import { machineLinks, macPairingURL } from "../app/machine-links.mjs";

const mac = { platform: "MacIntel", maxTouchPoints: 0 };
const remote = "https://orbit.example.org:9475";
const local = "http://127.0.0.1:9476";

test("Mac browser can open the Linux dashboard without sending local tab data or requiring a model", () => {
  for (const origin of [local, "http://localhost:9475", "http://[::1]:9477"]) {
    assert.deepEqual(machineLinks("Darwin 25.1", origin, undefined, mac), {
      current: "mac",
      switchURL: "orbit-desktop://view/linux",
      linkURL: "orbit-desktop://link",
    });
  }
});

test("Linux switch and pairing links keep the browser's route, chat ID and query private", () => {
  const links = machineLinks("Linux 6.8", remote + "/?token=omit#playground/chat-id", "model_1.2", mac);
  assert.equal(links.current, "linux");
  assert.equal(links.switchURL, "orbit-desktop://view/mac");
  const pair = new URL(links.linkURL);
  assert.equal(pair.protocol, "orbit-desktop:");
  assert.equal(pair.hostname, "connect");
  assert.deepEqual(
    [...pair.searchParams],
    [
      ["url", remote],
      ["service", "model_1.2"],
    ],
  );
  assert.equal(new URL(macPairingURL(remote)).searchParams.get("service"), "llama-cpp");
});

test("Unsupported browsers and mismatched hosts have no machine switcher", () => {
  for (const browser of [
    { platform: "Linux", maxTouchPoints: 0 },
    { ...mac, maxTouchPoints: 5 },
    { platform: "Win32", maxTouchPoints: 0 },
  ]) {
    assert.equal(machineLinks("Darwin 25", local, undefined, browser), null);
    assert.equal(machineLinks("Linux 6", remote, undefined, browser), null);
  }
  for (const origin of [local, "https://127.0.0.1", "http://orbit.example.org", "https://a:b@host.example", "bad URL"]) {
    assert.equal(machineLinks("Linux 6", origin, undefined, mac), null);
    assert.equal(macPairingURL(origin), null);
  }
  assert.equal(machineLinks("Darwin 25", remote, undefined, mac), null);
  assert.equal(machineLinks("Windows 11", remote, undefined, mac), null);
  assert.equal(machineLinks(undefined, remote, undefined, mac), null);
  assert.equal(macPairingURL(remote, "../invalid"), null);
});

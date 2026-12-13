import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { themeBootstrap, toggleTheme, setAppearance, appearanceOptions, defaultAppearance, widgetAppearanceURL } from "../app/theme.mjs";

function browser(saved, dark = false, blocked = false, appearance = null) {
  const values = new Map([
    ["orbit-theme", saved],
    ["orbit-appearance", appearance],
  ]);
  const listeners = {};
  const media = {
    matches: dark,
    addEventListener: (name, callback) => {
      listeners.media = callback;
    },
  };
  const data = {};
  const context = {
    document: { documentElement: { dataset: data } },
    window: {
      matchMedia: () => media,
      addEventListener: (name, callback) => {
        listeners[name] = callback;
      },
    },
    localStorage: {
      getItem: (key) => {
        if (blocked) throw Error("Blocked");
        return values.get(key);
      },
      setItem: (key, value) => {
        if (blocked) throw Error("Blocked");
        values.set(key, value);
      },
    },
    appearanceOptions,
  };
  runInNewContext(themeBootstrap, context);
  const api = runInNewContext(
    "const setAppearance = " + setAppearance.toString() + "; ({setAppearance, toggle: " + toggleTheme.toString() + "})",
    context,
  );
  return { ...api, data, values, media, listeners, theme: () => data.theme };
}

test("theme is applied before rendering, honors saved choices and otherwise follows system changes", () => {
  assert.equal(browser("light", true).theme(), "light");
  assert.equal(browser("dark", false).theme(), "dark");
  const system = browser(null, true);
  assert.deepEqual(system.data, { ...defaultAppearance, theme: "dark" });
  system.media.matches = false;
  system.listeners.media();
  assert.equal(system.theme(), "light");
  assert.equal(browser("invalid", true).theme(), "dark");
});

test("toggle persists the choice and works when browser storage is unavailable", () => {
  for (const blocked of [false, true]) {
    const page = browser(null, false, blocked);
    page.toggle();
    assert.equal(page.theme(), "dark");
    if (!blocked) {
      page.listeners.storage({ key: "orbit-theme" });
      assert.equal(page.theme(), "dark");
    }
    page.toggle();
    assert.equal(page.theme(), "light");
    page.media.matches = true;
    page.listeners.media();
    assert.equal(page.theme(), "light");
    assert.equal(page.setAppearance({ scheme: "system" }), !blocked);
    assert.equal(page.theme(), "dark");
  }
});

test("both layouts follow the OS independently from the saved reading preferences", () => {
  for (const layout of appearanceOptions.layout) {
    const page = browser("dark", false);
    const prefs = { layout, accent: "rose", textSize: "large", font: "mono", width: "wide", artwork: "hide" };
    page.setAppearance(prefs);
    const reload = browser(page.values.get("orbit-theme"), false, false, page.values.get("orbit-appearance"));
    assert.deepEqual(reload.data, { ...prefs, scheme: "dark", theme: "dark" });
    reload.setAppearance({ scheme: "system" });
    assert.equal(reload.theme(), "light");
    reload.media.matches = true;
    reload.listeners.media();
    assert.equal(reload.theme(), "dark");
    reload.setAppearance(defaultAppearance);
    assert.deepEqual(reload.data, { ...defaultAppearance, theme: "dark" });
  }
});

test("appearance synchronizes across tabs, validates individual fields and handles cleared storage", () => {
  const page = browser("light", true, false, "invalid JSON");
  assert.deepEqual(page.data, { ...defaultAppearance, theme: "light", scheme: "light" });
  page.values.set("orbit-appearance", JSON.stringify({ layout: "paper", scheme: "dark", font: "typo", accent: "forest", width: 42 }));
  page.listeners.storage({ key: "orbit-appearance" });
  assert.deepEqual(page.data, { ...defaultAppearance, layout: "paper", accent: "forest", scheme: "light", theme: "light" });
  page.values.clear();
  page.listeners.storage({ key: null });
  assert.deepEqual(page.data, { ...defaultAppearance, theme: "dark" });
});

test("Mac widget links include the theme choices without pairing or browser-only preferences", () => {
  const url = new URL(widgetAppearanceURL({ ...defaultAppearance, layout: "paper", accent: "rose", artwork: "hide", service: "private" }));
  assert.equal(url.protocol, "orbit-desktop:");
  assert.equal(url.hostname, "appearance");
  assert.deepEqual(Object.fromEntries(url.searchParams), { layout: "paper", scheme: "system", accent: "rose", artwork: "hide" });
});

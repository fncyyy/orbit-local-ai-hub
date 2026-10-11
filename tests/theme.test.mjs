import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { themeBootstrap, toggleTheme } from "../app/theme.mjs";

function browser(saved, dark = false, blocked = false) {
  const listeners = {};
  const media = { matches: dark, addEventListener: (name, callback) => { listeners.media = callback; } };
  const context = {
    document: { documentElement: { dataset: {} } },
    window: { matchMedia: () => media, addEventListener: (name, callback) => { listeners[name] = callback; } },
    localStorage: { getItem: () => { if (blocked) throw Error("Blocked"); return saved; }, setItem: (_, value) => { if (blocked) throw Error("Blocked"); saved = value; } },
  };
  runInNewContext(themeBootstrap, context);
  return { context, media, listeners, theme: () => context.document.documentElement.dataset.theme };
}

test("theme is applied before rendering, honors saved choices and otherwise follows system changes", () => {
  assert.equal(browser("light", true).theme(), "light");
  assert.equal(browser("dark", false).theme(), "dark");
  const system = browser(null, true);
  assert.equal(system.theme(), "dark");
  system.media.matches = false; system.listeners.media();
  assert.equal(system.theme(), "light");
  assert.equal(browser("invalid", true).theme(), "dark");
});

test("toggle persists the choice and works when browser storage is unavailable", () => {
  for (const blocked of [false, true]) {
    const page = browser(null, false, blocked);
    runInNewContext(`(${toggleTheme.toString()})();`, page.context);
    assert.equal(page.theme(), "dark");
    if (!blocked) { page.listeners.storage({ key: "orbit-theme" }); assert.equal(page.theme(), "dark"); }
    runInNewContext(`(${toggleTheme.toString()})();`, page.context);
    assert.equal(page.theme(), "light");
  }
});

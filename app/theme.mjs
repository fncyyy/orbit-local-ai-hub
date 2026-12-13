// The first entry in each group is the default. Keep the existing orbit-theme
// key so an explicit light or dark choice survives the upgrade.
export const appearanceOptions = {
  layout: ["halo", "paper"],
  scheme: ["system", "light", "dark"],
  accent: ["auto", "blue", "forest", "teal", "rose", "amber"],
  font: ["auto", "sans", "serif", "system", "mono"],
  textSize: ["medium", "small", "large"],
  width: ["standard", "narrow", "wide"],
  artwork: ["show", "hide"],
};
export const defaultAppearance = Object.fromEntries(Object.entries(appearanceOptions).map(([key, values]) => [key, values[0]]));

// Run in <head> before the first paint. The dataset is also the fallback store
// for this tab when browser storage is blocked.
export const themeBootstrap = `(() => {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const options = ${JSON.stringify(appearanceOptions)};
  const defaults = ${JSON.stringify(defaultAppearance)};
  const resolve = () => {
    root.dataset.theme = root.dataset.scheme === 'system' ? (media.matches ? 'dark' : 'light') : root.dataset.scheme;
  };
  function load(key) {
    let saved;
    try { saved = localStorage.getItem(key); } catch { saved = null; }
    if (key === 'orbit-theme') {
      root.dataset.scheme = options.scheme.includes(saved) ? saved : defaults.scheme;
      resolve();
    } else {
      let prefs;
      try { prefs = JSON.parse(saved); } catch {}
      for (const name in options) {
        if (name !== 'scheme') root.dataset[name] = options[name].includes(prefs?.[name]) ? prefs[name] : defaults[name];
      }
    }
  }
  load('orbit-theme');
  load('orbit-appearance');
  media.addEventListener('change', resolve);
  window.addEventListener('storage', ({key}) => {
    if (key === null || key === 'orbit-theme') load('orbit-theme');
    if (key === null || key === 'orbit-appearance') load('orbit-appearance');
  });
})();`;

export function setAppearance(patch) {
  const data = document.documentElement.dataset;
  for (const [key, values] of Object.entries(appearanceOptions)) {
    if (values.includes(patch[key])) data[key] = patch[key];
  }
  if (patch.scheme) {
    data.theme = data.scheme === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : data.scheme;
  }
  try {
    if (patch.scheme) localStorage.setItem("orbit-theme", data.scheme);
    if (Object.keys(patch).some((key) => key !== "scheme")) {
      const keys = Object.keys(appearanceOptions).filter((key) => key !== "scheme");
      localStorage.setItem("orbit-appearance", JSON.stringify(Object.fromEntries(keys.map((key) => [key, data[key]]))));
    }
    return true;
  } catch {
    return false;
  }
}

export function toggleTheme() {
  setAppearance({ scheme: document.documentElement.dataset.theme === "dark" ? "light" : "dark" });
}

// Keep pairing independent. This link previews a theme without sending any
// service configuration or changing the widget's saved connection.
/** @param {Record<string, string>} preferences */
export function widgetAppearanceURL(preferences) {
  const { layout, scheme, accent, artwork } = preferences;
  return `orbit-desktop://appearance?${new URLSearchParams({ layout, scheme, accent, artwork })}`;
}

// Runs synchronously in <head>, before any page surface can paint.
export const themeBootstrap = `(() => {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const read = () => { try { return localStorage.getItem('orbit-theme'); } catch { return null; } };
  const apply = () => {
    const saved = read();
    root.dataset.theme = saved === 'dark' || saved === 'light' ? saved : media.matches ? 'dark' : 'light';
  };
  apply();
  media.addEventListener('change', apply);
  window.addEventListener('storage', (event) => { if (event.key === 'orbit-theme' || event.key === null) apply(); });
})();`;

export function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("orbit-theme", next);
  } catch {
    /* Still works for this visit if storage is blocked. */
  }
}

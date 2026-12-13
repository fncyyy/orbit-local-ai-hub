// The Mac app resolves both addresses. Browser state, routes and chat IDs stay on their original host.
export function isMacBrowser(browser) {
  return /^Mac/.test(browser.platform) && (browser.maxTouchPoints ?? 0) < 2;
}

function parse(origin) {
  try {
    return new URL(origin);
  } catch {
    return null;
  }
}

const loopback = (hostname) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

export function macPairingURL(origin, serviceID = "llama-cpp") {
  const url = parse(origin);
  if (!url || url.protocol !== "https:" || loopback(url.hostname) || url.username || url.password) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(serviceID)) return null;
  return `orbit-desktop://connect?${new URLSearchParams({ url: url.origin, service: serviceID })}`;
}

export function machineLinks(platform, origin, serviceID, browser) {
  if (!isMacBrowser(browser)) return null;
  const url = parse(origin);
  if (!url || url.username || url.password) return null;
  if (/^Darwin( |$)/.test(platform) && ["http:", "https:"].includes(url.protocol) && loopback(url.hostname)) {
    return { current: "mac", switchURL: "orbit-desktop://view/linux", linkURL: "orbit-desktop://link" };
  }
  if (/^Linux( |$)/.test(platform) && url.protocol === "https:" && !loopback(url.hostname)) {
    return { current: "linux", switchURL: "orbit-desktop://view/mac", linkURL: macPairingURL(origin, serviceID) };
  }
  return null;
}

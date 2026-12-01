import type { Userscript, Userscripts } from "./model";
import { matchesUrlPattern } from "./url-matching";

/** URL eligibility only: Chrome still enforces host permissions and file access. */
export function isInjectablePage(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:", "file:"].includes(parsed.protocol)) {
      return false;
    }
    return !(
      parsed.hostname === "chromewebstore.google.com" ||
      (parsed.hostname === "chrome.google.com" &&
        (parsed.pathname === "/webstore" ||
          parsed.pathname.startsWith("/webstore/")))
    );
  } catch {
    return false;
  }
}

/**
 * The scripts a page runs by URL, enabled or not. Shared scripts run only
 * where another script imports them, so their URL patterns never select them.
 */
export function selectPageScripts(
  scriptsMap: Userscripts,
  url: string
): Userscript[] {
  if (!isInjectablePage(url)) {
    return [];
  }
  return Object.values(scriptsMap).filter(
    (script) => !script.shared && matchesUrlPattern(url, script.urlPatterns)
  );
}

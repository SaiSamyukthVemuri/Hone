// Security: old PostHog cookie and storage keep the first URL (can be clinical); clear ph_ names only.
const POSTHOG_COOKIE = /^ph_.+_posthog$/;
const POSTHOG_STORAGE_PREFIX = "ph_";

export function clearLegacyPostHogStorage(): void {
  try {
    expirePostHogCookies();
  } catch {}
  for (const store of ["localStorage", "sessionStorage"] as const) {
    try {
      removePostHogKeys(window[store]);
    } catch {}
  }
}

function expirePostHogCookies() {
  const labels = window.location.hostname.split(".");
  const parentDomains = labels.slice(0, -1).map((_, i) => labels.slice(i).join("."));
  for (const name of document.cookie.split(";").map((c) => c.split("=")[0].trim())) {
    if (!POSTHOG_COOKIE.test(name)) continue;
    document.cookie = `${name}=; Max-Age=0; path=/`;
    for (const domain of parentDomains) document.cookie = `${name}=; Max-Age=0; path=/; domain=.${domain}`;
  }
}

function removePostHogKeys(store: Storage) {
  const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
  for (const key of keys) if (key?.startsWith(POSTHOG_STORAGE_PREFIX)) store.removeItem(key);
}

import { clearLegacyPostHogStorage } from "@/lib/analytics/legacy-posthog-storage";
import { CONSENT_COOKIE, CONSENT_DAYS, encodeChoice, mayRun, type Purpose } from "@/lib/tracking-consent/choice";

export const CHOICE_CHANGED = "hone:privacy-choice";

export function browserSendsGpc(): boolean {
  return (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

// Constraint: read at the moment of sending, so a choice made in another tab counts at once.
export function browserMayRun(purpose: Purpose): boolean {
  try {
    return mayRun(purpose, { cookies: document.cookie, gpc: browserSendsGpc() });
  } catch {
    return false;
  }
}

export function saveBrowserChoice(purposes: readonly Purpose[]): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${CONSENT_COOKIE}=${encodeChoice(purposes, new Date())}; Max-Age=${CONSENT_DAYS * 86_400}; Path=/; SameSite=Lax${secure}`;
  if (!purposes.includes("analytics")) clearLegacyPostHogStorage();
  window.dispatchEvent(new Event(CHOICE_CHANGED));
}

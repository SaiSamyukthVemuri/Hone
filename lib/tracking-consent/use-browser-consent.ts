import { useSyncExternalStore } from "react";
import { browserSendsGpc, CHOICE_CHANGED } from "@/lib/tracking-consent/browser-choice";
import { choiceFromCookies } from "@/lib/tracking-consent/choice";

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHOICE_CHANGED, onChange);
  window.addEventListener("focus", onChange);
  return () => {
    window.removeEventListener(CHOICE_CHANGED, onChange);
    window.removeEventListener("focus", onChange);
  };
}

export type BrowserConsent = "loading" | "unanswered" | "blocked_by_browser" | "analytics" | "essential";

function snapshot(): BrowserConsent {
  if (browserSendsGpc()) return "blocked_by_browser";
  const choice = choiceFromCookies(document.cookie, new Date());
  if (choice === null) return "unanswered";
  return choice.has("analytics") ? "analytics" : "essential";
}

export function useBrowserConsent(): BrowserConsent {
  return useSyncExternalStore(subscribe, snapshot, () => "loading");
}

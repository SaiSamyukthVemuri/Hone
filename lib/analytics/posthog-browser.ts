import { AUTOCAPTURE_URL_ALLOWLIST, guardBrowserEvent } from "@/lib/analytics/client-boundary";
import { browserMayRun } from "@/lib/tracking-consent/browser-choice";

let started: Promise<void> | null = null;

// Security: the library repeats failed requests and reads this at each sending. No yes, no request.
const askAtSending = {
  get signal() {
    return browserMayRun("analytics") ? undefined : AbortSignal.abort();
  },
};

// Security: loaded only after a yes, and every event asks again, so a withdrawn yes stops at once.
export function startPostHog(): Promise<void> {
  if (!browserMayRun("analytics")) return Promise.resolve();
  started ??= import("posthog-js").then(({ default: posthog }) => {
    posthog.init(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN!, {
      api_host: "/ingest",
      ui_host: "https://us.posthog.com",
      defaults: "2026-01-30",
      // Security: nothing is stored in the browser, and the screen is never recorded.
      persistence: "memory",
      disable_session_recording: true,
      disable_surveys: true,
      // Security: a /flags request carries the first page ever loaded, and before_send never sees it.
      advanced_disable_flags: true,
      capture_exceptions: false,
      capture_heatmaps: false,
      capture_performance: false,
      // Security: no queue. It holds events for seconds and would send them after a withdrawn yes.
      request_batching: false,
      fetch_options: askAtSending as object,
      capture_pageview: true,
      capture_pageleave: true,
      autocapture: {
        url_allowlist: AUTOCAPTURE_URL_ALLOWLIST,
        element_attribute_ignorelist: ["aria-label", "title", "alt", "placeholder"],
      },
      mask_all_text: true,
      debug: process.env.NODE_ENV === "development",
      before_send: (event) => (browserMayRun("analytics") ? guardBrowserEvent(event) : null),
    });
  }).catch(() => {
    started = null;
  });
  return started;
}

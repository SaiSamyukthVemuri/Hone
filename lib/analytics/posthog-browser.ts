// Marketing-only PostHog browser init (HON-124 item 6).
//
// PostHog is deliberately NOT started from instrumentation-client.ts: that file
// runs on EVERY route, and posthog-js writes a stable device/distinct id to a
// cookie, localStorage and sessionStorage as soon as it initialises, whatever
// `before_send` later drops. A production-build browser check showed `ph_*`
// storage on the app, /book, /cancel/<token> and the portal. So PostHog now
// starts only from the marketing surface (MarketingAnalytics, mounted by
// MarketingSurface on the exact marketing pages), after a route check, and the
// posthog-js code is loaded lazily so non-marketing routes do not even fetch it.
// `before_send` (guardBrowserEvent) stays as the backstop for what leaves.
//
// Soft navigation: a visitor can land on a marketing page and then move into the
// app WITHOUT a page load. MarketingAnalytics unmounts on that move and calls
// stopMarketingPostHog(): capture is opted out and the id is dropped (reset), so
// the SDK stays loaded but silent and holds no identifier. Coming back to a
// marketing page opts capture back in. Off the marketing surface nothing creates
// an identifier (the init above never runs there).
//
// Clinical-data browser-event boundary (P1-ANALYTICS-01/-02). Full rationale +
// pure, tested logic in lib/analytics/client-boundary.ts. Fail closed by
// (event, surface): the ONLY browser events that leave are $pageview,
// $pageleave, autocapture-family, and marketing:*, and ONLY on the exact
// canonical marketing routes. The authenticated app, /book/*, portal, all
// token routes, login/auth and payment send NOTHING (browser $pageview/
// $pageleave/autocapture all dropped). Authenticated product measurement runs
// through the server taxonomy (lib/analytics/server.ts); identify is
// server-side only. Config is explicit, never rely on an SDK default that a
// future release could flip; `before_send` is the default-independent
// guarantee.
import {
  AUTOCAPTURE_URL_ALLOWLIST,
  guardBrowserEvent,
  isMarketingPath,
} from "@/lib/analytics/client-boundary";

let started: Promise<void> | null = null;
/** The initialised SDK, once it exists; null before init and when there is no token (local and CI lanes). */
let client: { opt_out_capturing(): void; opt_in_capturing(): void; has_opted_out_capturing(): boolean; reset(resetDeviceId?: boolean): void } | null = null;

/** Start PostHog once, and only when the current page is an exact marketing route. */
export function initMarketingPostHog(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (!isMarketingPath(window.location.pathname)) return Promise.resolve();
  if (started) {
    // A return to the marketing surface after a teardown: capture on again.
    return started.then(() => {
      if (client && client.has_opted_out_capturing()) client.opt_in_capturing();
    });
  }
  started = import("posthog-js").then(({ default: posthog }) => {
    // Re-check after the async load: the visitor may have navigated off the marketing surface.
    if (!isMarketingPath(window.location.pathname)) {
      started = null;
      return;
    }
    // No token (local and CI lanes) means no init. The chunk still loads on marketing pages, which is what
    // e2e/marketing-analytics-boundary.spec.ts uses as its positive control.
    const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
    if (!token) return;
    client = posthog;
    posthog.init(token, {
      api_host: "/ingest",
      ui_host: "https://us.posthog.com",
      defaults: "2026-01-30",

      // Explicit safety switches (do not rely on SDK defaults):
      disable_session_recording: true, // never record the live DOM
      disable_surveys: true, // no remotely-injected UI in a clinical product
      // No /flags request at all (#828 G-07/G-26). Hone uses no feature flags, and
      // posthog-js 1.404.1 sends the first page this browser ever loaded
      // ($initial_current_url, which can be /clients/<uuid>) in every /flags body,
      // which before_send never sees. Pinned by tests/lib/analytics/posthog-url-ids.test.ts.
      advanced_disable_flags: true,
      capture_exceptions: false, // Sentry owns errors, with scrubbing
      capture_heatmaps: false, // no heatmap events
      capture_performance: false, // no $web_vitals (carries URLs)

      // Pageview/pageleave ARE generated, but before_send delivers them only on
      // marketing surfaces. Set explicitly so behaviour is not default-dependent.
      capture_pageview: true,
      capture_pageleave: true,

      autocapture: {
        url_allowlist: AUTOCAPTURE_URL_ALLOWLIST, // arm autocapture on marketing only
        element_attribute_ignorelist: ["aria-label", "title", "alt", "placeholder"],
      },
      mask_all_text: true,

      debug: process.env.NODE_ENV === "development",

      // The authoritative, fail-closed boundary for EVERY browser event.
      before_send: guardBrowserEvent,
    });
  });
  return started;
}

/**
 * The visitor has left the marketing surface by a client-side navigation: stop capturing and drop the identifier.
 * Safe to call when PostHog never started (no token, or the SDK is still loading: it is awaited first).
 */
export async function stopMarketingPostHog(): Promise<void> {
  if (started) await started.catch(() => undefined);
  if (!client) return;
  client.opt_out_capturing();
  // reset(true) also drops the device id; without it $device_id (the first id this browser was given) survives a plain reset.
  client.reset(true);
  clearPostHogStorage();
}

/** posthog-js re-registers a fresh anonymous id when it resets, so delete what it left: its ph_* cookie and storage entries. The opt-out flag (not ph_*) stays, so capture stays off. */
function clearPostHogStorage(): void {
  try {
    for (const store of [localStorage, sessionStorage]) {
      for (const key of Object.keys(store)) if (/^ph_/i.test(key)) store.removeItem(key);
    }
    const hostParts = window.location.hostname.split(".");
    const domains = [""].concat(hostParts.map((_, i) => hostParts.slice(i).join(".")).filter((d) => d.includes(".")).flatMap((d) => [d, `.${d}`]));
    for (const pair of document.cookie.split("; ")) {
      const name = pair.split("=")[0];
      if (!/^ph_/i.test(name)) continue;
      for (const domain of domains) document.cookie = `${name}=; Max-Age=0; path=/${domain ? `; domain=${domain}` : ""}`;
    }
  } catch {
    /* storage unavailable (blocked or private mode): nothing was written there either */
  }
}

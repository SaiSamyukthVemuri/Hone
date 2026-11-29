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
let client: { opt_out_capturing(): void; opt_in_capturing(opts?: { captureEventName?: string | false }): void; has_opted_out_capturing(): boolean; reset(resetDeviceId?: boolean): void } | null = null;

/** On a marketing page capture is on. The opt-out flag a teardown wrote persists in storage, so it is also cleared after a full page load back onto a marketing route, not only on a soft return. */
function optBackIn(): void {
  if (client && client.has_opted_out_capturing()) client.opt_in_capturing({ captureEventName: false });
}

/** Start PostHog once, and only when the current page is an exact marketing route. */
export function initMarketingPostHog(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (!isMarketingPath(window.location.pathname)) return Promise.resolve();
  if (started) {
    // A return to the marketing surface after a teardown: capture on again.
    return started.then(optBackIn);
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
    // A previous teardown's opt-out survives a full reload (it is stored); the visitor is on a marketing route again, so capture is back on.
    optBackIn();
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
  // ORDER MATTERS. posthog-js 1.404.1 reset() calls consent.reset(), which CLEARS the opt-out flag, so opting out first and resetting after
  // re-enables capture. Reset (dropping the device id too: a plain reset keeps $device_id), then opt out, then delete what the reset re-registered.
  client.reset(true);
  client.opt_out_capturing();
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

// Browser instrumentation: Sentry (errors, and traces after a yes to analytics).
// PostHog starts in lib/analytics/posthog-browser.ts, also only after a yes.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { sentryEnvironmentOptions } from "@/lib/observability/sentry-environment";
import {
  scrubBreadcrumb,
  scrubErrorEvent,
  scrubSpan,
  scrubTransactionEvent,
  tracesSampleRate,
} from "@/lib/observability/sentry-scrub";
import { sendAllowedOnly } from "@/lib/observability/browser-transport";
import { clearLegacyPostHogStorage } from "@/lib/analytics/legacy-posthog-storage";
import { isClientPage } from "@/lib/analytics/client-pages";
import { browserMayRun } from "@/lib/tracking-consent/browser-choice";

// --- Sentry ---
//   * sendDefaultPii: false , no IPs, cookies, headers, request bodies or
//     user identity are attached by default.
//   * Session Replay: DISABLED: it records the live DOM (client names,
//     treatment notes on screen). Do NOT re-enable without a privacy review.
//   * Sentry Logs: DISABLED: console output routinely contains PII.
//   * beforeSend / beforeSendTransaction / beforeBreadcrumb run the
//     deny-by-default scrubbers in lib/observability/sentry-scrub.ts.
//   * Events reach Sentry via the same-origin tunnel /monitoring
//     (app/monitoring/route.ts), so the strict CSP connect-src 'self' already
//     permits them and no ingest host is added to the policy. The route
//     forwards only the envelope body for Hone's own DSN, never the browser's
//     Referer, Cookie or IP (#828 G-07/G-26).
Sentry.init({
  ...sentryEnvironmentOptions,
  dsn: "https://83582fd24c2d75b0a2ada024251147bc@o4511758551941120.ingest.us.sentry.io/4511758557839360",

  sendDefaultPii: false,
  tunnel: "/monitoring",
  transport: (options: Parameters<typeof Sentry.makeFetchTransport>[0]) => sendAllowedOnly(Sentry.makeFetchTransport(options)),

  // Constraint: traces need a yes and never run on a studio's client pages; error reports always run.
  tracesSampler: () => (browserMayRun("analytics") && !isClientPage(window.location.pathname) ? tracesSampleRate() : 0),

  beforeSend: scrubErrorEvent,
  beforeSendTransaction: scrubTransactionEvent,
  beforeSendSpan: scrubSpan,
  beforeBreadcrumb: scrubBreadcrumb,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

clearLegacyPostHogStorage();

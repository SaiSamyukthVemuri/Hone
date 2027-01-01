// Sentry initialization for the edge runtime (middleware, edge routes).
// Same hardening as the server config: sendDefaultPii:false plus the
// deny-by-default scrubbers in lib/observability/sentry-scrub.ts, Sentry Logs
// off. See instrumentation-client.ts for the full rationale.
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

Sentry.init({
  ...sentryEnvironmentOptions,
  dsn: "https://83582fd24c2d75b0a2ada024251147bc@o4511758551941120.ingest.us.sentry.io/4511758557839360",

  sendDefaultPii: false,

  tracesSampleRate: tracesSampleRate(),

  beforeSend: scrubErrorEvent,
  beforeSendTransaction: scrubTransactionEvent,
  beforeSendSpan: scrubSpan,
  beforeBreadcrumb: scrubBreadcrumb,
});

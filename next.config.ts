import { documentWorkerHeaders } from "./lib/document-review/policy";
import { withSentryConfig } from "@sentry/nextjs";
import type { NextConfig } from "next";
import { buildGlobalSecurityHeaders, buildTokenRoutePrivacyHeaders } from "./lib/security/headers";
import { botCheckSiteKey } from "./lib/auth/bot-check";
import { TOKEN_ROUTE_PATTERNS } from "./lib/security/token-routes";
import { localE2eBuildSentryOverrides } from "./lib/observability/e2e-build-sentry-overrides";
import { ciBuildSkipsSourcemaps } from "./lib/observability/ci-build-sourcemaps";
import { withActionQueuePatch } from "./lib/next/action-queue-patch.cjs";

// PR #142. Token route privacy header prefixes. Listed once here
// because two header blocks in next.config.ts reference the same
// list:
//
//   1. The implicit global block (source: "/:path*") applies the
//      PR #150 enforced CSP, HSTS, X-Frame-Options, etc.
//   2. The explicit token-route block (sources in
//      TOKEN_ROUTE_PATTERNS) layers on top with stricter
//      Referrer-Policy: no-referrer and X-Robots-Tag.
//
// Next merges header blocks by `source` and the LATER block's same
// key overrides the earlier one. The token-route block must stay
// declared AFTER the global block in the returned array.
//
// Any new token-bearing public route MUST be added to this list
// AND must not opt into SafeAnalytics (PR #142).
// F-PRIV-001. This list used to be declared inline here. It now comes from the
// single canonical registry, because a SECOND consumer needs exactly the same
// families: the Sentry scrubber, which canonicalizes these credentials out of
// telemetry. Two lists kept in step by a comment is precisely how one of them
// silently drifts, so both import the module and a parity test enforces it.

// PR #150. Resolve the Supabase URL from build-time env so the CSP
// connect-src can scope to the specific project host rather than a
// wildcard. NEXT_PUBLIC_SUPABASE_URL is required in every Hone
// environment (the app's browser Supabase client also reads it), so
// a missing value here also indicates a misconfigured deploy. We
// still emit a working CSP by falling back to a wildcard in the
// builder; the operator should set the env.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? null;

const SECURITY_ENV =
  process.env.NODE_ENV === "production" ? "production" : "development";

const GLOBAL_SECURITY_HEADERS = buildGlobalSecurityHeaders({
  env: SECURITY_ENV,
  supabaseUrl: SUPABASE_URL,
  botCheck: botCheckSiteKey(process.env) !== null,
});

const TOKEN_ROUTE_PRIVACY_HEADERS = buildTokenRoutePrivacyHeaders();

// Constraint: Both sites deploy to Vercel's production target. Only the fixed label goes into browser code.
function sentryEnvironment() {
  if (process.env.VERCEL_ENV !== "production") return "";
  if (process.env.VERCEL_PROJECT_ID === "prj_9hobrfstLFazRbAr1sGHsfiJLlZl") return "kappa";
  if (process.env.VERCEL_PROJECT_ID === "prj_pJUjs6ImP01FBPqrZyiJRpbpJ2mk") return "vercel-production";
  return "";
}

const nextConfig: NextConfig = {
  env: { HONE_SENTRY_ENVIRONMENT: sentryEnvironment() },
  // Constraint: the build type-checks only what the app is built from; the whole tree, tests
  // included, is type-checked by `npm run typecheck` (tests/ci/build-typecheck-scope.test.ts).
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // PAY-RECEIPT-PDF: the receipt PDF is drawn with four bundled, licensed
  // DejaVu faces read from disk at render time (lib/billing/receipt-fonts.ts).
  // Next.js traces server dependencies statically and CANNOT see a
  // `readFileSync(join(process.cwd(), ...))` path, so without this the fonts
  // are absent from the serverless bundle and every receipt fails preparation
  // in production while passing locally. The licence file ships with them.
  outputFileTracingIncludes: {
    "/**": ["./lib/billing/fonts/**"],
  },
  // PR #271: treatment image uploads (a server action) can be up to 15 MB
  // (TREATMENT_IMAGE_MAX_BYTES in lib/images/treatment-images.ts). The Next.js
  // default server-action body limit (~1 MB) would reject typical phone photos,
  // so raise the framework ceiling just above the validated cap. The action
  // still validates MIME + size server-side; this only lifts the limit.
  experimental: {
    // Constraint: NAV-SPEED-01; never reuse visited dynamic pages, data must stay fresh.
    // A FULL prefetch (prefetch={true}, unstable_dynamicOnHover, router.prefetch)
    // is reused for the whole `static` window, so signed-in pages never get one.
    staleTimes: {
      static: 30,
    },
    serverActions: {
      bodySizeLimit: "16mb",
    },
  },
  // PostHog reverse proxy: NOT a rewrite (#828 G-07/G-26). /ingest/* is served
  // by app/ingest/[...path]/route.ts, which forwards only allowlisted paths,
  // methods and headers. A rewrite to an external origin proxies every browser
  // header, including the page URL as Referer and the Supabase auth Cookie.
  skipTrailingSlashRedirect: true,
  // Next 15.5 can drop a button press made while a page change is loading.
  // This applies Next 16's fix to the browser build. See lib/next.
  webpack: withActionQueuePatch,
  async headers() {
    return [
      // Global block. Order: this MUST come first so the token-route
      // block below can override Referrer-Policy back to
      // no-referrer for token URLs.
      {
        source: "/:path*",
        headers: GLOBAL_SECURITY_HEADERS,
      },
      // Token-route block. Layered on top of the global block.
      // The Referrer-Policy: no-referrer entry here overrides the
      // global strict-origin-when-cross-origin for these subtrees.
      ...TOKEN_ROUTE_PATTERNS.map((source) => ({
        source,
        headers: TOKEN_ROUTE_PRIVACY_HEADERS,
      })),
      ...documentWorkerHeaders(process.env.NEXT_PUBLIC_HONE_DOCUMENT_REVIEW === "1"),
    ];
  },
};

// Sentry build-time integration (source-map upload + client event tunnel).
// Options reference: https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/
export default withSentryConfig(nextConfig, {
  org: "hone-w1",
  project: "javascript-nextjs",

  // Only surface source-map upload logs in CI; stay quiet locally.
  silent: !process.env.CI,

  // Don't send anonymous build telemetry to Sentry (minimal-data posture).
  telemetry: false,

  // Upload a wider set of client source maps for readable stack traces.
  widenClientFileUpload: true,

  // Delete source maps from the build output after they're uploaded to Sentry,
  // so raw sources are never served publicly from the deployment. (This is the
  // SDK default; pinned explicitly so a future default change can't regress it.)
  sourcemaps: {
    deleteSourcemapsAfterUpload: true,
    // CI-BUILD-8GB: a GitHub Actions build generates none (nothing uploads
    // them there); deployed builds are unchanged. See the module.
    disable: ciBuildSkipsSourcemaps(process.env),
  },

  // SENTRY-E2E-NOISE-02: inside a local browser lane's build ONLY, an empty
  // auth token, so that build creates no release and uploads no source map to
  // the operational project. Nothing in a deployed build: the override exists
  // only where the lane's egress guard armed, which it refuses to do in any
  // deployed runtime. See lib/observability/e2e-build-sentry-overrides.ts.
  ...localE2eBuildSentryOverrides(),

  // NO tunnelRoute (#828 G-07/G-26): it is a bare rewrite that forwards every
  // browser header (Referer = the page URL, the Supabase auth Cookie, the
  // client IP) to Sentry. Browser events go through the same-origin tunnel
  // app/monitoring/route.ts instead (Sentry.init({ tunnel: "/monitoring" }) in
  // instrumentation-client.ts), which forwards only the envelope body for
  // Hone's own DSN. The route stays allowlisted in lib/supabase/middleware.ts.

  webpack: {
    // Instrument Vercel Cron Monitors automatically. No PII; gives cron
    // reliability signals once the (currently dormant) cron jobs activate.
    automaticVercelMonitors: true,

    treeshake: {
      // Tree-shake Sentry's own debug logger statements out of the bundle.
      removeDebugLogging: true,
    },
  },
});

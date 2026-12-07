
// @ts-expect-error - .mjs utility ships without type declarations
import { resolveResources } from "../../scripts/worktree-resources.mjs";
import os from "node:os";
import path from "node:path";
import { resendLedgerPath } from "./resend-ledger-config";
import { twilioEgressLogPath, withTwilioEgressFake } from "./twilio-egress-config";
import { SMS_HASH_TEST_ENV } from "../../tests/stubs/sms-hash-test-env";
const LOCAL_SUPABASE_URL = "http://127.0.0.1:54321";
const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LOCAL_MAILPIT_URL = "http://127.0.0.1:54324";
const LOCAL_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const LOCAL_SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const BANNED_URL_PATTERNS =
  /supabase\.co|supabase\.com|supabase\.in|pooler\.|amazonaws\.com|rds\.|azure|neon\.tech/i;
export { isLoopbackUrl } from "../../lib/net/loopback";
import { isLoopbackUrl } from "../../lib/net/loopback";
import { parseStripeSecretKey } from "../../lib/stripe/key-shape";
export function assertSameStackPair(supabaseUrl: string, dbUrl: string): void {
  const port = (u: string) => new URL(u).port;
  const apiMoved = port(supabaseUrl) !== port(LOCAL_SUPABASE_URL);
  const dbMoved = port(dbUrl) !== port(LOCAL_DB_URL);
  if (apiMoved !== dbMoved) {
    throw new Error(
      `e2e refuses to run: ${apiMoved ? "E2E_SUPABASE_URL" : "HONE_LOCAL_DB_URL"} selects another local stack ` +
        `but ${apiMoved ? "HONE_LOCAL_DB_URL" : "E2E_SUPABASE_URL"} does not. Set both to the same stack, or neither.`,
    );
  }
  const offset = (api: string, db: string) => Number(port(db)) - Number(port(api));
  if (apiMoved && offset(supabaseUrl, dbUrl) !== offset(LOCAL_SUPABASE_URL, LOCAL_DB_URL)) {
    throw new Error(
      `e2e refuses to run: E2E_SUPABASE_URL (port ${port(supabaseUrl)}) and HONE_LOCAL_DB_URL (port ${port(dbUrl)}) ` +
        `are not one stack (expected the database on the API port + ${offset(LOCAL_SUPABASE_URL, LOCAL_DB_URL)}).`,
    );
  }
}
export function mailpitFor(supabaseUrl: string): string {
  const port = (u: string) => Number(new URL(u).port);
  const api = new URL(supabaseUrl);
  return `http://${api.hostname}:${port(supabaseUrl) + port(LOCAL_MAILPIT_URL) - port(LOCAL_SUPABASE_URL)}`;
}
function refuseHostedOverrides() {
  for (const name of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_DB_URL",
    "HONE_LOCAL_DB_URL",
    "E2E_SUPABASE_URL",
  ]) {
    const value = process.env[name];
    if (!value) continue;
    if (BANNED_URL_PATTERNS.test(value) || !isLoopbackUrl(value)) {
      throw new Error(
        `e2e refuses to run: ${name} points away from the local Supabase stack. This lane is local-only.`,
      );
    }
  }
  if (parseStripeSecretKey(process.env.STRIPE_SECRET_KEY ?? "")?.mode === "live") {
    throw new Error("e2e refuses to run: live Stripe key in environment.");
  }
  if (process.env.STRIPE_ALLOW_LIVE_MODE === "true") {
    throw new Error("e2e refuses to run: STRIPE_ALLOW_LIVE_MODE is set.");
  }
}
refuseHostedOverrides();
const RESOURCES: { port: number; origin: string; host: string; worktree: string } =
  resolveResources();
export const E2E_APP_ORIGIN: string = RESOURCES.origin;
export const E2E_APP_PORT: number = RESOURCES.port;
export const E2E_WORKTREE: string = RESOURCES.worktree;
export const E2E_SUPABASE_URL = process.env.E2E_SUPABASE_URL || LOCAL_SUPABASE_URL;
export const E2E_DB_URL = process.env.HONE_LOCAL_DB_URL || LOCAL_DB_URL;
assertSameStackPair(E2E_SUPABASE_URL, E2E_DB_URL);
export const E2E_MAILPIT_URL = mailpitFor(E2E_SUPABASE_URL);
export const E2E_SERVICE_ROLE_KEY = LOCAL_SERVICE_ROLE_KEY;
export const E2E_SENTRY_EGRESS_GUARD = path.join(__dirname, "sentry-egress-guard.cjs");
export const E2E_SENTRY_EGRESS_LOG = path.join(
  os.tmpdir(),
  "hone-e2e-sentry-egress",
  `${path.basename(E2E_WORKTREE)}-${E2E_APP_PORT}.jsonl`,
);
export function withSentryEgressGuard(existing: string | undefined): string {
  const current = (existing ?? "").trim();
  if (current.includes(E2E_SENTRY_EGRESS_GUARD)) return current;
  const target = /[\s"\\]/.test(E2E_SENTRY_EGRESS_GUARD)
    ? `"${E2E_SENTRY_EGRESS_GUARD.replace(/(["\\])/g, "\\$1")}"`
    : E2E_SENTRY_EGRESS_GUARD;
  return [current, `--require ${target}`].filter(Boolean).join(" ");
}
export const E2E_NOTE_DRAFTS_STUDIO_ID = "d0d0d0d0-1300-4130-8130-000000000130";
export const E2E_SMS_STUDIO_IDS = [
  "d0d0d0d0-0930-4930-8930-000000000931",
  "d0d0d0d0-0930-4930-8930-000000000932",
] as const;
export const E2E_WEB_SERVER_ENV: Record<string, string> = {
  HONE_NOTE_DRAFTS_STUDIO_IDS: E2E_NOTE_DRAFTS_STUDIO_ID,
  HONE_SMS_STUDIO_ALLOWLIST: E2E_SMS_STUDIO_IDS.join(","),
  HONE_RECEPTIONIST_DESK_ENABLED: "true",
  ...(process.env.HONE_CLIENT_PORTRAIT_ENABLED === "true" ? { HONE_CLIENT_PORTRAIT_ENABLED: "true" } : {}),
  HONE_E2E_FAKE_RESEND: "1",
  HONE_E2E_FAKE_RESEND_DEFAULT_MODE: "reject",
  HONE_E2E_FAKE_RESEND_LEDGER: resendLedgerPath(E2E_WORKTREE, E2E_APP_PORT),
  ...(process.env.HONE_E2E_FAKE_RESEND_MODE
    ? { HONE_E2E_FAKE_RESEND_MODE: process.env.HONE_E2E_FAKE_RESEND_MODE }
    : {}),
  ...(process.env.HONE_PERF_TIMING === "1" ? { HONE_PERF_TIMING: "1" } : {}),
  ...(process.env.HONE_DASHBOARD_DISMISSALS_ENABLED === "true" ? { HONE_DASHBOARD_DISMISSALS_ENABLED: "true" } : {}),
  ...(process.env.HONE_DASHBOARD_UNPAID_ENABLED === "true" ? { HONE_DASHBOARD_UNPAID_ENABLED: "true" } : {}),
  ...(process.env.HONE_SYNTHETIC_MACHINE_PROFILE === "1"
    ? { HONE_SYNTHETIC_MACHINE_PROFILE: "1" }
    : {}),
  HONE_E2E_ROUTE_FAULT: "1",
  HONE_E2E_SLOT_READ_FAULT: "1",
  NODE_OPTIONS: withTwilioEgressFake(withSentryEgressGuard(process.env.NODE_OPTIONS)),
  HONE_E2E_SENTRY_EGRESS_LOG: E2E_SENTRY_EGRESS_LOG,
  HONE_E2E_TWILIO_EGRESS_LOG: twilioEgressLogPath(E2E_WORKTREE, E2E_APP_PORT),
  PORT: String(E2E_APP_PORT),
  NEXT_PUBLIC_APP_ORIGIN: E2E_APP_ORIGIN,
  NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: LOCAL_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: LOCAL_SERVICE_ROLE_KEY,
  RESEND_API_KEY: "re_dummy_resend_key",
  NEW_CLIENT_WAITLIST_STUDIO_SLUGS: "e2e-waitlist-p0",
  NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS: "e2e-waitlist-p0",
  TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000",
  TWILIO_AUTH_TOKEN: "dummy-twilio-token",
  TWILIO_FROM_NUMBER: "+15555550100",
  ...SMS_HASH_TEST_ENV,
  STRIPE_SECRET_KEY: "sk_test_dummy",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_dummy",
  STRIPE_WEBHOOK_SECRET: "whsec_dummy",
  STRIPE_ALLOW_LIVE_MODE: "false",
  CRON_SECRET: "dummy-cron-secret",
  APPOINTMENT_SIGNING_SECRET: "dummy-appointment-signing-secret",
  INTAKE_SIGNING_SECRET: "dummy-intake-signing-secret",
  PORTAL_FINGERPRINT_SALT: "dummy-portal-fingerprint-salt-for-e2e",
  ADMIN_EMAILS: "e2e@harness.local,e2e-operator@harness.local",
};

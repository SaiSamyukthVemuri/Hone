import { concurrentWrites, disabledActions, readOnlyActions, successfulWrites } from "./action-fixtures";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as admin from "@/lib/supabase/admin-server";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { censusPaths } from "../../security/permission-census";
import { PATH_DECISIONS } from "../../security/permission-coverage.registry";
import { replayPair } from "../../helpers/replay";

// Baseline for every export, including read actions. Exercise retries during an
// outage separately from the seeded success-path tests. Never call a provider.
const id = "40e7327f-7dcd-47ea-be78-42a291d30ed2";
const email = "test@example.test";
const date = "2030-01-02";
const actor = {
  practitioner: { id, user_id: id, active: true, role: "owner", email },
  studio: { id, name: "Synthetic", timezone: "UTC", slug: "demo", onboarding_v2_enabled: true },
};
const methods: string[] = [];
const coverage = { beforeStorage: 0, readOnly: 0, mutationOrRpc: 0 };
const unavailable = { code: "57014", message: "Synthetic cancellation" };
const blocked = vi.fn(async () => { throw new Error("Unexpected network request"); });
const send = vi.fn();
const db = createClient("https://example.test", "synthetic", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async (_url, init) => {
    methods.push(init?.method ?? "GET");
    return Response.json(unavailable, { status: 400 });
  } },
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));

vi.mock("@/lib/supabase/queries", async load => ({
  ...await load<typeof import("@/lib/supabase/queries")>(),
  getCurrentPractitionerWithStudio: async () => actor,
  requirePractitionerWithStudio: async () => actor,
}));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: email, getResendTransport: () => ({ emails: { send } }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn(), getAll: () => [] }),
}));

beforeAll(() => {
  vi.spyOn(admin, "createAdminClient").mockReturnValue(db);
  vi.stubGlobal("fetch", blocked);
  for (const key of Object.keys(process.env)) {
    if (/^(STRIPE_|SUPABASE_|RESEND_|TWILIO_|GOOGLE_|UPSTASH_|NEXT_PUBLIC_SUPABASE)/.test(key)) vi.stubEnv(key, "");
  }
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  console.info("Action replay with simulated storage failure", coverage);
});

const fields = {
  id, submission_id: id, client_id: id, appointment_id: id, service_id: id, session_id: id,
  studio_id: id, message_id: id, practitioner_id: id, template_id: id, attempt_id: id,
  entry_id: id, invitation_id: id, note_id: id, tag_id: id, alert_id: id, block_id: id,
  name: "Test", title: "Test", subject: "Test", display_name: "Test", text: "Test", body: "Test",
  default_duration_minutes: "30", email, date, starts_on: date, ends_on: date, category: "other",
  start_local: "09:00", end_local: "10:00", amount: "20", reason: "Test", token: id, slug: "demo",
  item_description: "Test", date_purchased: date, date_prepared: date, disinfectant_name: "Test",
  exposed_person_full_name: "Test", incident_date: date, explained: "true",
};

function argumentsFor(parameters: readonly ts.ParameterDeclaration[]): unknown[] {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  const input = {
    id, studioId: id, clientId: id, sessionId: id, blockId: id, serviceId: id, imageId: id,
    practitionerId: id, appointmentId: id, machineId: id, deviceId: id, profileId: id,
    displayName: "Test", name: "Test", email, date, fromDate: date, toDate: date, localDate: date,
    localTime: "09:00", slug: "demo", token: id, step: 1, responses: {}, expectedRevision: 0,
    submissionId: id, practice_name: "Test", location: "", practice_type: "", practitioner_count: "", current_tool: "", notes: "",
    idempotencyKey: id, groups: [], channels: [], drafts: [], practitionerIds: [id], query: "Test",
    reason: "Remove duplicate", note: "Test", move: "up", expectedPosition: 1, key: {}, fields: {}, started: {}, details: { title: "Test" }, windowDays: 7,
  };
  return parameters.map(param => {
    const key = param.name.getText();
    if (key.startsWith("_prev")) return null;
    if (key === "email") return email;
    if (key === "operation") return "save";
    if (param.type?.getText() === "FormData") return fd;
    if (param.type?.kind === ts.SyntaxKind.NumberKeyword) return 0;
    if (param.type?.kind === ts.SyntaxKind.StringKeyword) return id;
    return input;
  });
}

const actions = Object.entries(PATH_DECISIONS)
  .filter(([file]) => !file.endsWith("/route.ts"))
  .flatMap(([file, entries]) => {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const declarations = source.statements.filter(ts.isFunctionDeclaration);
    return Object.keys(entries).map(name => {
      const declaration = declarations.find(node => node.name?.text === name);
      if (!declaration) throw new Error(`Missing replay fixture for ${file}#${name}`);
      return { file, name, parameters: declaration.parameters };
    });
  });

it.each(actions)("$name behaves consistently on concurrent retry with unavailable storage", async ({ file, name, parameters }) => {
  const exports = await import(/* @vite-ignore */ `../../../${file}`);
  const action = exports[name];
  expect(action).toBeTypeOf("function");
  methods.length = 0;
  const [a, b] = await replayPair(async () => {
    const args = argumentsFor(parameters);
    const started = Date.now();
    try {
      return { started, result: await action(...args) };
    } catch (error) {
      if (!(error instanceof Error) || error instanceof TypeError || error instanceof ReferenceError) throw error;
      if (!/^(NEXT_REDIRECT|NEXT_HTTP_ERROR_FALLBACK|Failed to .*: 57014|Treatment session not found|Could not .*Please try again|Not authorized|Unauthorized|No Stripe account yet|Stripe could not complete|You cannot remove yourself|Invalid modality|Area is required|Choose between 1 and 25 people)/.test(error.message)) throw error;
      return { started, thrown: error.message };
    }
  });
  expect(a).toEqual(b);
  if (methods.some(method => /^(POST|PATCH|DELETE|PUT)$/.test(method))) coverage.mutationOrRpc++;
  else if (methods.length) coverage.readOnly++;
  else coverage.beforeStorage++;
  expect(send).not.toHaveBeenCalled();
  expect(blocked).not.toHaveBeenCalled();
});

const routeSuites: Record<string, string[]> = {
  "app/replay/additional-routes": [
    "api/cron/books-stripe-fees", "api/cron/drain-profile-photo-deletions", "api/cron/subscription-changes",
    "api/cron/subscription-compare", "api/cron/subscription-emails", "api/cron/subscription-retention", "(auth)/open-studio",
  ],
  "lib/subscriptions/taxed-invoice-webhook": ["api/billing/webhook"],
  "app/api/cron/job-replay": [
    "api/cron/calendar-reconcile", "api/cron/calendar-sync", "api/cron/lead-alerts",
    "api/cron/materialize-recurring-breaks", "api/cron/no-show-check", "api/cron/sweep-note-drafts",
    "api/cron/waitlist-invitation-batches",
  ],
  "app/api/cron/reminder-email-claim": ["api/cron/appointment-reminders"],
  "app/api/cron/stuck-fee-replay": ["api/cron/stuck-fee-sweep"],
  "lib/waitlist/decline-owner-email": ["api/cron/waitlist-decline-owner-email"],
  "app/auth-callback-redirect": ["(auth)/auth/callback"],
  "app/clients/treatment-image-signed-url-route": ["api/clients/[clientId]/images/[imageId]/signed-url"],
  "app/settings/google-calendar-callback-replay": ["api/google-calendar/e2e/authorize", "api/google-calendar/oauth/callback"],
  "app/stripe/webhook-platform": ["api/stripe/webhook", "api/stripe/webhook-us"],
  "app/api/twilio-inbound-prospect-stop": ["api/twilio/inbound-sms"],
  "app/api/twilio-message-status": ["api/twilio/message-status"],
  "lib/observability/egress-proxy": ["ingest/[...path]", "monitoring"],
};

it("requires a replay suite or an explicit read-only decision for each HTTP handler and discovers every action", () => {
  const handlers = [
    "(app)/dashboard/prep-memory", "(app)/financials/analytics/clients/export.csv",
    "(app)/financials/analytics/export.csv", "(app)/financials/statements/[clientId]/export.csv",
    "api/admin/runtime", "api/calendar/change-fingerprint", "api/notifications/summary",
    "(app)/clients/[id]/receipts/[attemptId]/download", "(app)/clients/[id]/receipts/recorded/[source]/[paymentId]/download",
    "(app)/financials/analytics/sources/export.csv", "(app)/financials/books/export.zip", "(app)/financials/statement/export.csv",
    "admin/studios/[id]/support/[session]/state", "api/getting-started/status", "api/notifications/recent",
    "api/sounds/treating", "portal/documents/[kind]/[id]", "portal/profile-photo",
    "calendar-feed/[token]", "ingest/[...path]",
  ].map(path => `app/${path}/route.ts#GET`);
  handlers.push("app/(app)/clients/[id]/receipts/download/route.ts#POST");
  handlers.push("app/ingest/[...path]/route.ts#HEAD");
  for (const [suite, paths] of Object.entries(routeSuites)) {
    const source = readFileSync(`tests/${suite}.test.ts`, "utf8");
    expect(source, suite).toContain("replayPair(");
    for (const path of paths) {
      expect(source, suite).toContain(`@/app/${path}/route`);
      const method = /^(api\/(stripe|twilio|billing)\/|ingest\/|monitoring$)/.test(path) ? "POST" : "GET";
      handlers.push(`app/${path}/route.ts#${method}`);
    }
  }
  const covered = [...handlers, ...actions.map(({ file, name }) => `${file}#${name}`)];
  expect(censusPaths(process.cwd()).map(entry => entry.id).sort()).toEqual(covered.sort());
}, 60_000);

it("classifies every action exactly once and keeps each write tied to a positive fixture", () => {
  const classified: string[] = [...readOnlyActions, ...disabledActions];
  for (const suites of [concurrentWrites, successfulWrites]) {
    for (const [suite, names] of Object.entries(suites)) {
      const fixture = readFileSync(`tests/${suite}.test.ts`, "utf8");
      if (suites === concurrentWrites) expect(fixture, suite).toContain("replayPair(");
      for (const name of names) {
        classified.push(name);
        // The assisted intake action delegates creation to the standard writer.
        const entry = name === "requestIntakeUpdateAction" ? "startAssistedIntakeAction" : name;
        expect(fixture, suite).toContain(entry);
      }
    }
  }
  expect(new Set(classified).size).toEqual(classified.length);
  expect(classified.sort()).toEqual(actions.map(action => action.name).sort());
});

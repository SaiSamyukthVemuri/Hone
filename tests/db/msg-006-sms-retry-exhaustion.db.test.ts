import { createRequire } from "node:module";
import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery, closePool, seedStudio } from "@/tests/db/helpers/harness";
import { ACCEPTED_PLAN_SQL } from "@/tests/fixtures/shared-texting-sql";
import { CA_SUB_TOKEN, HONE_ENV } from "@/tests/fixtures/twilio-accounts";

vi.unmock("@/lib/sms/sender-account-read");
vi.unmock("@/lib/sms/texting-limits");

type Route = "dedicated" | "shared" | "unowned";
const accounts = new Map<string, string>();
const listed = new Set<string>();
const shared = "+16045550164";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const ROOT = process.cwd();
const FAKE = path.join(ROOT, "e2e", "helpers", "twilio-egress-fake.cjs");
const BACKSTOP = path.join(ROOT, "tests", "fixtures", "twilio-socket-backstop.cjs");
const REFUSED_PHONE = "+16045550142";
const AMBIGUOUS_PHONE = "+16045550153";
const STUDIO_NAME = "Quartermain Lashworks";
const CLIENT_NAME = "Zelda Quartermain";
type Fake = Record<symbol, { active?: boolean } | undefined>;
let logDir = "";
let logFile = "";
let send24h: typeof import("@/lib/sms/send-appointment").send24hReminderSmsToClient;
const admin = () => createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const hits = () =>
  (globalThis as Record<symbol, string[] | undefined>)[Symbol.for("hone.test.twilioBackstopHits")] ?? [];
const fakeRecords = (): Array<Record<string, unknown>> =>
  (existsSync(logFile) ? readFileSync(logFile, "utf8") : "")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((r) => r.kind !== "stop_read"); // the question for an earlier STOP is not a text
beforeAll(async () => {
  for (const name of ["VERCEL", "VERCEL_ENV", "AWS_REGION", "AWS_EXECUTION_ENV", "KUBERNETES_SERVICE_HOST", "TWILIO_MESSAGING_SERVICE_SID"]) {
    vi.stubEnv(name, "");
  }
  logDir = mkdtempSync(path.join(os.tmpdir(), "msg-006-exhaustion-"));
  logFile = path.join(logDir, "twilio.jsonl");
  vi.stubEnv("HONE_E2E_TWILIO_EGRESS_LOG", logFile);
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC00000000000000000000000000000000");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "dummy-twilio-token");
  vi.stubEnv("TWILIO_FROM_NUMBER", shared);
  vi.stubEnv("HONE_SMS_SHARED_SENDER_COUNTRIES", "CA");
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "");
  // Use stored sender ownership and the real budget and STOP checks. Only the provider is simulated.
  for (const [k,v] of Object.entries(HONE_ENV)) vi.stubEnv(k,v);
  vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
  const { subaccountKey } = await import("@/lib/sms/subaccount-key");
  vi.mocked(subaccountKey).mockImplementation(async account => {
    const studioId = accounts.get(account);
    if (!studioId) return { ok: false, reason: "unknown" } as const;
    return { ok: true, justRead: true, state: "active", studioId, authToken: CA_SUB_TOKEN } as const;
  });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
  vi.stubEnv("OPS_ALERT_EMAILS", "");
  const load = createRequire(__filename);
  load(BACKSTOP);
  load(FAKE);
  expect((globalThis as Fake)[Symbol.for("hone.e2e.twilioEgressFake")]?.active).toBe(true);
  ({ send24hReminderSmsToClient: send24h } = await import("@/lib/sms/send-appointment"));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (logDir) rmSync(logDir, { recursive: true, force: true });
  await closePool();
});
type Fixture = { studioId: string; clientId: string; appointmentId: string; phone: string; window: { startIso: string; endIso: string } };
async function seedUnownedSender(studioId: string, practitionerId: string) {
  const hex = () => randomBytes(16).toString("hex");
  const number = `+1647555${String(randomInt(0, 10_000)).padStart(4, "0")}`;
  const serviceSid = `MG${hex()}`;
  const sender = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1,'twilio','active','CA',$2,$2,$3,$4,$5,now(),$6,1,now(),now())
     returning id`,
    [studioId, number, `PN${hex()}`, serviceSid, `hone-sms-${hex()}`, practitionerId],
  );
  await adminQuery(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1,$2,$3,$4,$5,'verified','evidence',now(),now())`,
    [studioId, sender.rows[0].id, number, serviceSid, `QE${hex()}`],
  );
}
async function seedDedicatedSender(studioId: string, userId: string) {
  const sid = (prefix: string) => prefix + randomBytes(16).toString("hex");
  const account = sid("AC");
  const service = sid("MG");
  const number = `+141655501${String(60 + accounts.size)}`;
  accounts.set(account, studioId);
  await adminQuery("insert into public.studio_twilio_accounts(studio_id,account_sid,state) values ($1,$2,'active')", [studioId, account]);
  const claim = (await adminQuery("select * from public.claim_studio_sms_provisioning($1,$2,'CA','416',$3)",
    [studioId, userId, number])).rows[0]!;
  expect(claim.result).toBe("claimed");
  expect((await adminQuery("select public.finalize_studio_sms_provisioning($1,$2,$3,$4,$5,$6,true) as result",
    [studioId,claim.claim_key,claim.lease_generation,number,sid("PN"),service])).rows).toEqual([{ result: "activated" }]);
  await adminQuery(`insert into public.studio_sms_sender_campaign_bindings
    (studio_id,sender_id,phone_number,messaging_service_sid,campaign_sid,campaign_status,context,checked_at,verified_at)
    values ($1,$2,$3,$4,$5,'verified','evidence',now(),now())`,[studioId,claim.sender_id,number,service,sid("QE")]);
  // Constraint: a dedicated Canadian sender needs both verified ownership and a current plan.
  const resolved = async () => (await adminQuery("select * from public.resolve_approved_studio_sms_sender($1)", [studioId])).rows;
  expect(await resolved()).toEqual([]);
  await adminQuery(ACCEPTED_PLAN_SQL, [studioId]);
  expect(await resolved()).toEqual([{ phone_number: number, messaging_service_sid: service }]);
  return { ok: true, source: "studio", account: { owner: "hone", accountSid: account }, senderE164: number };
}

async function fixture(label: string, phone: string, route: Route): Promise<Fixture> {
  const s = await seedStudio(`msg006-${label}`);
  await adminQuery(
    `update public.studios set name = $2, timezone='UTC', send_24h_sms_reminders = true where id = $1`,
    [s.studioId, STUDIO_NAME],
  );
  await adminQuery(
    `update public.clients set name = $2, phone = $3, sms_consent_at = now() where id = $1`,
    [s.clientId, CLIENT_NAME, phone],
  );
  await adminQuery(
    `select public.record_sms_consent($1, $2, public.sms_normalized_phone($3), '{appointment_confirmations,appointment_reminders}', 'Text me appointment confirmations and reminders.', 'appointment_sms_consent_v3', 'public_booking')`,
    [s.studioId, s.clientId, phone],
  );
  const { resolveStudioSmsSender } = await import("@/lib/sms/studio-sender");
  if (route === "dedicated") {
    const expected = await seedDedicatedSender(s.studioId, s.userId);
    expect(await resolveStudioSmsSender(admin(), s.studioId)).toMatchObject(expected);
  } else {
    listed.add(s.studioId);
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", [...listed].join(","));
    if (route === "unowned") {
      await seedUnownedSender(s.studioId, s.practitionerId);
      expect(await resolveStudioSmsSender(admin(), s.studioId)).toMatchObject({ ok: false });
    } else {
      expect(await resolveStudioSmsSender(admin(), s.studioId)).toMatchObject({
        ok: true, source: "shared", account: { owner: "legacy" }, senderE164: shared,
      });
    }
  }
  const starts = new Date(Date.now() + 24 * 3_600_000);
  const ends = new Date(starts.getTime() + 3_600_000);
  const appt = await adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes,
        buffer_minutes_snapshot, blocked_ends_at, status)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, 60, 0, $5, 'confirmed') returning id`,
    [s.studioId, s.clientId, s.practitionerId, starts.toISOString(), ends.toISOString()],
  );
  return {
    studioId: s.studioId,
    appointmentId: appt.rows[0].id as string,
    clientId: s.clientId,
    phone,
    window: {
      startIso: new Date(starts.getTime() - 3_600_000).toISOString(),
      endIso: new Date(starts.getTime() + 3_600_000).toISOString(),
    },
  };
}
function sendOnce(f: Fixture) {
  return send24h({
    admin: admin(),
    appointmentId: f.appointmentId,
    clientId: f.clientId,
    window: f.window,
    timezone: "UTC",
    studio: {
      id: f.studioId,
      name: STUDIO_NAME,
      send_confirmation_sms: true,
      send_24h_sms_reminders: true,
      send_2h_sms_reminders: false,
    },
    client: { phone: f.phone, sms_consent_at: new Date().toISOString(), sms_opted_out_at: null },
    manageUrlFor: () => null,
    intakeUrl: null,
  });
}
const alertsFor = async (studioId: string) =>
  (await adminQuery(`select * from public.ops_alerts where event = 'sms_send_failed' and safe_details->>'studio_id' = $1 order by created_at`, [studioId])).rows;
const memberVisibleAlertsFor = async (studioId: string) =>
  (await adminQuery(`select id from public.ops_alerts where studio_id = $1 and event = 'sms_send_failed'`, [studioId])).rows;
async function waitForAlerts(studioId: string, count: number, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const rows = await alertsFor(studioId);
    if (rows.length >= count || Date.now() > deadline) return rows;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const settle = () => new Promise((r) => setTimeout(r, 750));
const appointmentRow = async (id: string) =>
  (await adminQuery(
    `select sms_reminder_24h_send_attempts as attempts, sms_reminder_24h_sent_at as sent_at, sms_reminder_24h_claimed_at as claimed_at
       from public.appointments where id = $1`,
    [id],
  )).rows[0];
const ledgerStatuses = async (appointmentId: string) =>
  (await adminQuery(
    `select status from public.sms_outbound_messages where appointment_id = $1 and purpose = 'appointment_reminder_24h' order by created_at`,
    [appointmentId],
  )).rows.map((r) => r.status as string);
it("denies a sender with no stored owner even when this studio is listed for shared texting", async () => {
  const before = fakeRecords().length;
  const f = await fixture("unowned", REFUSED_PHONE, "unowned");
  expect(await sendOnce(f)).toMatchObject({ ok: false });
  expect(fakeRecords()).toHaveLength(before);
  expect((await appointmentRow(f.appointmentId)).sent_at).toBeNull();
  expect(await ledgerStatuses(f.appointmentId)).toEqual([]);
  expect(hits()).toEqual([]);
});

const routes = ["dedicated", "shared"] as const;
describe.each(routes)("MSG-006: exhausted SMS retries (%s, pre-connection refusal, the default fake mode)", route => {
  it("retries twice silently, alerts once at the cap with the failure CLASS and no PII, and records a terminal state", async () => {
    const f = await fixture("exhaust", REFUSED_PHONE, route);
    const before = fakeRecords().length;
    for (const n of [1, 2]) {
      const r = await sendOnce(f);
      expect(r, `attempt ${n}`).toMatchObject({ ok: false, error: "twilio_unreachable", retryable: true });
      expect((await appointmentRow(f.appointmentId)).attempts).toBe(n);
    }
    await settle();
    expect(await alertsFor(f.studioId), "no alert before the cap").toEqual([]);
    const third = await sendOnce(f);
    expect(third).toMatchObject({ ok: false, error: "twilio_unreachable", retryable: true });
    const alerts = await waitForAlerts(f.studioId, 1);
    await settle();
    const all = await alertsFor(f.studioId);
    expect(all, "exactly one alert, at the cap").toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      severity: "warning",
      event: "sms_send_failed",
      studio_id: null,
      client_id: null,
      appointment_id: f.appointmentId,
      route: "lib/sms/send-appointment",
    });
    expect(alerts[0].safe_details).toMatchObject({ studio_id: f.studioId });
    expect(await memberVisibleAlertsFor(f.studioId), "no member-readable (studio_id set) copy of the alert").toEqual([]);
    expect(alerts[0].safe_details).toMatchObject({
      sms_type: "reminder_24h",
      attempt_number: 3,
      retryable: true,
      provider_error: "twilio_unreachable",
    });
    expect(alerts[0].message).toContain("gave up after 3 attempts");
    const blob = JSON.stringify(alerts[0]).toLowerCase();
    for (const secret of [
      "6045550142",
      "604 555",
      "(604)",
      CLIENT_NAME.toLowerCase(),
      "zelda",
      STUDIO_NAME.toLowerCase(),
      "quartermain",
      "reminder:",
      "your appointment",
    ]) {
      expect(blob, `the alert carries ${secret}`).not.toContain(secret);
    }
    const row = await appointmentRow(f.appointmentId);
    expect(row.attempts).toBe(3);
    expect(row.sent_at).toBeNull();
    expect(row.claimed_at).toBeNull();
    expect(await ledgerStatuses(f.appointmentId)).toEqual(["refused", "refused", "refused"]);
    const recordsAfterThree = fakeRecords().length;
    const fourth = await sendOnce(f);
    expect(fourth).toMatchObject({ ok: false, skipped: true, reason: "not_claimed" });
    expect(fakeRecords().length).toBe(recordsAfterThree);
    expect((await appointmentRow(f.appointmentId)).attempts).toBe(3);
    const seen = fakeRecords().slice(before);
    expect(seen).toHaveLength(3);
    for (const rec of seen) {
      expect(rec).toMatchObject({ kind: "message", via: "fetch", host: "api.twilio.com", mode: "refuse", toLast4: "0142" });
    }
    const seenBlob = JSON.stringify(seen).toLowerCase();
    expect(seenBlob).not.toContain("6045550142");
    expect(seenBlob).not.toContain("quartermain");
    expect(hits()).toEqual([]);
  }, 90_000);
  it("a different studio's alerts are untouched (the alert is scoped to the studio that exhausted)", async () => {
    const a = await fixture("scope-a", REFUSED_PHONE, route);
    const b = await fixture("scope-b", REFUSED_PHONE, route);
    for (let i = 0; i < 3; i += 1) await sendOnce(a);
    await waitForAlerts(a.studioId, 1);
    await settle();
    expect(await alertsFor(a.studioId)).toHaveLength(1);
    expect(await alertsFor(b.studioId)).toEqual([]);
  }, 90_000);
});
describe.each(routes)("MSG-006 control: an ambiguous 503 is recorded as sent and never retried (%s)", route => {
  it("is ledgered `unknown`, marked sent, alerts on the FIRST attempt, and a second try never reaches the provider", async () => {
    const f = await fixture("ambiguous", AMBIGUOUS_PHONE, route);
    const before = fakeRecords().length;
    const first = await sendOnce(f);
    expect(first).toMatchObject({ ok: false, possiblySent: true, retryable: false });
    const alerts = await waitForAlerts(f.studioId, 1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].safe_details).toMatchObject({
      sms_type: "reminder_24h",
      retryable: false,
    });
    expect(String((alerts[0].safe_details as Record<string, unknown>).provider_error)).toMatch(/:outcome_unknown$/);
    expect(JSON.stringify(alerts[0]).toLowerCase()).not.toContain("6045550153");
    const row = await appointmentRow(f.appointmentId);
    expect(row.sent_at).not.toBeNull();
    expect(row.claimed_at).toBeNull();
    expect(await ledgerStatuses(f.appointmentId)).toEqual(["unknown"]);
    const second = await sendOnce(f);
    expect(second).toMatchObject({ ok: false, skipped: true, reason: "not_claimed" });
    const seen = fakeRecords().slice(before);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ mode: "ambiguous_503", toLast4: "0153" });
    expect(hits()).toEqual([]);
  }, 90_000);
});

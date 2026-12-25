import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// These tests prove the shared way for the day a shared number takes further studios; today it takes none.
vi.mock("@/lib/sms/shared-number-account", async (load) => ({ ...(await load<object>()), sharedNumberTakesStudios: () => true }));
vi.unmock("@/lib/sms/studio-country");
vi.unmock("@/lib/sms/studio-allowlist");
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { stopBlocks } from "@/lib/sms/consent-ledger";
import { readSmsPermissionFacts } from "@/lib/sms/consent-ledger-store";
import { simulateTexts, simulatedMessageSid, type SimulatedCarrier } from "@/lib/sms/kappa-simulation";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { decideSharedNumberRequest, readSharedNumberRequest, requestSharedNumber } from "@/lib/sms/shared-number-setup";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const KAPPA_FROM = "+14165550100";
const tail = () => String(Math.floor(Math.random() * 1e4)).padStart(4, "0");
const CA_PHONE = `+1416555${tail()}`;
const US_PHONE = `+1212555${tail()}`;
const ON = { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith(E2E_SUPABASE_URL)) throw new Error(`unexpected request to ${url}`);
  return realFetch(input, init);
});
const realFetch = globalThis.fetch;

let A: SeededStudio;
let B: SeededStudio;

async function approve(s: SeededStudio) {
  const asked = await requestSharedNumber(admin, {
    studioId: s.studioId, ownerUserId: s.userId, displayName: "Maple Studio", helpContact: "help@example.test", acceptedSharedNumber: true, acceptedClientsOptIn: true,
  });
  expect(asked).toBe("requested");
  expect(await resolveStudioSmsSender(admin, s.studioId)).toEqual({ ok: false, reason: "no_active_sender" });
  const { requestId } = await readSharedNumberRequest(admin, s.studioId);
  expect(await decideSharedNumberRequest(admin, { requestId: requestId!, decision: "approved", decidedBy: "synthetic-kappa-simulator" })).toBe("approved");
}

async function visit(s: SeededStudio, phone: string) {
  const clientId = randomUUID();
  const appointmentId = randomUUID();
  const national = phone.slice(2);
  await adminQuery(`insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source) values ($1, $2, 'Journey client', $3, now(), 'public_booking')`, [
    clientId, s.studioId, `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`,
  ]);
  await adminQuery(
    `select public.record_sms_consent($1, $2, $3, '{appointment_confirmations,appointment_reminders}'::public.sms_consent_purpose[], $4, 'appointment_sms_consent_v3', 'public_booking')`,
    [s.studioId, clientId, phone, "Text me appointment confirmations and reminders."],
  );
  const hours = 48 + Math.floor(Math.random() * 5000);
  await adminQuery(
    `insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
     values ($1, $2, $3, $4, now() + make_interval(hours => $5), now() + make_interval(hours => $5, mins => 30), 30, 'confirmed')`,
    [appointmentId, s.studioId, s.practitionerId, clientId, hours],
  );
  const client = (await admin.from("clients").select("id, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source").eq("id", clientId).single()).data!;
  return (carrier: SimulatedCarrier = "accepts") =>
    simulateTexts(carrier, () =>
      sendBookingConfirmationSmsToClient({
        admin, appointmentId, timezone: "America/Toronto", studio: { id: s.studioId, name: "Maple Studio", ...ON } as never, client: client as never,
        intakeUrl: null, startsAt: new Date(Date.now() + hours * 3_600_000), manageUrl: null,
      }),
    );
}

beforeAll(async () => {
  A = await seedStudio("kappa-shared-a");
  B = await seedStudio("kappa-shared-b");
});
beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  vi.stubEnv("TWILIO_FROM_NUMBER", "");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://hone.example.test");
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "");
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
afterAll(async () => { await closePool(); });

describe("synthetic Kappa: two approved studios on the shared number, with only the carrier simulated", () => {
  it("request, approval, a failed send, its retry, the duplicate, a US phone, and one STOP for both studios", async () => {
    await approve(A);
    await approve(B);

    const atA = await visit(A, CA_PHONE);
    const failed = await atA("unreachable");
    expect(failed).toMatchObject({ outcome: { ok: false, error: "twilio_unreachable" }, texts: [] });
    const sent = await atA();
    expect(sent.outcome.ok).toBe(true);
    expect(sent.texts).toEqual([expect.objectContaining({ to: CA_PHONE, from: KAPPA_FROM, body: expect.stringContaining("Maple Studio"), ledgerId: expect.any(String) })]);
    const again = await atA();
    expect(again).toMatchObject({ outcome: { ok: false, skipped: true, reason: "not_claimed" }, texts: [] });

    const american = await (await visit(A, US_PHONE))();
    expect(american).toMatchObject({ outcome: { ok: false, skipped: true, reason: "outside_sender_scope" }, texts: [] });

    const stop = await adminQuery(`select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => 'stop', p_message_sid => $3) as r`, [KAPPA_FROM, CA_PHONE, simulatedMessageSid()]);
    expect(stop.rows[0]!.r).toBe("recorded");
    const atB = await (await visit(B, CA_PHONE))();
    expect(atB.texts).toEqual([]);
    expect(atB.outcome).toMatchObject({ ok: false, skipped: true, reason: "stopped" });
  });

  it("a STOP on a dedicated number leaves the shared number alone", async () => {
    const phone = `+1416555${tail()}`;
    await visit(B, phone);
    const own = "+18445550142";
    await adminQuery(`select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => 'stop', p_message_sid => $3)`, [own, phone, simulatedMessageSid()]);
    const facts = await readSmsPermissionFacts(admin, B.studioId, phone);
    if (!facts.ok) throw new Error("facts unreadable");
    expect(stopBlocks(facts.facts.keywords, own)).toBe(true);
    expect(stopBlocks(facts.facts.keywords, KAPPA_FROM)).toBe(false);
  });

  it("without the flag the same approved studio has no number, and nothing can be simulated", async () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(await resolveStudioSmsSender(admin, A.studioId)).toEqual({ ok: false, reason: "no_active_sender" });
    await expect(simulateTexts("accepts", async () => null)).rejects.toThrow(/synthetic Kappa only/);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pickerSelect, type PickerContext } from "@/lib/sms/sender-picker";
import { checkOwnerTestVerification, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { InMemoryProvisioningStore } from "./helpers/in-memory-provisioning-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
const APPROVING_VERIFY = { start: async () => "started" as const, check: async () => "approved" as const };
// Constraint: the Canadian local way is closed in the app; this file opens it to keep its rules proved until it is offered.
vi.mock("@/lib/sms/own-number-countries", () => ({ ownNumberPath: () => null }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
const STUDIO = "66666666-6666-4666-8666-666666666666";
const OWNER = "user-owner-a";
const CHOSEN = "+14165550123";
const OTHER_STUDIO_NUMBER = "+16045550999";
const SID = `SM${"0f".repeat(16)}`;
const BOTH = ["appointment_confirmations", "appointment_reminders"];
let provider: FakeSmsProvisioningProvider;
let store: InMemoryProvisioningStore;
let fetchMock: ReturnType<typeof vi.fn>;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["VERCEL_ENV", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID", "HONE_SMS_STUDIO_ALLOWLIST"];
const ctx = (): PickerContext => ({
  actor: { role: "owner", userId: OWNER, studioId: STUDIO, studioCreatedAt: "2026-12-23T00:00:00Z", studioName: "Maple" },
  env: PICKER_ENV,
  provider,
  store,
  consents: new InMemoryOwnerConsentRecorder(),
  testVerifications: verifications,
  confirmedCountry: "CA" as const,
  holdsClaim: store.rows.some((r) => r.status !== "released"),
  rateLimit: async () => ({ allowed: true as const }),
  planForPurchase: async () => "ok" as const,
});
const PICKER_ENV = {
  TWILIO_WEBHOOK_BASE_URL: "https://twin.example.test",
  HONE_SMS_PROVISIONING_FAKE: "allow",
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
const verifications = new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]);
async function verified(phone = "+14165559999"): Promise<string> {
  verifications.advance(3601);
  const started = await startOwnerTestVerification({ store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: PICKER_ENV, studioId: STUDIO, ownerUserId: OWNER, phone });
  if (!started.ok) throw new Error(started.reason);
  await checkOwnerTestVerification({ store: verifications, env: PICKER_ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId: started.verificationId, phone, code: "123456", provider: APPROVING_VERIFY });
  return started.verificationId;
}
function approvedRows(bindingVerified: boolean, extra: unknown[] = []) {
  const row = store.live(STUDIO);
  if (!row || row.status !== "active" || !bindingVerified) return extra;
  return [{ messaging_service_sid: row.messagingServiceSid, phone_number: row.phoneNumber }, ...extra];
}
function emptyRows() {
  const q = {
    not: () => q,
    gt: () => q,
    order: () => q,
    limit: () => Promise.resolve({ data: [], error: null }),
    select: () => q,
  };
  return q;
}
function admin(senderRows: unknown[], keywords: Array<Record<string, string | null>> = []) {
  return {
    from: () => emptyRows(),
    rpc(fn: string) {
      if (fn === "waitlist_prospect_suppression_candidates") return emptyRows();
      if (fn === "resolve_approved_studio_sms_sender") return Promise.resolve({ data: senderRows, error: null });
      if (fn === "sms_client_consent_version") return Promise.resolve({ data: "appointment_sms_consent_v2", error: null });
      if (fn === "sms_send_permission_facts") {
        return Promise.resolve({ data: { phone: "+16475550123", purposes: BOTH, unworded_consent: false, keywords }, error: null });
      }
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      if (fn === "sms_legacy_stop_sender") return Promise.resolve({ data: { sender: null }, error: null });
      if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null });
      if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: false, error: null });
      return Promise.resolve({ data: fn !== "sms_destination_blocked", error: null });
    },
  } as unknown as SupabaseClient;
}
const send = (client: SupabaseClient) =>
  sendBookingConfirmationSmsToClient({
    admin: client,
    appointmentId: "a",
    startsAt: new Date("2026-12-09T15:00:00Z"),
    timezone: "America/New_York",
    studio: { id: STUDIO, name: "Maple", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
    client: { phone: "+16475550123", sms_consent_at: "2026-12-01T00:00:00Z", sms_opted_out_at: null },
    intakeUrl: null,
    manageUrl: null,
  } as never);
const sentForm = () => new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body));
beforeEach(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.VERCEL_ENV = "production";
  process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
  process.env.SMS_PHONE_HASH_ACTIVE_KEY = "k1";
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  delete process.env.HONE_SMS_STUDIO_ALLOWLIST;
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: SID }), { status: 201 })));
  vi.stubGlobal("fetch", withNoProviderStop(fetchMock as never));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  provider = new FakeSmsProvisioningProvider();
  store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
  const out = await pickerSelect(ctx(), {
    country: "CA",
    areaCode: "416",
    phoneNumber: CHOSEN,
    testDestination: "+14165559999",
    testVerificationId: await verified(),
    identity: { displayName: "Maple", helpContact: "help@maple.example", confirmed: true },
    consent: { testText: true, clientsOptIn: true },
  });
  expect(out).toMatchObject({ ok: true, result: "activated", phoneNumber: CHOSEN });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
describe("a picker-assigned sender, before and after approval", () => {
  it("active but not yet campaign-verified, studio not on a SET allowlist: no approved sender, nothing is sent", async () => {
    process.env.HONE_SMS_STUDIO_ALLOWLIST = "33333333-3333-4333-8333-333333333333";
    expect(await send(admin(approvedRows(false)))).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("active but not yet campaign-verified, allowlist unset: fails closed, nothing is sent", async () => {
    expect(await send(admin(approvedRows(false)))).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("active but not yet campaign-verified, studio listed: it keeps texting from the shared sender, never its unverified picked number", async () => {
    process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO;
    expect(await send(admin(approvedRows(false)))).toEqual({ ok: true, messageSid: SID });
    expect(sentForm().get("From")).toBe(process.env.TWILIO_FROM_NUMBER);
    expect(sentForm().get("From")).not.toBe(CHOSEN);
    expect(sentForm().get("MessagingServiceSid")).toBeNull();
  });
  it("once verified: the text leaves From the picked number, through the picked number's own Messaging Service", async () => {
    expect(await send(admin(approvedRows(true)))).toEqual({ ok: true, messageSid: SID });
    const row = store.live(STUDIO)!;
    expect(sentForm().get("From")).toBe(CHOSEN);
    expect(sentForm().get("MessagingServiceSid")).toBe(row.messagingServiceSid);
    expect(sentForm().get("From")).not.toBe(process.env.TWILIO_FROM_NUMBER);
  });
});
describe("STOP and START on the picked number", () => {
  it("a STOP to the picked number blocks the studio's next text", async () => {
    const out = await send(admin(approvedRows(true), [{ sender: CHOSEN, last_stop_at: "2026-12-02T00:00:00Z", last_start_at: null }]));
    expect(out).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a later START to the picked number lifts it", async () => {
    const out = await send(admin(approvedRows(true), [{ sender: CHOSEN, last_stop_at: "2026-12-02T00:00:00Z", last_start_at: "2026-12-03T00:00:00Z" }]));
    expect(out).toEqual({ ok: true, messageSid: SID });
    expect(sentForm().get("From")).toBe(CHOSEN);
  });
  it("owner decision, 11 Dec: a STOP on another studio's number does not block this studio's picked number (STOP is per number)", async () => {
    const out = await send(admin(approvedRows(true), [{ sender: OTHER_STUDIO_NUMBER, last_stop_at: "2026-12-02T00:00:00Z", last_start_at: null }]));
    expect(out).toEqual({ ok: true, messageSid: SID });
  });
  it("owner decision, 11 Dec: a STOP on the picked number blocks it until a later START to it; a START to the other number does not lift it", async () => {
    const stopHere = { sender: CHOSEN, last_stop_at: "2026-12-02T00:00:00Z", last_start_at: null };
    expect(await send(admin(approvedRows(true), [stopHere]))).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await send(admin(approvedRows(true), [{ ...stopHere, last_start_at: "2026-12-03T00:00:00Z" }]))).toEqual({ ok: true, messageSid: SID });
    fetchMock.mockClear();
    const startElsewhereOnly = { sender: OTHER_STUDIO_NUMBER, last_stop_at: null, last_start_at: "2026-12-03T00:00:00Z" };
    expect(await send(admin(approvedRows(true), [startElsewhereOnly, stopHere]))).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("one approved sender per studio", () => {
  it("a second number cannot be picked while the first is live", async () => {
    const again = await pickerSelect(ctx(), {
      country: "CA",
      areaCode: "416",
      phoneNumber: "+14165550456",
      testDestination: "+14165559999",
      testVerificationId: await verified(),
      identity: { displayName: "Maple", helpContact: "help@maple.example", confirmed: true },
      consent: { testText: true, clientsOptIn: true },
    });
    expect(again).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(store.live(STUDIO)!.phoneNumber).toBe(CHOSEN);
  });
  it("an ambiguous answer (two approved senders) sends nothing", async () => {
    const two = approvedRows(true, [{ messaging_service_sid: `MG${"8".repeat(32)}`, phone_number: "+14165550456" }]);
    expect(await send(admin(two))).toEqual({ ok: false, skipped: true, reason: "sender_read_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

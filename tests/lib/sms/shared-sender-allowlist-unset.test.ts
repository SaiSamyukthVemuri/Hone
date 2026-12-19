import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { send24hReminderSmsToClient } from "@/lib/sms/send-appointment";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import { sendWaitlistJoinAckSms } from "@/lib/waitlist/delivery/join-ack-sms";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
vi.unmock("@/lib/sms/studio-allowlist");
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));

// HON-93 (OPS, 12 Dec): #1998 is folded into #1997 and never deployed on its own. With HONE_SMS_STUDIO_ALLOWLIST unset, a studio
// that texts today from the shared sender (Willow's shape: no approved sender row of its own) must keep its reminders and waitlist
// texts on the fully applied stack, in both of production's shared-sender forms.
const STUDIO = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SHARED_FROM = "+15550001111";
const SERVICE = `MG${"5".repeat(32)}`;
const PHONE = "+16475550123";
const ROW = "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10";

function admin(): SupabaseClient {
  const none = pagedSource(() => []);
  const target = { phone: PHONE, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, mobile_verified_at: null };
  return {
    from: () => none.query(),
    rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "resolve_approved_studio_sms_sender") return Promise.resolve({ data: [], error: null });
      const permission = permissionRpc(fn, args);
      if (permission) return Promise.resolve(permission);
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: false, error: null });
      if (fn === "sms_legacy_stop_sender") return Promise.resolve({ data: { sender: null }, error: null });
      if (fn === "waitlist_prospect_suppression_candidates") return none.query();
      if (fn === "claim_reminder_sms_send") return Promise.resolve({ data: [{ result: "claimed", starts_at: "2026-10-09T17:00:00.000Z" }], error: null });
      if (fn === "begin_appointment_sms_message") return Promise.resolve({ data: ROW, error: null });
      if (fn === "claim_waitlist_invitation_sms") return Promise.resolve({ data: [{ result: "claimed", message_id: ROW, ...target, expires_at: "2026-10-09T17:00:00.000Z" }], error: null });
      if (fn === "claim_waitlist_join_ack_sms") return Promise.resolve({ data: [{ result: "claimed", message_id: ROW, ...target }], error: null });
      if (fn === "settle_sms_message") return Promise.resolve({ data: "settled", error: null });
      return Promise.resolve({ data: null, error: { code: "XX000", message: `unexpected ${fn}` } });
    },
  } as unknown as SupabaseClient;
}

const ENV_KEYS = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID", "TWILIO_WEBHOOK_BASE_URL", "HONE_SMS_STUDIO_ALLOWLIST", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.VERCEL_ENV = "production";
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = SHARED_FROM;
  process.env.TWILIO_WEBHOOK_BASE_URL = "https://hone.care";
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  delete process.env.HONE_SMS_STUDIO_ALLOWLIST;
  delete process.env.SMS_PHONE_HASH_KEYS;
  delete process.env.SMS_PHONE_HASH_ACTIVE_KEY;
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"0f".repeat(16)}` }), { status: 201 })));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const studio = { id: STUDIO, name: "Synthetic Studio", timezone: "America/Toronto", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
const client = { phone: PHONE, sms_consent_at: "2026-10-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null };
const sendAll = async (studioId: string) => {
  const s = { ...studio, id: studioId };
  const reminder = await send24hReminderSmsToClient({
    admin: admin(), appointmentId: "00000000-0000-4000-8000-000000000001",
    window: { startIso: "2026-10-09T00:00:00.000Z", endIso: "2026-10-10T00:00:00.000Z" }, timezone: "America/Toronto",
    studio: s as never, client: client as never, manageUrlFor: () => null,
  });
  const invitation = await sendWaitlistInvitationSms({
    admin: admin(), studio: s, invitationId: "inv-1", invitationUrl: "https://hone.care/invitation/x", sleep: () => Promise.resolve(), nowMs: Date.parse("2026-10-08T19:00:00.000Z"),
  });
  const joinAck = await sendWaitlistJoinAckSms({ admin: admin(), studio: s, entryId: "entry-1", sleep: () => Promise.resolve() });
  return { reminder, invitation, joinAck };
};
const forms = () => fetchMock.mock.calls.map((c) => new URLSearchParams(String((c[1] as RequestInit).body)));

describe("allowlist unset: a studio on the shared sender keeps texting (no strict-allowlist window)", () => {
  it("From form: the reminder, the waitlist invitation and the join text all leave from the shared number", async () => {
    const r = await sendAll(STUDIO);
    expect(r.reminder).toMatchObject({ ok: true });
    expect(r.invitation.state).toBe("accepted");
    expect(r.joinAck.state).toBe("accepted");
    expect(forms().map((f) => f.get("From"))).toEqual([SHARED_FROM, SHARED_FROM, SHARED_FROM]);
  });
  it("Messaging Service form: all three include the service and the registered From", async () => {
    process.env.TWILIO_MESSAGING_SERVICE_SID = SERVICE;
    const r = await sendAll(STUDIO);
    expect([r.reminder.ok, r.invitation.state, r.joinAck.state]).toEqual([true, "accepted", "accepted"]);
    expect(forms().map((f) => [f.get("MessagingServiceSid"), f.get("From")])).toEqual([
      [SERVICE, SHARED_FROM], [SERVICE, SHARED_FROM], [SERVICE, SHARED_FROM],
    ]);
  });
  it("control: the value OPS will set (this studio's id only) keeps this studio and silences another studio with no number of its own", async () => {
    process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO;
    const listed = await sendAll(STUDIO);
    expect([listed.reminder.ok, listed.invitation.state, listed.joinAck.state]).toEqual([true, "accepted", "accepted"]);
    fetchMock.mockClear();
    const other = await sendAll(OTHER);
    expect([other.reminder.ok, other.invitation.state, other.joinAck.state]).toEqual([false, "skipped", "skipped"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("control: a malformed value silences everyone", async () => {
    process.env.HONE_SMS_STUDIO_ALLOWLIST = `${STUDIO},`;
    const r = await sendAll(STUDIO);
    expect([r.reminder.ok, r.invitation.state, r.joinAck.state]).toEqual([false, "skipped", "skipped"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimRowV2 } from "@/tests/fixtures/reminder-claim-v2";
import { LEGACY, LEGACY_ENV } from "@/tests/fixtures/twilio-accounts";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";
import { send24hReminderSmsToClient, send2hReminderSmsToClient, sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { sendSmsSafely } from "@/lib/sms/twilio";

vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/texting-limits");
vi.unmock("@/lib/sms/studio-country");
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));

const studioId = "22222222-2222-4222-8222-222222222222";
const otherId = "11111111-1111-4111-8111-111111111111";
const appointmentId = "33333333-3333-4333-8333-333333333333";
const phone = "+14165550191";
const sender = "+14165550192";
const startsAt = "2026-10-09T17:00:00Z";
const open = [{ studio_id: studioId, decision: "open", reached: [] }];
const provider = vi.fn(async () => new Response(JSON.stringify({ sid: "SM" + "ab".repeat(16) }), { status: 201 }));
const facts = {
  phone, purposes: ["appointment_confirmations","appointment_reminders"], unworded_consent: false, keywords: [],
};
let answers: Record<string, unknown>;
let onReserve: () => void;
const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
  if (args?.p_studio_id && args.p_studio_id !== studioId) return { data: null, error: { code: "22023" } };
  const data = answers[fn];
  if (fn === "reserve_shared_texts") {
    await Promise.resolve();
    onReserve();
    answers.shared_texting_limit_state = [{ ...open[0], decision: "studio_day" }];
  }
  return data === undefined ? { data: null, error: { code: "57014" } } : { data, error: null };
});
const admin = {
  rpc,
  from: (table: string) => {
    const builder = {
      select: () => builder, eq: () => builder,
      maybeSingle: async () => ({ data: table === "studio_payment_jurisdictions" ? answers.country : null, error: null }),
    };
    return builder;
  },
} as unknown as SupabaseClient;
const calls = (fn: string) => rpc.mock.calls.filter(([name]) => name === fn);

beforeEach(() => {
  rpc.mockClear();
  provider.mockClear();
  vi.stubGlobal("fetch", provider);
  vi.spyOn(console,"log").mockImplementation(() => undefined);
  vi.spyOn(console,"error").mockImplementation(() => undefined);
  for (const [name,value] of Object.entries({
    ...LEGACY_ENV, ...SMS_HASH_TEST_ENV, HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "", TWILIO_FROM_NUMBER: sender,
    HONE_SMS_STUDIO_ALLOWLIST: otherId, HONE_SMS_SHARED_SENDER_COUNTRIES: "CA", TWILIO_MESSAGING_SERVICE_SID: "",
    VERCEL_ENV: "test", HONE_SMS_NON_PRODUCTION_SENDS: "allow",
  })) vi.stubEnv(name,value);
  onReserve = () => undefined;
  answers = {
    country: { payment_country: "CA", payment_currency: "cad" },
    resolve_approved_studio_sms_sender: [], shared_texting_state: [{ state: "on", by_itself: true }],
    studio_sms_pause_state: { paused: false }, studio_sms_shared_fallback_refused: false,
    sms_legacy_stop_sender: { sender }, shared_texting_limit_state: open, reserve_shared_texts: open,
    sms_send_permission_facts: facts, sms_client_consent_version: "appointment_sms_consent_v2",
    sms_destination_blocked: false, claim_sms_send: true, record_sms_result: true,
    begin_appointment_sms_message: otherId, note_sms_send_destination: true, settle_sms_message: "settled",
    claim_appointment_reminder_v2: [claimRowV2({ result: "claimed", starts_at: startsAt })],
    appointment_reminder_claim_is_current: true, begin_appointment_reminder_handoff: true,
    record_appointment_reminder_v2: "recorded",
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function dispatch(kind: "confirmation" | "reminder_24h" | "reminder_2h", afterBudget?: () => void) {
  let reads = 0;
  const input = {
    admin, appointmentId, timezone: "America/Toronto",
    studio: { id: studioId, name: "Synthetic", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
    client: { phone, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null },
    phoneSuppression: async () => {
      if (++reads === 2) afterBudget?.();
      return { ok: true as const, suppressed: false };
    },
  };
  if (kind === "confirmation") {
    return sendBookingConfirmationSmsToClient({ ...input, startsAt: new Date(startsAt), intakeUrl: null, manageUrl: null });
  }
  const send = kind === "reminder_24h" ? send24hReminderSmsToClient : send2hReminderSmsToClient;
  return send({
    ...input, clientId: otherId, manageUrlFor: () => null,
    window: { startIso: "2026-10-09T16:00:00Z", endIso: "2026-10-09T18:00:00Z" },
  });
}

describe("Canadian appointment texts at handoff", () => {
  it.each(["current","STOP","withdrawal","closed","unreadable","listed now","service changed","new attribution","fallback barred","jurisdiction","paused"] as const)(
    "uses the counted confirmation reservation exactly once when %s", async change => {
      onReserve = () => {
        if (change === "STOP") answers.sms_send_permission_facts = {
          ...facts, keywords: [{ sender, last_stop_at: "2026-10-09T16:00:00Z", last_start_at: null, stop_stands: true }],
        };
        if (change === "withdrawal") answers.sms_client_consent_version = "";
        if (change === "closed") answers.shared_texting_state = [{ state: "not_open", by_itself: true }];
        if (change === "paused") answers.studio_sms_pause_state = { paused: true };
        if (change === "unreadable") delete answers.shared_texting_state;
        if (change === "listed now") vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST",studioId);
        if (change === "service changed") vi.stubEnv("TWILIO_MESSAGING_SERVICE_SID","MG" + "a1".repeat(16));
        if (change === "new attribution") answers.sms_legacy_stop_sender = { sender: "+14165550193" };
        if (change === "fallback barred") answers.studio_sms_shared_fallback_refused = true;
        if (change === "jurisdiction") answers.country = { payment_country: "US", payment_currency: "usd" };
      };
      const result = await dispatch("confirmation");
      expect(calls("reserve_shared_texts")).toHaveLength(1);
      expect(calls("shared_texting_limit_state")).toHaveLength(1);
      expect(calls("reserve_scoped_studio_texts")).toHaveLength(0);
      expect(provider).toHaveBeenCalledTimes(change === "current" ? 1 : 0);
      if (change === "current") expect(result.ok).toBe(true);
      else expect(result).toMatchObject({ ok: false, skipped: true, reason: change === "STOP" ? "stopped" :
        change === "unreadable" ? "sender_read_failed" : change === "withdrawal" ? "needs_fresh_consent" : "no_approved_sender" });
    });

  it.each(["confirmation","reminder_24h","reminder_2h"] as const)("preserves listed %s without metering, only while listed", async kind => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST",studioId);
    delete answers.shared_texting_state;
    expect(await dispatch(kind)).toMatchObject({ ok: true });
    expect(provider).toHaveBeenCalledOnce();
    expect(calls("shared_texting_state")).toHaveLength(0);
    expect(calls("reserve_shared_texts")).toHaveLength(0);
    if (kind !== "confirmation") {
      const digest = createHash("sha256").update(appointmentId + "\n" + sender).digest("hex");
      expect(calls("begin_appointment_reminder_handoff")[0][1]).toMatchObject({
        p_sender_digest: "listed:" + digest, p_shared_digest: digest, p_kind: kind,
      });
    }
  });

  it.each(["unset","malformed","counted"] as const)("never switches a listed confirmation route to %s", async change => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST",studioId);
    const result = await dispatch("confirmation", () => {
      vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST",change === "unset" ? "" : change === "malformed" ? "bad" : otherId);
    });
    expect(result).toMatchObject({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(calls("reserve_shared_texts")).toHaveLength(0);
    expect(provider).not.toHaveBeenCalled();
  });

  it("observes a STOP before a listed confirmation even when there is no quota to reserve", async () => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST",studioId);
    const result = await dispatch("confirmation", () => {
      answers.sms_send_permission_facts = {
        ...facts, keywords: [{ sender, last_stop_at: "2026-10-09T16:00:00Z", last_start_at: null, stop_stands: true }],
      };
    });
    expect(result).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(calls("reserve_shared_texts")).toHaveLength(0);
    expect(provider).not.toHaveBeenCalled();
  });

  it.each([true,false])("hands off the counted reminder with the original digest and observes the final veto (%s)", async allowed => {
    answers.begin_appointment_reminder_handoff = allowed;
    const result = await dispatch("reminder_2h");
    const digest = createHash("sha256").update(appointmentId + "\n" + sender).digest("hex");
    expect(calls("reserve_shared_texts")).toHaveLength(1);
    expect(calls("shared_texting_limit_state")).toHaveLength(1);
    expect(calls("begin_appointment_reminder_handoff")).toHaveLength(1);
    expect(calls("begin_appointment_reminder_handoff")[0][1]).toMatchObject({
      p_sender_digest: "counted:" + digest, p_shared_digest: digest, p_kind: "reminder_2h", p_studio_id: studioId,
    });
    expect(result.ok).toBe(allowed);
    expect(provider).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });

  it("requires the late confirmation callback even on the older account", async () => {
    expect(await sendSmsSafely({
      account: LEGACY, appointmentPurpose: "appointment_confirmation", to: phone, from: sender,
      messagingServiceSid: null, destinations: new Set(["CA"] as const), body: "Synthetic",
    })).toMatchObject({ ok: false, attempt: "none", error: "sms_authorization_expired" });
    expect(provider).not.toHaveBeenCalled();
  });
});

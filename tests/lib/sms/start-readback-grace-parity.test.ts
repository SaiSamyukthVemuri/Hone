import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkAppointmentSmsPermission, readTextingResumes } from "@/lib/sms/consent-ledger-store";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV } from "@/lib/sms/legacy-consent-grace";
import type { SmsType } from "@/lib/types/database";
import { withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const allow = vi.hoisted(() => ({ listed: true }));
vi.mock("@/lib/sms/studio-allowlist", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-allowlist")>();
  return { ...real, studioMaySendSms: () => allow.listed, studioUsesSharedSender: () => allow.listed };
});
const PHONE = "+16475551234";
const SENDER = "+16045550100";
const STUDIO_MG = `MG${"a".repeat(32)}`;
const STOP_AT = "2026-12-05T10:00:00.000Z";
const START_AT = "2026-12-05T11:00:00.000Z";
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
function legacyClientAfterStopStart(senderOk = true): SupabaseClient {
  const facts = {
    phone: PHONE,
    purposes: [],
    consents: [],
    unworded_consent: true,
    keywords: [{ sender: SENDER, last_stop_at: STOP_AT, last_start_at: START_AT }],
  };
  const row = { studio_id: STUDIO, sms_consent_at: "2026-01-01T00:00:00.000Z", sms_opted_out_at: STOP_AT, sms_opt_out_source: "twilio_stop", archived_at: null };
  return {
    rpc: (fn: string, args?: Record<string, unknown>) =>
      Promise.resolve(
        fn === "sms_send_permission_facts"
          ? { data: { ...facts, keywords: withRowStampFacts(facts.keywords, args?.p_row_stop_at) }, error: null }
          : fn === "resolve_approved_studio_sms_sender"
            ? { data: senderOk ? [{ messaging_service_sid: STUDIO_MG, phone_number: SENDER }] : [], error: null }
            : fn === "studio_sms_pause_state"
              ? { data: { paused: false }, error: null }
              : fn === "sms_legacy_stop_sender"
                ? { data: { sender: null }, error: null }
                : { data: null, error: { message: fn } },
      ),
    from: () => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.limit = () => Promise.resolve({ data: [row], error: null });
      return chain;
    },
  } as unknown as SupabaseClient;
}
const GRACE_STATES = {
  active: { [LEGACY_GRACE_STUDIOS_ENV]: STUDIO, [LEGACY_GRACE_STARTED_ENV]: iso(NOW - 86_400_000), [LEGACY_GRACE_UNTIL_ENV]: iso(NOW + 86_400_000) },
  expired: { [LEGACY_GRACE_STUDIOS_ENV]: STUDIO, [LEGACY_GRACE_STARTED_ENV]: iso(NOW - 3 * 86_400_000), [LEGACY_GRACE_UNTIL_ENV]: iso(NOW - 3_600_000) },
  other_studio: {
    [LEGACY_GRACE_STUDIOS_ENV]: "22222222-2222-4222-8222-222222222222",
    [LEGACY_GRACE_STARTED_ENV]: iso(NOW - 86_400_000),
    [LEGACY_GRACE_UNTIL_ENV]: iso(NOW + 86_400_000),
  },
  absent: {},
} as const;
const saved = { ...process.env };
beforeEach(() => {
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  process.env.TWILIO_FROM_NUMBER = SENDER;
  for (const k of [LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_UNTIL_ENV]) delete process.env[k];
  allow.listed = true;
});
afterEach(() => {
  process.env = { ...saved };
});
const wholeGate = async (smsType: SmsType) =>
  passesConsentGate({
    studio: { id: STUDIO, send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
    client: { phone: PHONE, sms_consent_at: "2026-01-01T00:00:00.000Z", sms_opted_out_at: STOP_AT, sms_opt_out_source: "twilio_stop" },
    smsType,
  }).ok && (await sendCheck(smsType));
const sendCheck = async (smsType: SmsType) =>
  (await checkAppointmentSmsPermission(legacyClientAfterStopStart(), { studioId: STUDIO, phone: PHONE, smsType, sender: SENDER, rowStopAt: STOP_AT, rowConsentAt: "2026-01-01T00:00:00.000Z" })).ok;
describe("the START read-back uses the send path's grace decision", () => {
  it("grace active: START says texts are back on, and the send check agrees", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    expect(await readTextingResumes(legacyClientAfterStopStart(), PHONE, SENDER)).toEqual({ ok: true, resumes: true, stillBlocked: false });
    expect(await sendCheck("reminder_24h")).toBe(true);
  });
  for (const state of ["expired", "other_studio", "absent"] as const) {
    it(`grace ${state}: START says texts can't resume, and the send check agrees`, async () => {
      Object.assign(process.env, GRACE_STATES[state]);
      expect(await readTextingResumes(legacyClientAfterStopStart(), PHONE, SENDER)).toEqual({ ok: true, resumes: false, stillBlocked: false });
      expect(await sendCheck("reminder_24h")).toBe(false);
    });
  }
  it("PARITY: for every grace state, the read-back resumes exactly when the send check passes for some appointment text", async () => {
    for (const [state, env] of Object.entries(GRACE_STATES)) {
      for (const k of [LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_UNTIL_ENV]) delete process.env[k];
      Object.assign(process.env, env);
      const read = await readTextingResumes(legacyClientAfterStopStart(), PHONE, SENDER);
      const sends = (await Promise.all((["confirmation", "reminder_24h", "reminder_2h"] as const).map(sendCheck))).some(Boolean);
      expect(read.ok && read.resumes, state).toBe(sends);
    }
  });
});
describe("one grace decision (source pin)", () => {
  it("smsSendVerdict and legacyConsentGrace are called in the store only inside appointmentSendVerdict", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/sms/consent-ledger-store.ts", "utf8");
    const helper = src.slice(src.indexOf("export function appointmentSendVerdict"), src.indexOf("export async function checkAppointmentSmsPermission"));
    const rest = src.replace(helper, "");
    expect(helper).toMatch(/smsSendVerdict\(/);
    expect(helper).toMatch(/legacyConsentGrace\(/);
    expect(rest).not.toMatch(/smsSendVerdict\(/);
    expect(rest).not.toMatch(/legacyConsentGrace\(/);
    expect(rest.match(/appointmentSendVerdict\(/g)?.length).toBe(2);
  });
  it("PARITY with the WHOLE gate: for every grace state and sender (own row, shared by allowlist, none), resumes exactly when a send would pass", async () => {
    let noSenderResumed = 0;
    let resumed = 0;
    const senders = { own_row_off_allowlist: [true, false], shared_sender_allowlisted: [false, true], no_sender_off_allowlist: [false, false] } as const;
    for (const [label, [senderOk, listed]] of Object.entries(senders)) {
      for (const [state, env] of Object.entries(GRACE_STATES)) {
        for (const k of [LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_UNTIL_ENV]) delete process.env[k];
        Object.assign(process.env, env);
        allow.listed = listed;
        const read = await readTextingResumes(legacyClientAfterStopStart(senderOk), PHONE, SENDER);
        const sends = (senderOk || listed) && (await Promise.all((["confirmation", "reminder_24h", "reminder_2h"] as const).map(wholeGate))).some(Boolean);
        expect(read.ok && read.resumes, `${state} ${label}`).toBe(sends);
        if (read.ok && read.resumes) resumed += 1;
        if (!senderOk && !listed && read.ok && read.resumes) noSenderResumed += 1;
      }
    }
    expect(noSenderResumed).toBe(0);
    expect(resumed).toBeGreaterThan(0);
    allow.listed = true;
    Object.assign(process.env, GRACE_STATES.active);
    expect(await wholeGate("reminder_24h")).toBe(true);
  });
});

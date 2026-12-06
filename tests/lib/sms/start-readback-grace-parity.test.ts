import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkAppointmentSmsPermission, readTextingResumes } from "@/lib/sms/consent-ledger-store";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV } from "@/lib/sms/legacy-consent-grace";
import type { SmsType } from "@/lib/types/database";

// Codex P2 4818636602 on #1941: the START read-back built its verdict WITHOUT the per-studio legacy-consent grace that the send path
// passes, so a grace studio's legacy-only client who sent STOP then START was told texts could not resume while reminders would in
// fact text them. The read-back must reach the SAME verdict as checkAppointmentSmsPermission, for every grace state.

const STUDIO = "11111111-1111-4111-8111-111111111111";
const PHONE = "+16475551234";
const SENDER = "+16045550100";
const STUDIO_MG = `MG${"a".repeat(32)}`;
const STOP_AT = "2026-12-05T10:00:00.000Z";
const START_AT = "2026-12-05T11:00:00.000Z";
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

/** A legacy-only client (row consent, no worded consent for any purpose) who sent STOP, then START, to today's sender. */
function legacyClientAfterStopStart(): SupabaseClient {
  const facts = {
    phone: PHONE,
    purposes: [],
    consents: [],
    unworded_consent: true,
    keywords: [{ sender: SENDER, last_stop_at: STOP_AT, last_start_at: START_AT }],
  };
  const row = { studio_id: STUDIO, sms_consent_at: "2026-01-01T00:00:00.000Z", sms_opted_out_at: STOP_AT, sms_opt_out_source: "twilio_stop", archived_at: null };
  return {
    rpc: (fn: string) =>
      Promise.resolve(
        fn === "sms_send_permission_facts"
          ? { data: facts, error: null }
          : fn === "resolve_approved_studio_sms_sender"
            ? { data: [{ messaging_service_sid: STUDIO_MG, phone_number: SENDER }], error: null } // the studio sends from SENDER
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
});
afterEach(() => {
  process.env = { ...saved };
});

const sendCheck = async (smsType: SmsType) =>
  (await checkAppointmentSmsPermission(legacyClientAfterStopStart(), { studioId: STUDIO, phone: PHONE, smsType, sender: SENDER, rowStopAt: STOP_AT })).ok;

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
    const helper = src.slice(src.indexOf("export function appointmentSendVerdict"), src.indexOf("/** The send-time check for one appointment SMS"));
    const rest = src.replace(helper, "");
    expect(helper).toMatch(/smsSendVerdict\(/);
    expect(helper).toMatch(/legacyConsentGrace\(/);
    expect(rest).not.toMatch(/smsSendVerdict\(/);
    expect(rest).not.toMatch(/legacyConsentGrace\(/);
    expect(rest.match(/appointmentSendVerdict\(/g)?.length).toBe(2); // the send check and the START read-back
  });
});

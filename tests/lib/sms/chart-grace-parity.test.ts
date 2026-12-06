import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkAppointmentSmsPermission } from "@/lib/sms/consent-ledger-store";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { readClientTextConsent } from "@/lib/sms/client-consent-state";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV } from "@/lib/sms/legacy-consent-grace";
import type { SmsType } from "@/lib/types/database";

// HON-93 release pack §1e problem 1: during the legacy-consent grace the chart card said "Texts paused" while reminders were in fact
// being sent. The chart now reads the grace through the SAME appointmentSendVerdict the send path uses, so it says texts continue
// exactly when the whole send gate would pass, and never otherwise.

const STUDIO = "11111111-1111-4111-8111-111111111111";
const allow = vi.hoisted(() => ({ listed: true }));
vi.mock("@/lib/sms/studio-allowlist", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-allowlist")>();
  return { ...real, studioMaySendSms: () => allow.listed };
});
const PHONE = "+16475551234";
const SENDER = "+16045550100";
const STUDIO_MG = `MG${"a".repeat(32)}`;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const UNTIL = iso(NOW + 86_400_000);

type Kw = { sender: string | null; last_stop_at: string | null; last_start_at: string | null };
/** A legacy-only client: a row consent, no worded consent for any purpose. */
function admin(opts: { keywords?: Kw[]; senderOk?: boolean } = {}): SupabaseClient {
  const facts = { phone: PHONE, purposes: [], consents: [], unworded_consent: true, keywords: opts.keywords ?? [] };
  return {
    rpc: (fn: string) =>
      Promise.resolve(
        fn === "sms_send_permission_facts"
          ? { data: facts, error: null }
          : fn === "resolve_approved_studio_sms_sender"
            ? { data: opts.senderOk === false ? [] : [{ messaging_service_sid: STUDIO_MG, phone_number: SENDER }], error: null }
            : { data: null, error: { message: fn } },
      ),
  } as unknown as SupabaseClient;
}

const GRACE_STATES = {
  active: { [LEGACY_GRACE_STUDIOS_ENV]: STUDIO, [LEGACY_GRACE_STARTED_ENV]: iso(NOW - 86_400_000), [LEGACY_GRACE_UNTIL_ENV]: UNTIL },
  expired: { [LEGACY_GRACE_STUDIOS_ENV]: STUDIO, [LEGACY_GRACE_STARTED_ENV]: iso(NOW - 3 * 86_400_000), [LEGACY_GRACE_UNTIL_ENV]: iso(NOW - 3_600_000) },
  not_started: { [LEGACY_GRACE_STUDIOS_ENV]: STUDIO, [LEGACY_GRACE_STARTED_ENV]: iso(NOW + 3_600_000), [LEGACY_GRACE_UNTIL_ENV]: iso(NOW + 86_400_000) },
  over_cap: { [LEGACY_GRACE_STUDIOS_ENV]: STUDIO, [LEGACY_GRACE_STARTED_ENV]: iso(NOW - 86_400_000), [LEGACY_GRACE_UNTIL_ENV]: iso(NOW + 61 * 86_400_000) },
  other_studio: {
    [LEGACY_GRACE_STUDIOS_ENV]: "22222222-2222-4222-8222-222222222222",
    [LEGACY_GRACE_STARTED_ENV]: iso(NOW - 86_400_000),
    [LEGACY_GRACE_UNTIL_ENV]: UNTIL,
  },
  absent: {},
} as const;

const KEYWORDS: Record<string, Kw[]> = {
  none: [],
  stop_on_sender: [{ sender: SENDER, last_stop_at: iso(NOW - 3_600_000), last_start_at: null }],
  stop_unknown_sender: [{ sender: null, last_stop_at: iso(NOW - 3_600_000), last_start_at: null }],
};

const clearGrace = () => {
  for (const k of [LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_UNTIL_ENV]) delete process.env[k];
};
const saved = { ...process.env };
beforeEach(() => {
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  process.env.TWILIO_FROM_NUMBER = SENDER;
  clearGrace();
  allow.listed = true;
});
afterEach(() => {
  process.env = { ...saved };
});

const CLIENT = { phone: PHONE, sms_consent_at: "2026-01-01T00:00:00.000Z", sms_opted_out_at: null, sms_opt_out_source: null };
const wholeGate = async (db: SupabaseClient, smsType: SmsType) =>
  passesConsentGate({
    studio: { id: STUDIO, send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
    client: CLIENT,
    smsType,
  }).ok && (await checkAppointmentSmsPermission(db, { studioId: STUDIO, phone: PHONE, smsType, sender: SENDER, rowStopAt: null })).ok;

describe("the chart's grace state", () => {
  it("grace active: the chart says texts continue until the grace end, and still offers a consent request", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    const r = await readClientTextConsent(admin(), STUDIO, CLIENT);
    expect(r.state).toBe("needs_fresh_consent");
    expect(r.graceUntil?.toISOString()).toBe(UNTIL);
  });

  for (const state of ["expired", "not_started", "over_cap", "other_studio", "absent"] as const) {
    it(`grace ${state}: unchanged, texts paused and no grace date`, async () => {
      Object.assign(process.env, GRACE_STATES[state]);
      expect(await readClientTextConsent(admin(), STUDIO, CLIENT)).toEqual({ state: "needs_fresh_consent", graceUntil: null });
    });
  }

  it("grace active but a STOP stands, the studio is off the allowlist, or has no sender: no grace date", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    expect((await readClientTextConsent(admin({ keywords: KEYWORDS.stop_on_sender }), STUDIO, CLIENT)).graceUntil).toBeNull();
    expect((await readClientTextConsent(admin({ keywords: KEYWORDS.stop_unknown_sender }), STUDIO, CLIENT)).graceUntil).toBeNull();
    expect((await readClientTextConsent(admin({ senderOk: false }), STUDIO, CLIENT)).graceUntil).toBeNull();
    allow.listed = false;
    expect((await readClientTextConsent(admin(), STUDIO, CLIENT)).graceUntil).toBeNull();
  });

  it("PARITY with the WHOLE send gate: the chart says texts continue exactly when a reminder would pass the gate", async () => {
    let continues = 0;
    for (const listed of [true, false]) {
      for (const [g, env] of Object.entries(GRACE_STATES)) {
        for (const [k, keywords] of Object.entries(KEYWORDS)) {
          clearGrace();
          Object.assign(process.env, env);
          allow.listed = listed;
          const chart = await readClientTextConsent(admin({ keywords }), STUDIO, CLIENT);
          const sends = (await Promise.all((["confirmation", "reminder_24h", "reminder_2h"] as const).map((t) => wholeGate(admin({ keywords }), t)))).some(Boolean);
          expect(chart.graceUntil !== null, `${g} ${k} listed=${listed}`).toBe(sends);
          if (chart.graceUntil) continues += 1;
        }
      }
    }
    expect(continues).toBe(1); // non-vacuous: exactly the active, listed, unstopped case
  });
});

describe("one grace decision (source pin)", () => {
  it("the chart decides the grace only through appointmentSendVerdict, never smsSendVerdict with a grace of its own", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/sms/client-consent-state.ts", "utf8");
    expect(src).toMatch(/appointmentSendVerdict\(/);
    expect(src).not.toMatch(/legacyGrace\s*:/);
    expect(src).not.toMatch(/legacyConsentGrace\(/);
  });
});

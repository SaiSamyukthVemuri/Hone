import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkAppointmentSmsPermission } from "@/lib/sms/consent-ledger-store";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { readClientTextConsent } from "@/lib/sms/client-consent-state";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV } from "@/lib/sms/legacy-consent-grace";
import type { SmsType } from "@/lib/types/database";

// HON-93 release pack §1e problem 1: during the legacy-consent grace the chart card said "Texts paused" while reminders were in fact
// being sent. The chart now runs the WHOLE send gate: passesConsentGate for each appointment text (allowlist, the studio's switch for
// that text, the row's withdrawal and consent, the phone), the send path's own appointmentSendVerdict, and the reminder cron's archived
// skip (MSG-ARCH-01). It says texts continue exactly when one appointment text would pass, and never otherwise (Privacy addendum O.1).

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
const ROW_STOP_AT = new Date(NOW - 2 * 3_600_000).toISOString();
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
  // A STOP to this sender that a later START to it lifted: the ledger allows texts again.
  stop_then_start: [{ sender: SENDER, last_stop_at: ROW_STOP_AT, last_start_at: iso(NOW - 3_600_000) }],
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

type Client = {
  phone: string;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source: "twilio_stop" | null;
  archived_at: string | null;
};
const CLIENT: Client = { phone: PHONE, sms_consent_at: "2026-01-01T00:00:00.000Z", sms_opted_out_at: null, sms_opt_out_source: null, archived_at: null };
type Studio = { id: string; send_confirmation_sms: boolean; send_24h_sms_reminders: boolean; send_2h_sms_reminders: boolean };
const STUDIO_ROW: Studio = { id: STUDIO, send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
const SWITCHES: Record<string, Partial<Studio>> = {
  all_on: {},
  all_off: { send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false },
  only_2h: { send_confirmation_sms: false, send_24h_sms_reminders: false },
};
const ROWS: Record<string, Partial<Client>> = {
  consented: {},
  no_row_consent: { sms_consent_at: null }, // another client on the same phone may hold the studio's facts
  archived: { archived_at: "2026-11-01T00:00:00.000Z" },
  // The row's Twilio-STOP stamp: the gate hands it to the ledger only with its source, where a later START lifts it.
  twilio_stop_stamp: { sms_opted_out_at: ROW_STOP_AT, sms_opt_out_source: "twilio_stop" },
};
/** The whole gate for one appointment text: the cron's archived skip, passesConsentGate, then the permission check. */
const wholeGate = async (db: SupabaseClient, studio: Studio, client: Client, smsType: SmsType) =>
  !client.archived_at &&
  passesConsentGate({ studio, client, smsType }).ok &&
  (
    await checkAppointmentSmsPermission(db, {
      studioId: STUDIO,
      phone: PHONE,
      smsType,
      sender: SENDER,
      rowStopAt: client.sms_opt_out_source === "twilio_stop" ? client.sms_opted_out_at : null,
    })
  ).ok;

describe("the chart's grace state", () => {
  it("grace active: the chart says texts continue until the grace end, and still offers a consent request", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    const r = await readClientTextConsent(admin(), STUDIO_ROW, CLIENT);
    expect(r.state).toBe("needs_fresh_consent");
    expect(r.graceUntil?.toISOString()).toBe(UNTIL);
  });

  for (const state of ["expired", "not_started", "over_cap", "other_studio", "absent"] as const) {
    it(`grace ${state}: unchanged, texts paused and no grace date`, async () => {
      Object.assign(process.env, GRACE_STATES[state]);
      expect(await readClientTextConsent(admin(), STUDIO_ROW, CLIENT)).toEqual({ state: "needs_fresh_consent", graceUntil: null });
    });
  }

  it("STOP takes precedence (Sam, 6 Dec): a STOP during the grace blocks every appointment text and the card shows no 'continue'", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    for (const k of ["stop_on_sender", "stop_unknown_sender"] as const) {
      const db = admin({ keywords: KEYWORDS[k] });
      for (const t of ["confirmation", "reminder_24h", "reminder_2h"] as const) expect(await wholeGate(db, STUDIO_ROW, CLIENT, t), `${k} ${t}`).toBe(false);
      expect((await readClientTextConsent(db, STUDIO_ROW, CLIENT)).graceUntil, k).toBeNull();
    }
    // The same client without the STOP is on grace: the STOP, not anything else, is what removed it.
    expect((await readClientTextConsent(admin(), STUDIO_ROW, CLIENT)).graceUntil?.toISOString()).toBe(UNTIL);
  });

  it("grace active but a STOP stands, the studio is off the allowlist, or has no sender: no grace date", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    expect((await readClientTextConsent(admin({ keywords: KEYWORDS.stop_on_sender }), STUDIO_ROW, CLIENT)).graceUntil).toBeNull();
    expect((await readClientTextConsent(admin({ keywords: KEYWORDS.stop_unknown_sender }), STUDIO_ROW, CLIENT)).graceUntil).toBeNull();
    expect((await readClientTextConsent(admin({ senderOk: false }), STUDIO_ROW, CLIENT)).graceUntil).toBeNull();
    allow.listed = false;
    expect((await readClientTextConsent(admin(), STUDIO_ROW, CLIENT)).graceUntil).toBeNull();
  });

  it("grace active but every switch is off, the row has no consent of its own, or the client is archived: no grace date", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    expect((await readClientTextConsent(admin(), { ...STUDIO_ROW, ...SWITCHES.all_off }, CLIENT)).graceUntil).toBeNull();
    expect((await readClientTextConsent(admin(), STUDIO_ROW, { ...CLIENT, ...ROWS.no_row_consent })).graceUntil).toBeNull();
    expect((await readClientTextConsent(admin(), STUDIO_ROW, { ...CLIENT, ...ROWS.archived })).graceUntil).toBeNull();
    // One switch on is enough: that text is still sent.
    expect((await readClientTextConsent(admin(), { ...STUDIO_ROW, ...SWITCHES.only_2h }, CLIENT)).graceUntil?.toISOString()).toBe(UNTIL);
  });

  it("PARITY with the WHOLE send gate: the chart says texts continue exactly when an appointment text would pass the gate", async () => {
    let continues = 0;
    let combos = 0;
    for (const listed of [true, false]) {
      for (const [g, env] of Object.entries(GRACE_STATES)) {
        for (const [k, keywords] of Object.entries(KEYWORDS)) {
          for (const [sw, switches] of Object.entries(SWITCHES)) {
            for (const [rw, row] of Object.entries(ROWS)) {
              clearGrace();
              Object.assign(process.env, env);
              allow.listed = listed;
              const studio = { ...STUDIO_ROW, ...switches };
              const client = { ...CLIENT, ...row };
              const chart = await readClientTextConsent(admin({ keywords }), studio, client);
              const sends = (await Promise.all((["confirmation", "reminder_24h", "reminder_2h"] as const).map((t) => wholeGate(admin({ keywords }), studio, client, t)))).some(Boolean);
              expect(chart.graceUntil !== null, `${g} ${k} ${sw} ${rw} listed=${listed}`).toBe(sends);
              if (chart.graceUntil) continues += 1;
              combos += 1;
            }
          }
        }
      }
    }
    expect(combos).toBe(2 * 6 * 4 * 3 * 4);
    // Non-vacuous: exactly active + listed + a switch on (all_on, only_2h), not archived and consented, with either no STOP at all, or a
    // STOP a later START lifted (with or without the row's Twilio-STOP stamp). A row stamp with no ledger START stays blocked.
    expect(continues).toBe(6);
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

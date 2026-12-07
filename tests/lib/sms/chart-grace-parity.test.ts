import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { checkAppointmentSmsPermission, readSmsPermissionFacts } from "@/lib/sms/consent-ledger-store";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { readClientTextConsent } from "@/lib/sms/client-consent-state";
import { APPOINTMENT_SMS_TYPES, appointmentWholeGate, graceSendsAppointmentText } from "@/lib/sms/appointment-whole-gate";
import { graceUntilFor, loadLegacyGraceRoster, readGraceSender } from "@/lib/sms/legacy-grace-roster";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV } from "@/lib/sms/legacy-consent-grace";
import type { SmsType } from "@/lib/types/database";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { issueSmsConsentRequest, loadSmsConsentRequest } from "@/lib/sms/consent-request";
import { generateSmsConsentRequestToken } from "@/lib/sms/consent-request-token";
import { LegacyGraceBadge, LegacyGraceNotice } from "@/components/sms-legacy-grace";
import { TextConsentRequestCard } from "@/app/(app)/clients/[id]/TextConsentRequestCard";

// HON-93 release pack §1e problem 1: during the legacy-consent grace the chart card said "Texts paused" while reminders were in fact
// being sent. The chart now runs the WHOLE send gate: passesConsentGate for each appointment text (allowlist, the studio's switch for
// that text, the row's withdrawal and consent, the phone), the send path's own appointmentSendVerdict, and the reminder cron's archived
// skip (MSG-ARCH-01). It says texts continue exactly when one appointment text would pass, and never otherwise (Privacy addendum O.1).
// Privacy addendum P.1: that gate exists ONCE (lib/sms/appointment-whole-gate.ts). The chart, the Clients roster (its notice and the
// chart header badge) and the renewal page call it, and so do these tests as their oracle; one anchoring test pins it to the send path's
// own functions (passesConsentGate, checkAppointmentSmsPermission) and the cron's archived skip.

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
function admin(opts: { keywords?: Kw[]; senderOk?: boolean; paused?: boolean } = {}): SupabaseClient {
  const facts = { phone: PHONE, purposes: [], consents: [], unworded_consent: true, keywords: opts.keywords ?? [] };
  // An operator pause leaves the studio with no approved sender (0427 resolve_approved_studio_sms_sender), and says so when asked.
  const senderOk = opts.senderOk !== false && opts.paused !== true;
  return {
    rpc: (fn: string) =>
      Promise.resolve(
        fn === "sms_send_permission_facts"
          ? { data: facts, error: null }
          : fn === "resolve_approved_studio_sms_sender"
            ? { data: senderOk ? [{ messaging_service_sid: STUDIO_MG, phone_number: SENDER }] : [], error: null }
            : fn === "studio_sms_pause_state"
              ? { data: { paused: opts.paused === true }, error: null }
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
  id: string;
  name: string;
  phone: string;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source: "twilio_stop" | "practitioner" | null;
  archived_at: string | null;
};
const CLIENT: Client = { id: "c1", name: "Ada", phone: PHONE, sms_consent_at: "2026-01-01T00:00:00.000Z", sms_opted_out_at: null, sms_opt_out_source: null, archived_at: null };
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
  // An opt-out stamp whose source is NOT a Twilio STOP (unknown here): terminal for the gate, whatever its source value.
  other_stamp: { sms_opted_out_at: ROW_STOP_AT, sms_opt_out_source: null },
};
const rowStopAtOf = (c: Client) => (c.sms_opt_out_source === "twilio_stop" ? c.sms_opted_out_at : null);
/** The oracle: the ONE shared whole gate, over the facts the send path reads. */
const sharedGraceSends = async (db: SupabaseClient, studio: Studio, client: Client) => {
  const read = await readSmsPermissionFacts(db, STUDIO, PHONE, rowStopAtOf(client));
  return read.ok && graceSendsAppointmentText({ studio, client, facts: read.facts, sender: SENDER });
};
/** For one text, the shared gate's answer, without reading anything twice. */
const sharedGate = async (db: SupabaseClient, studio: Studio, client: Client, smsType: SmsType) => {
  const read = await readSmsPermissionFacts(db, STUDIO, PHONE, rowStopAtOf(client));
  return read.ok && appointmentWholeGate({ studio, client, smsType, facts: read.facts, sender: SENDER }).ok;
};

/** Every combination of the five dimensions. */
function* combos() {
  for (const listed of [true, false]) {
    for (const [g, env] of Object.entries(GRACE_STATES)) {
      for (const [k, keywords] of Object.entries(KEYWORDS)) {
        for (const [sw, switches] of Object.entries(SWITCHES)) {
          for (const [rw, row] of Object.entries(ROWS)) {
            yield { label: `${g} ${k} ${sw} ${rw} listed=${listed}`, listed, env, keywords, studio: { ...STUDIO_ROW, ...switches }, client: { ...CLIENT, ...row } };
          }
        }
      }
    }
  }
}
const COMBOS = 2 * 6 * 4 * 3 * 5;
const arm = (c: { listed: boolean; env: Record<string, string> }) => {
  clearGrace();
  Object.assign(process.env, c.env);
  allow.listed = c.listed;
};

describe("the ONE shared gate is the send path's (Privacy P.1)", () => {
  it("for every combination and text, it agrees with passesConsentGate then checkAppointmentSmsPermission; archived never sends", async () => {
    let n = 0;
    for (const c of combos()) {
      arm(c);
      for (const t of APPOINTMENT_SMS_TYPES) {
        const send = !c.client.archived_at && passesConsentGate({ studio: c.studio, client: c.client, smsType: t }).ok &&
          (await checkAppointmentSmsPermission(admin({ keywords: c.keywords }), { studioId: STUDIO, phone: PHONE, smsType: t, sender: SENDER, rowStopAt: rowStopAtOf(c.client), rowConsentAt: c.client.sms_consent_at })).ok;
        expect(await sharedGate(admin({ keywords: c.keywords }), c.studio, c.client, t), `${c.label} ${t}`).toBe(send);
        n += 1;
      }
    }
    expect(n).toBe(COMBOS * 3);
  });
  it("the archived skip is the reminder cron's own (MSG-ARCH-01)", () => {
    const cron = readFileSync("app/api/cron/appointment-reminders/route.ts", "utf8");
    expect(cron.match(/if \(appt\.client\.archived_at\) return;/g)?.length).toBeGreaterThanOrEqual(2);
    expect(readFileSync("lib/sms/appointment-whole-gate.ts", "utf8")).toMatch(/if \(input\.client\.archived_at\) return \{ ok: false, reason: "client_archived" \}/);
  });
  it("the chart, the roster and the renewal page all call it; none runs smsSendVerdict or passesConsentGate itself", () => {
    for (const f of ["lib/sms/client-consent-state.ts", "lib/sms/legacy-grace-roster.ts", "lib/sms/consent-request.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/passesConsentGate\(/);
      expect(src, f).not.toMatch(/appointmentSendVerdict\(/);
    }
    expect(readFileSync("lib/sms/client-consent-state.ts", "utf8")).toMatch(/graceSendsAppointmentText\(/);
    expect(readFileSync("lib/sms/legacy-grace-roster.ts", "utf8")).toMatch(/graceSendsAppointmentText\(/);
    expect(readFileSync("lib/sms/legacy-grace-roster.ts", "utf8")).not.toMatch(/smsSendVerdict\(/);
    // The renewal page reads the chart's reader, which calls the shared gate.
    expect(readFileSync("lib/sms/consent-request.ts", "utf8")).toMatch(/readClientTextConsent\(db as never, gateStudio\(studio\), c\)/);
  });
});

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
      for (const t of APPOINTMENT_SMS_TYPES) expect(await sharedGate(db, STUDIO_ROW, CLIENT, t), `${k} ${t}`).toBe(false);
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

  it("PARITY: the chart says texts continue exactly when the shared gate sends an appointment text as a grace send", async () => {
    let continues = 0;
    let n = 0;
    for (const c of combos()) {
      arm(c);
      const chart = await readClientTextConsent(admin({ keywords: c.keywords }), c.studio, c.client);
      const sends = await sharedGraceSends(admin({ keywords: c.keywords }), c.studio, c.client);
      expect(chart.graceUntil !== null, c.label).toBe(sends);
      if (chart.graceUntil) continues += 1;
      n += 1;
    }
    expect(n).toBe(COMBOS); // 720
    // Non-vacuous: exactly active + listed + a switch on (all_on, only_2h), not archived and consented, with either no STOP at all, or a
    // STOP a later START lifted (with or without the row's Twilio-STOP stamp). A row stamp with no ledger START stays blocked.
    expect(continues).toBe(6);
  });
});

describe("the Clients roster, its notice and the chart header badge (Privacy P.1)", () => {
  const roster = async (c: ReturnType<typeof combos> extends Generator<infer T> ? T : never) => {
    const db = admin({ keywords: c.keywords });
    return loadLegacyGraceRoster({
      admin: db,
      studioId: STUDIO,
      switches: c.studio,
      env: process.env,
      now: new Date(NOW),
      sender: await readGraceSender(db, STUDIO),
      clients: [c.client],
    });
  };

  it("PARITY: a client is listed (and badged) exactly when the shared gate sends one of its appointment texts as a grace send", async () => {
    let listed = 0;
    for (const c of combos()) {
      arm(c);
      const r = await roster(c);
      const sends = await sharedGraceSends(admin({ keywords: c.keywords }), c.studio, c.client);
      expect(r?.onGrace.some((x) => x.clientId === c.client.id) ?? false, c.label).toBe(sends);
      expect(graceUntilFor(r, c.client.id) !== null, `badge ${c.label}`).toBe(sends);
      if (sends) listed += 1;
    }
    expect(listed).toBe(6);
  });

  it("with every switch off there is no notice, no badge and no card", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    const off = { ...STUDIO_ROW, ...SWITCHES.all_off };
    const r = await roster({ label: "", listed: true, env: GRACE_STATES.active, keywords: [], studio: off, client: CLIENT });
    expect(r).toBeNull();
    expect(graceUntilFor(r, CLIENT.id)).toBeNull();
    expect((await readClientTextConsent(admin(), off, CLIENT)).graceUntil).toBeNull();
  });

  it("an opt-out stamp of ANY non-Twilio source keeps the client off the roster (not only 'practitioner')", async () => {
    Object.assign(process.env, GRACE_STATES.active);
    for (const source of ["practitioner", null] as const) {
      const client = { ...CLIENT, sms_opted_out_at: ROW_STOP_AT, sms_opt_out_source: source };
      const r = await roster({ label: "", listed: true, env: GRACE_STATES.active, keywords: [], studio: STUDIO_ROW, client });
      expect(r?.onGrace ?? [], String(source)).toEqual([]);
    }
  });
});

describe("one grace decision (source pin)", () => {
  it("the shared gate decides the grace only through appointmentSendVerdict; the chart has no grace of its own", () => {
    const gate = readFileSync("lib/sms/appointment-whole-gate.ts", "utf8");
    expect(gate).toMatch(/appointmentSendVerdict\(/);
    expect(gate).toMatch(/passesConsentGate\(/);
    for (const f of ["lib/sms/appointment-whole-gate.ts", "lib/sms/client-consent-state.ts", "lib/sms/legacy-grace-roster.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/legacyGrace\s*:/);
      expect(src, f).not.toMatch(/legacyConsentGrace\(/);
    }
  });
});

describe("no promise of continued texts when anything blocks the send (Sam, 6 Dec 2026)", () => {
  // Every client- or practitioner-facing "texts continue" claim, on all five surfaces, driven through the real readers: the renewal
  // EMAIL (chosen per client at send time), the renewal PAGE (at open), the chart CARD, the chart header BADGE and the Clients NOTICE.
  const CONTINUE = /continue/i;
  type Case = { keywords?: Kw[]; paused?: boolean; listed?: boolean; env?: Record<string, string>; studio?: Partial<Studio>; client?: Partial<Client> };
  const BLOCKED: Record<string, Case> = {
    stop: { keywords: KEYWORDS.stop_on_sender },
    stop_unknown_sender: { keywords: KEYWORDS.stop_unknown_sender },
    switches_off: { studio: SWITCHES.all_off },
    paused: { paused: true },
    archived: { client: ROWS.archived },
    off_allowlist: { listed: false },
    window_expired: { env: GRACE_STATES.expired },
    window_not_started: { env: GRACE_STATES.not_started },
    window_over_cap: { env: GRACE_STATES.over_cap },
    window_other_studio: { env: GRACE_STATES.other_studio },
    window_absent: { env: GRACE_STATES.absent },
  };

  /** One fake database for the request and the page: the client and studio rows plus the send path's reads. */
  const surfaceDb = (c: Case, studio: Studio, client: Client) => {
    const rpcs = admin({ keywords: c.keywords, paused: c.paused });
    const row = { ...client, studio_id: STUDIO, email: "client@example.test" };
    return {
      rpc: rpcs.rpc,
      from(table: string) {
        const filters: Record<string, unknown> = {};
        const chain = {
          select: () => chain,
          eq: (k: string, v: unknown) => ((filters[k] = v), chain),
          maybeSingle: async () =>
            table === "clients"
              ? { data: filters.id === row.id && filters.studio_id === STUDIO ? row : null, error: null }
              : { data: { ...studio, name: "Glow Studio", timezone: "UTC" }, error: null },
        };
        return chain;
      },
    } as unknown as SupabaseClient;
  };

  const surfaces = async (c: Case) => {
    clearGrace();
    Object.assign(process.env, c.env ?? GRACE_STATES.active, { APPOINTMENT_SIGNING_SECRET: "x".repeat(48), NEXT_PUBLIC_APP_ORIGIN: "https://app.example.test" });
    allow.listed = c.listed ?? true;
    const studio = { ...STUDIO_ROW, ...c.studio };
    const client = { ...CLIENT, ...c.client };
    const db = surfaceDb(c, studio, client);
    const now = new Date(NOW);

    const sent: Array<{ text: string; html: string }> = [];
    await issueSmsConsentRequest(db as never, { studio: { ...studio, name: "Glow Studio", timezone: "UTC" }, clientId: client.id, now, send: async (m) => (sent.push(m), { ok: true }) });
    const email = sent.map((m) => `${m.text}\n${m.html}`).join("\n");

    const token = generateSmsConsentRequestToken({ studioId: STUDIO, clientId: client.id, phoneE164: PHONE, issuedAt: now });
    const page = await loadSmsConsentRequest(db as never, token, now);

    const chart = await readClientTextConsent(db, studio, client);
    const card = renderToStaticMarkup(
      createElement(TextConsentRequestCard, { clientId: client.id, state: "needs_fresh_consent", clientHasEmail: true, graceUntilLabel: chart.graceUntil ? "the last day" : null }),
    );

    const roster = await loadLegacyGraceRoster({ admin: db, studioId: STUDIO, switches: studio, env: process.env, now, sender: await readGraceSender(db, STUDIO), clients: [client] });
    const badge = renderToStaticMarkup(createElement(LegacyGraceBadge, { until: graceUntilFor(roster, client.id), timeZone: "UTC" }) as ReactNode);
    const notice = renderToStaticMarkup(createElement(LegacyGraceNotice, { roster, timeZone: "UTC" }) as ReactNode);
    return { email, page: page.ok ? page.graceLastDay : null, card, badge, notice };
  };

  it("control: on the grace, every surface says texts continue (so the checks below can fail)", async () => {
    const s = await surfaces({});
    expect(s.email).toMatch(/Your appointment texts continue for a limited time\./);
    expect(s.page).not.toBeNull();
    expect(s.card).toMatch(CONTINUE);
    expect(s.badge).not.toBe("");
    expect(s.notice).toMatch(CONTINUE);
  });

  for (const [name, c] of Object.entries(BLOCKED)) {
    it(`${name}: no continuation wording in the email, the page, the card, the badge or the notice`, async () => {
      const s = await surfaces(c);
      expect(s.email, "email").not.toMatch(CONTINUE);
      expect(s.page, "page").toBeNull();
      expect(s.card, "card").not.toMatch(CONTINUE);
      expect(s.badge, "badge").toBe("");
      expect(s.notice, "notice").not.toMatch(CONTINUE);
    });
  }
});

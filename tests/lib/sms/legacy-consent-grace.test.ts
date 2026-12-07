import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { smsSendVerdict, type SmsPermissionFacts } from "@/lib/sms/consent-ledger";
import { LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_UNTIL_ENV, legacyConsentGrace } from "@/lib/sms/legacy-consent-grace";
import { checkAppointmentSmsPermission } from "@/lib/sms/consent-ledger-store";

// HON-93 transition plan §2b Option 1: a per-studio LEGACY-CONSENT GRACE, so a studio whose clients consented before the worded ledger
// (row-only sms_consent_at) keeps its appointment texts while they re-consent. Three env vars: a strict studio-id list, a REQUIRED start and a REQUIRED end (at most 60 days).
// Fails closed (unset, malformed or past = no grace). Evaluated AFTER the STOP/START checks, appointment purposes only, never waitlist.
// Every grace send is logged and counted with no phone; a skip is never silent.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-06T12:00:00Z");
const SENDER = "+16045550100";
const STARTED = "2026-12-05T00:00:00Z";
const env = (studios: string | undefined, until: string | undefined, started: string | undefined = STARTED) => ({
  [LEGACY_GRACE_STUDIOS_ENV]: studios,
  [LEGACY_GRACE_STARTED_ENV]: started,
  [LEGACY_GRACE_UNTIL_ENV]: until,
});
const ON = env(A, "2027-01-31T00:00:00Z");
/** A row consent recorded before the grace started: legacy. */
const LEGACY = "2026-11-01T00:00:00Z";

describe("the three env vars, fail closed", () => {
  it("exactly 60 days is allowed; one second more is refused", () => {
    expect(legacyConsentGrace(env(A, "2027-02-03T00:00:00Z"), A, NOW, LEGACY)).toBe(true);
    expect(legacyConsentGrace(env(A, "2027-02-03T00:00:01Z"), A, NOW, LEGACY)).toBe(false);
  });

  it("Sam's 6 Dec plan: a 56-day window (STARTED + 56 days) is accepted; a 61-day one is voided entirely", () => {
    // STARTED 2026-12-05T00:00Z: + 56 days = 2027-01-30T00:00Z; + 61 days = 2027-02-04T00:00Z.
    expect(legacyConsentGrace(env(A, "2027-01-30T00:00:00Z"), A, NOW, LEGACY)).toBe(true);
    expect(legacyConsentGrace(env(A, "2027-02-04T00:00:00Z"), A, NOW, LEGACY)).toBe(false);
    // Voided, not trimmed: the 61-day window grants nothing even on its first day.
    expect(legacyConsentGrace(env(A, "2027-02-04T00:00:00Z"), A, new Date("2026-12-05T00:00:01Z"), LEGACY)).toBe(false);
  });

  it("a listed studio before the end date has grace; an unlisted one does not", () => {
    expect(legacyConsentGrace(ON, A, NOW, LEGACY)).toBe(true);
    expect(legacyConsentGrace(ON, B, NOW, LEGACY)).toBe(false);
    expect(legacyConsentGrace(env(`${A}, ${B}`, "2027-01-31"), B, NOW, LEGACY)).toBe(true);
  });

  it.each([
    ["studios unset", env(undefined, "2027-01-31")],
    ["studios empty", env("", "2027-01-31")],
    ["one malformed id poisons the list", env(`${A},not-a-uuid`, "2027-01-31")],
    ["an empty entry poisons the list", env(`${A},,${B}`, "2027-01-31")],
    ["end date unset (it is required)", env(A, undefined)],
    ["end date malformed", env(A, "soon")],
    ["end date past", env(A, "2026-12-06T11:59:59Z")],
    ["end date exactly now", env(A, "2026-12-06T12:00:00Z")],
    ["start unset (it is required)", { [LEGACY_GRACE_STUDIOS_ENV]: A, [LEGACY_GRACE_UNTIL_ENV]: "2027-01-31" }],
    ["start in the future", env(A, "2027-01-31", "2026-12-07T00:00:00Z")],
    ["longer than the 60-day hard maximum", env(A, "2027-02-03T00:00:01Z")],
    ["end before start", env(A, "2026-12-04")],
  ])("%s: no grace", (_name, e) => {
    expect(legacyConsentGrace(e, A, NOW, LEGACY)).toBe(false);
  });
});

const legacyOnly = (keywords: SmsPermissionFacts["keywords"] = []): SmsPermissionFacts => ({ phone: "+16475551234", purposes: [], unwordedConsent: true, keywords });
const STOP = { sender: SENDER, lastStopAt: "2026-12-01T00:00:00Z", lastStartAt: null };
const STOP_THEN_START = { sender: SENDER, lastStopAt: "2026-12-01T00:00:00Z", lastStartAt: "2026-12-02T00:00:00Z" };

describe("only consents that PREDATE the grace start are legacy (Codex P2 4820136861)", () => {
  it("a row consent before STARTED has grace; at or after STARTED, missing or unreadable, none", () => {
    expect(legacyConsentGrace(ON, A, NOW, "2026-12-04T23:59:59Z")).toBe(true);
    expect(legacyConsentGrace(ON, A, NOW, STARTED)).toBe(false);
    expect(legacyConsentGrace(ON, A, NOW, "2026-12-06T11:00:00Z")).toBe(false);
    expect(legacyConsentGrace(ON, A, NOW, null)).toBe(false);
    expect(legacyConsentGrace(ON, A, NOW, "garbage")).toBe(false);
    // A legacy consent at an unlisted studio is still not covered.
    expect(legacyConsentGrace(ON, B, NOW, "2026-11-01T00:00:00Z")).toBe(false);
  });
});

describe("the verdict: grace after STOP/START, appointment purposes only", () => {
  for (const purpose of ["appointment_confirmations", "appointment_reminders"] as const) {
    it(`${purpose}: legacy-only consent sends under grace, and says so`, () => {
      expect(smsSendVerdict(legacyOnly(), { purpose, sender: SENDER, legacyGrace: true })).toEqual({ ok: true, grace: true });
    });
  }

  it("grace off or expired: the same client is 'needs_fresh_consent'", () => {
    expect(smsSendVerdict(legacyOnly(), { purpose: "appointment_reminders", sender: SENDER, legacyGrace: false })).toEqual({ ok: false, reason: "needs_fresh_consent" });
    expect(smsSendVerdict(legacyOnly(), { purpose: "appointment_reminders", sender: SENDER })).toEqual({ ok: false, reason: "needs_fresh_consent" });
  });

  it("grace never overrides a STOP", () => {
    expect(smsSendVerdict(legacyOnly([STOP]), { purpose: "appointment_reminders", sender: SENDER, legacyGrace: true })).toEqual({ ok: false, reason: "stopped" });
    expect(
      smsSendVerdict(legacyOnly(), { purpose: "appointment_reminders", sender: SENDER, legacyGrace: true, rowStopAt: "2026-12-01T00:00:00Z" }),
    ).toEqual({ ok: false, reason: "stopped" });
  });

  it("a STOP lifted by START: grace applies again; with grace off it is still 'needs_fresh_consent'", () => {
    expect(smsSendVerdict(legacyOnly([STOP_THEN_START]), { purpose: "appointment_reminders", sender: SENDER, legacyGrace: true })).toEqual({ ok: true, grace: true });
    expect(smsSendVerdict(legacyOnly([STOP_THEN_START]), { purpose: "appointment_reminders", sender: SENDER, legacyGrace: false })).toEqual({
      ok: false,
      reason: "needs_fresh_consent",
    });
  });

  it("grace creates nothing: no consent at all stays 'no_consent_for_purpose'; a worded consent sends without the grace mark", () => {
    const none: SmsPermissionFacts = { phone: "+16475551234", purposes: [], unwordedConsent: false, keywords: [] };
    expect(smsSendVerdict(none, { purpose: "appointment_reminders", sender: SENDER, legacyGrace: true })).toEqual({ ok: false, reason: "no_consent_for_purpose" });
    const worded: SmsPermissionFacts = { ...none, purposes: ["appointment_reminders"], unwordedConsent: true };
    expect(smsSendVerdict(worded, { purpose: "appointment_reminders", sender: SENDER, legacyGrace: true })).toEqual({ ok: true });
  });

  it("a worded consent for the OTHER purpose is not legacy-only: grace does not stretch it", () => {
    const other: SmsPermissionFacts = { phone: "+16475551234", purposes: ["appointment_confirmations"], unwordedConsent: true, keywords: [] };
    expect(smsSendVerdict(other, { purpose: "appointment_reminders", sender: SENDER, legacyGrace: true })).toEqual({ ok: false, reason: "no_consent_for_purpose" });
  });
});

describe("at the send-time check: counted, logged without a phone, and no silent skip", () => {
  const saved: Record<string, string | undefined> = {};
  const KEYS = [LEGACY_GRACE_STUDIOS_ENV, LEGACY_GRACE_STARTED_ENV, LEGACY_GRACE_UNTIL_ENV];
  let logs: string[];
  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    logs = [];
    vi.spyOn(console, "log").mockImplementation((l: unknown) => void logs.push(String(l)));
    vi.spyOn(console, "error").mockImplementation((l: unknown) => void logs.push(String(l)));
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const admin = (keywords: unknown[] = []) =>
    ({
      rpc: () => Promise.resolve({ data: { phone: "+16475551234", purposes: [], unworded_consent: true, keywords }, error: null }),
    }) as unknown as SupabaseClient;
  const LEGACY_CONSENT_AT = "2026-11-01T00:00:00Z"; // before STARTED: a consent that predates the worded ledger
  const check = (a: SupabaseClient, rowConsentAt: string | null = LEGACY_CONSENT_AT) =>
    checkAppointmentSmsPermission(a, {
      studioId: A,
      phone: "+16475551234",
      smsType: "reminder_24h",
      sender: SENDER,
      rowConsentAt,
      appointmentId: "appt-1",
    });

  // Codex P2 4820136861: the grace is for consents that PREDATE the transition. A first-time public booking whose worded consent was
  // refused (stale or missing wording version) or failed to save still stamps sms_consent_at, NOW; that stamp must not buy grace.
  it.each([
    ["stamped after the grace started (a refused or unsaved agreement on a new booking)", "2026-12-06T11:59:00Z"],
    ["stamped exactly when the grace started", STARTED],
    ["with no row consent time at all", null],
    ["with an unreadable row consent time", "not a time"],
  ])("a row-only consent %s gets NO grace: 'needs_fresh_consent', no grace event", async (_label, rowConsentAt) => {
    process.env[LEGACY_GRACE_STUDIOS_ENV] = A;
    process.env[LEGACY_GRACE_STARTED_ENV] = STARTED;
    process.env[LEGACY_GRACE_UNTIL_ENV] = "2027-01-31";
    expect(await check(admin(), rowConsentAt)).toEqual({ ok: false, reason: "needs_fresh_consent" });
    expect(logs.some((l) => l.includes("sms_legacy_consent_grace_send"))).toBe(false);
  });

  it("grace on: allowed, and one grace event (studio, appointment, purpose) with no phone", async () => {
    process.env[LEGACY_GRACE_STUDIOS_ENV] = A;
    process.env[LEGACY_GRACE_STARTED_ENV] = STARTED;
    process.env[LEGACY_GRACE_UNTIL_ENV] = "2027-01-31";
    expect(await check(admin())).toEqual({ ok: true, grace: true });
    const events = logs.filter((l) => l.includes("sms_legacy_consent_grace_send")).map((l) => JSON.parse(l));
    expect(events).toEqual([expect.objectContaining({ event: "sms_legacy_consent_grace_send", studioId: A, appointmentId: "appt-1", purpose: "appointment_reminders" })]);
    expect(logs.join("\n")).not.toContain("5551234");
  });

  it("grace expired: refused AND logged as a skip with its reason, no phone", async () => {
    process.env[LEGACY_GRACE_STUDIOS_ENV] = A;
    process.env[LEGACY_GRACE_STARTED_ENV] = STARTED;
    process.env[LEGACY_GRACE_UNTIL_ENV] = "2026-12-01";
    expect(await check(admin())).toEqual({ ok: false, reason: "needs_fresh_consent" });
    const skips = logs.filter((l) => l.includes("sms_send_permission_skip")).map((l) => JSON.parse(l));
    expect(skips).toEqual([expect.objectContaining({ studioId: A, appointmentId: "appt-1", reason: "needs_fresh_consent" })]);
    expect(logs.join("\n")).not.toContain("5551234");
  });

  it("grace on with a STOP: refused 'stopped', logged as a skip, no grace event", async () => {
    process.env[LEGACY_GRACE_STUDIOS_ENV] = A;
    process.env[LEGACY_GRACE_STARTED_ENV] = STARTED;
    process.env[LEGACY_GRACE_UNTIL_ENV] = "2027-01-31";
    const out = await check(admin([{ sender: SENDER, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null }]));
    expect(out).toEqual({ ok: false, reason: "stopped" });
    expect(logs.some((l) => l.includes("sms_legacy_consent_grace_send"))).toBe(false);
    expect(logs.some((l) => l.includes("sms_send_permission_skip") && l.includes("stopped"))).toBe(true);
  });
});

describe("waitlist texts are never covered", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
    });

  it("only the appointment permission check reads the grace; no waitlist module does", () => {
    const readers = [...files("lib"), ...files("app")].filter((f) => /legacy-consent-grace|legacyConsentGrace|LEGACY_GRACE_/.test(readFileSync(f, "utf8"))).sort();
    expect(readers).toEqual([
      // The chart card's grace end (release pack §1e problem 1): decided by appointmentSendVerdict, reminders only, never a waitlist text.
      "lib/sms/client-consent-state.ts",
      "lib/sms/consent-ledger-store.ts",
      "lib/sms/consent-ledger.ts",
      "lib/sms/legacy-consent-grace.ts",
      // The practitioner-facing roster (notice, list, chart badge): it judges reminders only, never a waitlist text.
      "lib/sms/legacy-grace-roster.ts",
    ]);
    for (const f of files("lib/waitlist")) expect(readFileSync(f, "utf8"), f).not.toMatch(/checkAppointmentSmsPermission|legacyGrace/);
  });

  it("the grace branch is typed to the two appointment purposes", () => {
    const src = readFileSync("lib/sms/consent-ledger.ts", "utf8");
    expect(src).toMatch(/export const SMS_CONSENT_PURPOSES = \["appointment_confirmations", "appointment_reminders"\] as const;/);
  });
});

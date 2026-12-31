import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readTextingResumes } from "@/lib/sms/consent-ledger-store";
import * as currentConsent from "@/lib/sms/current-consent";
import { readWaitlistStartOutcome } from "@/lib/sms/start-reply-waitlist";

const SHARED_NUMBER = "+16045550100";
const OTHER_NUMBER = "+16045550177";
const SERVICE = `MG${"a".repeat(32)}`;
const PHONE = "+16475550123";
const STUDIO = "11111111-1111-4111-8111-111111111111";

function admin(opts: { legacySender: string | null; legacyFails?: boolean; toggles?: string[]; purposes?: string[]; readFails?: boolean; waitlistPhone?: string }) {
  return {
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "waitlist_start_reply_entries" && opts.waitlistPhone) {
        return Promise.resolve({ data: [{
          studio_id: STUDIO, entry_id: "e1", phone: opts.waitlistPhone, sms_consent_at: "2026-11-01T00:00:00Z",
          sms_opted_out_at: null, sms_consent_text_version: "waitlist_sms_operational_v2",
        }], error: null });
      }
      if (fn === "sms_client_consent_version") return Promise.resolve({ data: "appointment_sms_consent_v2", error: null });
      if (fn === "sms_send_permission_facts") {
        return Promise.resolve({
          data: { phone: args.p_phone, purposes: args.p_studio_id ? opts.purposes ?? ["appointment_confirmations", "appointment_reminders"] : [], unworded_consent: false, keywords: [] },
          error: null,
        });
      }
      if (fn === "resolve_approved_studio_sms_sender") return Promise.resolve({ data: [], error: null });
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: false, error: null });
      if (fn === "sms_legacy_stop_sender") {
        return Promise.resolve(opts.legacyFails ? { data: null, error: { code: "08006" } } : { data: { sender: opts.legacySender }, error: null });
      }
      return Promise.resolve({ data: null, error: { message: `unexpected ${fn}` } });
    },
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) b[m] = () => b;
      if (table === "studios") {
        b.maybeSingle = async () => ({
          data: { id: STUDIO, ...Object.fromEntries((opts.toggles ?? ["send_confirmation_sms"]).map(key => [key, true])) },
          error: opts.readFails ? { code: "08006" } : null,
        });
        return b;
      }
      if (table === "studio_payment_jurisdictions") {
        b.maybeSingle = () => Promise.resolve({ data: { payment_country: "CA", payment_currency: "cad" }, error: null });
        return b;
      }
      b.limit = () =>
        Promise.resolve({
          data: [{ id: "c1", studio_id: STUDIO, sms_consent_at: "2026-12-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null, archived_at: null }],
          error: null,
        });
      return b;
    },
  } as unknown as SupabaseClient;
}

const saved: Record<string, string | undefined> = {};
const KEYS = ["TWILIO_MESSAGING_SERVICE_SID", "TWILIO_FROM_NUMBER", "HONE_SMS_STUDIO_ALLOWLIST"] as const;
beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.TWILIO_MESSAGING_SERVICE_SID = SERVICE;
  process.env.TWILIO_FROM_NUMBER = SHARED_NUMBER;
  process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe("START to the shared Messaging Service's verified number reads back as resuming", () => {
  it("a studio on the shared service resumes when START reaches the service's verified number", async () => {
    expect(await readTextingResumes(admin({ legacySender: SHARED_NUMBER }), PHONE, SHARED_NUMBER)).toEqual({ ok: true, resumes: true, stillBlocked: false });
  });
  it("does not claim a US destination can receive appointment texts from a Canadian shared sender", async () => {
    const binding = vi.spyOn(currentConsent, "checkCurrentConsent");
    const db = admin({ legacySender: SHARED_NUMBER });
    expect(await readTextingResumes(db, "+12125550123", SHARED_NUMBER)).toEqual({ ok: true, resumes: false, stillBlocked: false });
    expect(binding).not.toHaveBeenCalled();
  });
  it("does not name a waitlist when the studio resolves to a shared sender outside the recipient's scope", async () => {
    const phone = "+12125550123";
    const db = admin({ legacySender: SHARED_NUMBER, waitlistPhone: phone });
    const rpc = vi.spyOn(db, "rpc");
    expect(await readWaitlistStartOutcome(db, phone, SHARED_NUMBER))
      .toEqual({ ok: true, resumed: false, emailOnly: false, studioName: null });
    const calls = rpc.mock.calls.map(([fn]) => fn);
    expect(calls).toContain("sms_legacy_stop_sender");
    expect(calls).not.toContain("sms_send_permission_facts");
  });
  it.each([
    ["send_confirmation_sms", "appointment_confirmations", "confirmation"],
    ["send_24h_sms_reminders", "appointment_reminders", "reminder_24h"],
    ["send_2h_sms_reminders", "appointment_reminders", "reminder_2h"],
  ] as const)("checks the exact enabled message kind for %s", async (toggle, purpose, kind) => {
    const binding = vi.spyOn(currentConsent, "checkCurrentConsent");
    const db = admin({ legacySender: SHARED_NUMBER, toggles: [toggle], purposes: [purpose] });
    expect(await readTextingResumes(db, PHONE, SHARED_NUMBER)).toEqual({ ok: true, resumes: true, stillBlocked: false });
    expect(binding).toHaveBeenCalledExactlyOnceWith(db, { studioId: STUDIO, phone: PHONE, clientId: "c1" }, purpose, kind);
  });
  it("allows a separately consented two-hour reminder even if the 24-hour check was denied", async () => {
    const binding = vi.spyOn(currentConsent, "checkCurrentConsent").mockResolvedValueOnce({ ok: false, reason: "needs_fresh_consent" });
    const db = admin({ legacySender: SHARED_NUMBER, toggles: ["send_24h_sms_reminders", "send_2h_sms_reminders"] });
    expect(await readTextingResumes(db, PHONE, SHARED_NUMBER)).toEqual({ ok: true, resumes: true, stillBlocked: false });
    expect(binding).toHaveBeenNthCalledWith(1, db, expect.anything(), "appointment_reminders", "reminder_24h");
    expect(binding).toHaveBeenNthCalledWith(2, db, expect.anything(), "appointment_reminders", "reminder_2h");
  });
  it.each([
    { toggles: [], resumes: false },
    { toggles: ["send_confirmation_sms"], resumes: false },
    { toggles: ["send_24h_sms_reminders"], resumes: true },
    { toggles: ["send_2h_sms_reminders"], resumes: true },
  ])("matches enabled message types to reminder consent with $toggles", async ({ toggles, resumes }) => {
    const db = admin({ legacySender: SHARED_NUMBER, toggles, purposes: ["appointment_reminders"] });
    expect(await readTextingResumes(db, PHONE, SHARED_NUMBER)).toEqual({ ok: true, resumes, stillBlocked: false });
  });

  it("refuses to claim a resume when the switches cannot be read", async () => {
    const db = admin({ legacySender: SHARED_NUMBER, readFails: true });
    expect(await readTextingResumes(db, PHONE, SHARED_NUMBER)).toEqual({ ok: false });
  });

  it("a START to any other number does not claim this studio resumes", async () => {
    expect(await readTextingResumes(admin({ legacySender: SHARED_NUMBER }), PHONE, OTHER_NUMBER)).toEqual({ ok: true, resumes: false, stillBlocked: false });
  });
  it("with no configured From, it does not claim a resume", async () => {
    delete process.env.TWILIO_FROM_NUMBER;
    expect(await readTextingResumes(admin({ legacySender: null }), PHONE, SHARED_NUMBER)).toEqual({ ok: true, resumes: false, stillBlocked: false });
  });
  it("does not claim a resume when historical STOPs belong to a different From", async () => {
    expect(await readTextingResumes(admin({ legacySender: OTHER_NUMBER }), PHONE, SHARED_NUMBER)).toEqual({ ok: true, resumes: false, stillBlocked: false });
  });
  it("an unreadable verified number fails closed", async () => {
    expect(await readTextingResumes(admin({ legacySender: SHARED_NUMBER, legacyFails: true }), PHONE, SHARED_NUMBER)).toEqual({ ok: false });
  });
});

import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readClientTextConsentState } from "@/lib/sms/client-consent-state";
import type { SmsPermissionFacts } from "@/lib/sms/consent-ledger";
vi.mock("@/app/(app)/clients/[id]/sms-consent-request-actions", () => ({
  requestSmsConsentFormAction: async () => ({ ok: true }),
}));
const { TextConsentRequestCard } = await import("@/app/(app)/clients/[id]/TextConsentRequestCard");
const A = "+16045550100";
const base: SmsPermissionFacts = { phone: "+16045550123", purposes: ["appointment_reminders"], unwordedConsent: false, keywords: [] };
const deps = (facts: SmsPermissionFacts | null, senderOk = true) => ({
  sender: (async () => (senderOk ? { ok: true, messagingServiceSid: "MG1", senderE164: A } : { ok: false, reason: "no_active_sender" })) as never,
  facts: (async () => (facts ? { ok: true, facts } : { ok: false })) as never,
});
const state = (facts: SmsPermissionFacts | null, senderOk = true) =>
  readClientTextConsentState({} as never, "s", { phone: "(604) 555-0123", sms_consent_at: "2026-02-01T10:00:00Z" }, deps(facts, senderOk));
describe("the chart's text-consent state", () => {
  it("a consent under v2 (booked on #1941's form): nothing shown", async () => {
    expect(await state({ ...base, consentVersion: { appointment_reminders: "appointment_sms_consent_v2" } })).toBeNull();
  });
  it.each([base, { ...base, purposes: [], unwordedConsent: true }])("a different client on the same number cannot start renewal", async (facts) => {
    const client = { id: "other", phone: base.phone, sms_consent_at: null };
    const rpc = vi.fn(async () => ({ data: "", error: null }));
    expect(await readClientTextConsentState({ rpc } as never, "s", client, deps(facts))).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    const stamped = { ...client, sms_consent_at: "2026-02-01T10:00:00Z" };
    expect(await readClientTextConsentState({ rpc } as never, "s", stamped, deps(facts))).toBe("needs_fresh_consent");
  });
  it("a row-only consent: needs_fresh_consent", async () => {
    expect(await state({ ...base, purposes: [], unwordedConsent: true })).toBe("needs_fresh_consent");
  });
  it("current consent, a STOP, never agreed, no approved sender, or a failed read: nothing shown", async () => {
    expect(await state({ ...base, consentVersion: { appointment_reminders: "appointment_sms_consent_v3" } })).toBeNull();
    expect(await state({ ...base, consentVersion: { appointment_reminders: "appointment_sms_consent_v2" }, keywords: [{ sender: A, lastStopAt: "2026-12-01T00:00:00Z", lastStartAt: null }] })).toBeNull();
    expect(await state({ ...base, purposes: [] })).toBeNull();
    expect(await state({ ...base, purposes: [], unwordedConsent: true }, false)).toBeNull();
    expect(await state(null)).toBeNull();
  });
});
describe("the chart card", () => {
  const html = (state: "needs_renewed_consent" | "needs_fresh_consent" | null, clientHasEmail = true) =>
    renderToStaticMarkup(createElement(TextConsentRequestCard, { clientId: "c1", state, clientHasEmail }));
  it("offers Request text consent with the paused state, and nothing when there is no state", () => {
    expect(html("needs_renewed_consent")).toContain("Texts paused: this client agreed to an earlier texting wording");
    expect(html("needs_renewed_consent")).toContain("Request text consent");
    expect(html("needs_fresh_consent")).toContain("has no recorded wording");
    expect(html(null)).toBe("");
    expect(html("needs_fresh_consent")).toContain('id="text-consent"');
  });
  it("a row-only consent that was not carried over reads as needing fresh consent", async () => {
    expect(await state({ ...base, purposes: [], unwordedConsent: true })).toBe("needs_fresh_consent");
  });
  it("without an email it explains instead of offering a button that cannot work", () => {
    expect(html("needs_renewed_consent", false)).not.toContain("Request text consent</button>");
    expect(html("needs_renewed_consent", false)).toContain("Add an email address");
  });
});
describe("a practitioner's withdrawal offers no consent request", () => {
  const paused = { ...base, purposes: [], unwordedConsent: true };
  const read = (client: { sms_opted_out_at: string | null; sms_opt_out_source: string | null }, facts: SmsPermissionFacts) => {
    const d = deps(facts);
    const factsSpy = vi.fn(d.facts as (...a: unknown[]) => unknown);
    return {
      run: () => readClientTextConsentState({} as never, "s", { phone: "(604) 555-0123", sms_consent_at: "2026-02-01T10:00:00Z", ...client }, { ...d, facts: factsSpy as never }),
      factsSpy,
    };
  };
  it("practitioner-withdrawn with a row-only consent: nothing shown, and the facts are not even read", async () => {
    for (const facts of [paused]) {
      for (const source of ["practitioner", "manual", null]) {
        const r = read({ sms_opted_out_at: "2026-11-01T00:00:00Z", sms_opt_out_source: source }, facts);
        expect(await r.run(), String(source)).toBeNull();
        expect(r.factsSpy).not.toHaveBeenCalled();
      }
    }
  });
  it("a Twilio-STOP stamp is unchanged: still read, and a START after it leaves the paused state", async () => {
    const stamp = "2026-11-01T00:00:00Z";
    const started = { ...paused, stampExplained: true, keywords: [{ sender: A, lastStopAt: stamp, lastStartAt: "2026-11-02T00:00:00Z" }] };
    const r = read({ sms_opted_out_at: stamp, sms_opt_out_source: "twilio_stop" }, started);
    expect(await r.run()).toBe("needs_fresh_consent");
    expect(r.factsSpy).toHaveBeenCalledOnce();
    const stopped = { ...paused, stampExplained: true, keywords: [{ sender: A, lastStopAt: stamp, lastStartAt: null }] };
    expect(await read({ sms_opted_out_at: stamp, sms_opt_out_source: "twilio_stop" }, stopped).run()).toBeNull();
  });
});
describe("the chart card (option A: no grace window)", () => {
  it("says texts are paused and offers the request", () => {
    const h = renderToStaticMarkup(createElement(TextConsentRequestCard, { clientId: "c1", state: "needs_fresh_consent", clientHasEmail: true }));
    expect(h).toContain("Texts paused: this client&#x27;s earlier text consent has no recorded wording");
    expect(h).toContain("Appointment messages go by email until the client agrees.");
    expect(h).not.toMatch(/continue through/);
  });
});

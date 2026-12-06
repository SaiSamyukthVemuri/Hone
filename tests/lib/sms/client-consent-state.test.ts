import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readClientTextConsentState } from "@/lib/sms/client-consent-state";
import type { SmsPermissionFacts } from "@/lib/sms/consent-ledger";

vi.mock("@/app/(app)/clients/[id]/sms-consent-request-actions", () => ({
  requestSmsConsentFormAction: async () => ({ ok: true }),
}));
const { TextConsentRequestCard } = await import("@/app/(app)/clients/[id]/TextConsentRequestCard");

// HON-93: the chart shows "Request text consent" only while texts are paused for want of a current agreement.
const A = "+16045550100";
const base: SmsPermissionFacts = { phone: "+16045550123", purposes: ["appointment_reminders"], unwordedConsent: false, keywords: [] };
const deps = (facts: SmsPermissionFacts | null, senderOk = true) => ({
  sender: (async () => (senderOk ? { ok: true, messagingServiceSid: "MG1", senderE164: A } : { ok: false, reason: "no_active_sender" })) as never,
  facts: (async () => (facts ? { ok: true, facts } : { ok: false })) as never,
});
const state = (facts: SmsPermissionFacts | null, senderOk = true) =>
  readClientTextConsentState({} as never, "s", { phone: "(604) 555-0123" }, deps(facts, senderOk));

describe("the chart's text-consent state", () => {
  it("a consent under renewal wording: needs_renewed_consent", async () => {
    expect(await state({ ...base, consentVersion: { appointment_reminders: "appointment_sms_consent_v2" } })).toBe("needs_renewed_consent");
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
  it("the Clients page's grace notice links each listed client to that card", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("app/(app)/clients/page.tsx", "utf8")).toContain("requestConsentHref={(id) => `/clients/${id}#text-consent`}");
  });
  it("a client on the legacy grace still reads as needing fresh consent (the grace keeps texts going; it is not consent)", async () => {
    expect(await state({ ...base, purposes: [], unwordedConsent: true })).toBe("needs_fresh_consent");
  });
  it("without an email it explains instead of offering a button that cannot work", () => {
    expect(html("needs_renewed_consent", false)).not.toContain("Request text consent</button>");
    expect(html("needs_renewed_consent", false)).toContain("Add an email address");
  });
});

// Codex P2 4818625810 on #1997: a PRACTITIONER's withdrawal (sms_opted_out_at with a non-Twilio source) is terminal for sending
// (passesConsentGate), and the client's agreement never clears it. Offering "agree again" would promise texts that can never resume.
describe("a practitioner's withdrawal offers no consent request", () => {
  const renewal = { ...base, consentVersion: { appointment_reminders: "appointment_sms_consent_v2" } };
  const read = (client: { sms_opted_out_at: string | null; sms_opt_out_source: string | null }, facts: SmsPermissionFacts) => {
    const d = deps(facts);
    const factsSpy = vi.fn(d.facts as (...a: unknown[]) => unknown);
    return {
      run: () => readClientTextConsentState({} as never, "s", { phone: "(604) 555-0123", ...client }, { ...d, facts: factsSpy as never }),
      factsSpy,
    };
  };

  it("practitioner-withdrawn, under renewal wording or with a row-only consent: nothing shown, and the facts are not even read", async () => {
    for (const facts of [renewal, { ...base, purposes: [], unwordedConsent: true }]) {
      for (const source of ["practitioner", "manual", null]) {
        const r = read({ sms_opted_out_at: "2026-11-01T00:00:00Z", sms_opt_out_source: source }, facts);
        expect(await r.run(), String(source)).toBeNull();
        expect(r.factsSpy).not.toHaveBeenCalled();
      }
    }
  });

  it("a Twilio-STOP stamp is unchanged: still read, and a START after it leaves the renewal state", async () => {
    const stamp = "2026-11-01T00:00:00Z";
    const started = { ...renewal, keywords: [{ sender: A, lastStopAt: stamp, lastStartAt: "2026-11-02T00:00:00Z" }] };
    const r = read({ sms_opted_out_at: stamp, sms_opt_out_source: "twilio_stop" }, started);
    expect(await r.run()).toBe("needs_renewed_consent");
    expect(r.factsSpy).toHaveBeenCalledOnce();
    const stopped = { ...renewal, keywords: [{ sender: A, lastStopAt: stamp, lastStartAt: null }] };
    expect(await read({ sms_opted_out_at: stamp, sms_opt_out_source: "twilio_stop" }, stopped).run()).toBeNull();
  });
});

// HON-93 release pack §1e problem 1: during the legacy-consent grace texts ARE going out, so the card must not say they are paused.
describe("the chart card during the legacy-consent grace", () => {
  const html = (graceUntilLabel: string | null) =>
    renderToStaticMarkup(createElement(TextConsentRequestCard, { clientId: "c1", state: "needs_fresh_consent", clientHasEmail: true, graceUntilLabel }));
  it("on grace: says texts continue until the date, never 'paused', and still offers the request", () => {
    const h = html("February 7, 2027");
    expect(h).toContain("Appointment texts continue through February 7, 2027 under this client’s earlier consent.");
    expect(h).toContain("After that, appointment messages go by email until the client agrees.");
    expect(h).not.toContain("Texts paused");
    expect(h).not.toContain("Appointment messages go by email until the client agrees.");
    expect(h).toContain("Request text consent");
  });
  it("off grace: unchanged", () => {
    const h = html(null);
    expect(h).toContain("Texts paused: this client&#x27;s earlier text consent has no recorded wording");
    expect(h).toContain("Appointment messages go by email until the client agrees.");
  });
  it("the chart page passes the grace date it read through the send path's verdict", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(page).toContain('graceUntilLabel={textConsent.graceUntil ? formatGraceLastDay(textConsent.graceUntil, studio.timezone || "UTC") : null}');
    // Privacy P.2: the header badge has the same time-zone fallback as the card and the renewal page.
    expect(page).toContain('<LegacyGraceBadge until={graceUntil} timeZone={studio.timezone || "UTC"} />');
  });
});

import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { PICKER_CONSENT_WORDING, PICKER_CONSENT_WORDING_TOLL_FREE, pickerVisibility } from "@/lib/sms/sender-picker-copy";
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const steps = await import("@/app/(app)/settings/integrations/text-messaging/SenderPickerSteps");
const fields = await import("@/app/(app)/settings/integrations/text-messaging/SetupFormFields");
const html = (el: unknown) => renderToStaticMarkup(el as ReactNode);
const CANDIDATE = { phoneNumber: "+12125550123", formatted: "(212) 555-0123", locality: "New York", region: "NY" };
describe("choose", () => {
  it("lists each candidate once, as a choice, and offers no purchase from the list itself", () => {
    const out = html(createElement(steps.PickerCandidates, { candidates: [CANDIDATE, { ...CANDIDATE, phoneNumber: "+12125550456", formatted: "(212) 555-0456" }] }));
    expect(out).toContain('data-picker-step="choose"');
    expect(out.match(/name="phoneNumber"/g)).toHaveLength(2);
    expect(out).toContain("(212) 555-0123");
    expect(out).toContain("New York, NY");
    expect(out).not.toContain("Use this number");
  });
});
describe("done and error", () => {
  it("a success is a status with the approval caveat", () => {
    const out = html(createElement(steps.PickerResult, { state: { ok: true, message: "Number set up and test text sent. Your studio's texts will start once the carrier approves this number." } }));
    expect(out).toContain('data-picker-step="done"');
    expect(out).toContain('role="status"');
  });
  it("a refusal is an alert", () => {
    const out = html(createElement(steps.PickerResult, { state: { ok: false, message: "Check the number and try again." } }));
    expect(out).toContain('data-picker-step="error"');
    expect(out).toContain('role="alert"');
  });
  it("nothing yet renders nothing", () => {
    expect(html(createElement(steps.PickerResult, { state: { ok: true, message: null } }))).toBe("");
  });
});
describe("already has a sender: one per studio", () => {
  it("a live sender gets a notice and no picker; an in-progress one gets a wait notice; an unread status offers nothing", () => {
    expect(pickerVisibility("live", "fake")).toBe("already_has_sender");
    expect(pickerVisibility("working", "fake")).toBe("in_progress");
    expect(pickerVisibility("unknown", "fake")).toBe("unavailable");
    for (const tone of ["none", "retired", "attention"]) {
      expect(pickerVisibility(tone, "fake")).toBe("picker");
      expect(pickerVisibility(tone, "live")).toBe("picker");
    }
  });
  it("review P3: with provisioning off (HONE_SMS_PROVISIONING_LIVE unset and no fake provider) the picker is never shown", () => {
    for (const tone of ["none", "retired", "attention"]) expect(pickerVisibility(tone, null)).toBe("provisioning_off");
    expect(pickerVisibility("live", null)).toBe("already_has_sender");
    const out = html(createElement(steps.PickerUnavailableNotice, { visibility: "already_has_sender" }));
    expect(out).toContain('data-picker-step="already-has-sender"');
    expect(out).toMatch(/one sending number/i);
    expect(out).not.toContain("<form");
  });
});
describe("the agreements", () => {
  const escape = (t: string) => t.replace(/'/g, "&#x27;");
  const agreements = (tollFree: boolean) => html(createElement(steps.PickerConsentFields, { tollFree, errors: {}, clear: () => {} }));
  it("asks for BOTH consent statements, unticked and required, in the wording the server records", () => {
    for (const [tollFree, wording] of [[false, PICKER_CONSENT_WORDING], [true, PICKER_CONSENT_WORDING_TOLL_FREE]] as const) {
      const out = agreements(tollFree);
      for (const [name, text] of [["consentTestText", wording.testText], ["consentClientsOptIn", wording.clientsOptIn]] as const) {
        const box = out.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? "";
        expect(box, name).toContain('type="checkbox"');
        expect(box, name).toContain('value="yes"');
        expect(box, name).toContain("required");
        expect(box, name).not.toContain("checked");
        expect(out).toContain(escape(text));
      }
    }
  });
  it("a toll-free number never promises the shared number", () => {
    expect(agreements(true)).not.toMatch(/shared number/i);
  });
});
describe("the texting name and support contact (Sam, 6 Dec, option A)", () => {
  const details = (sending: "own" | "shared", prefill: { displayName: string | null; helpContact: string | null }) =>
    html(createElement(fields.StudioDetailsFields, { sending, prefill, errors: {}, clear: () => {} })).replace(/&#x27;|&apos;/g, "'");
  it("prefills both values, shows them in an example text, and leaves the confirmation unticked", () => {
    const out = details("own", { displayName: "Willow Studio", helpContact: "care@willow.example" });
    expect(out).toMatch(/<input[^>]*maxLength="30"[^>]*name="smsDisplayName"[^>]*value="Willow Studio"/);
    expect(out).toMatch(/<input[^>]*name="helpContact"[^>]*value="care@willow.example"/);
    expect(out).toContain("Willow Studio: confirmed for Tuesday, March 10 at 2:00 PM. Do not reply here except STOP to opt out.");
    const box = out.match(/<input[^>]*name="confirmIdentity"[^>]*>/)![0];
    expect(box).toContain('type="checkbox"');
    expect(box).toContain("required");
    expect(box).not.toContain("checked");
  });
  it("own number: says ANYONE who texts HELP is shown the contact, and warns against a personal mobile", () => {
    const out = details("own", { displayName: null, helpContact: null });
    expect(out).toContain("Anyone who texts HELP to your studio's number is shown it.");
    expect(out).toContain("Don't use a personal mobile number: it would be shown publicly.");
    expect(out).toContain("show this support contact to anyone who texts HELP.");
  });
  it("shared number: makes no HELP promise, because Hone's own address answers there", () => {
    const out = details("shared", { displayName: null, helpContact: null });
    expect(out).not.toMatch(/HELP/);
    expect(out).toContain("Don't use a personal mobile number.");
  });
  it("no prefill means empty fields", () => {
    const out = details("own", { displayName: null, helpContact: null });
    expect(out).not.toMatch(/name="helpContact"[^>]*value="[^"]+"/);
    expect(out).not.toMatch(/name="smsDisplayName"[^>]*value="[^"]+"/);
  });
});

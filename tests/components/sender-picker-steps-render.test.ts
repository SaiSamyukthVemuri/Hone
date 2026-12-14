import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { PICKER_CONSENT_WORDING, pickerVisibility } from "@/lib/sms/sender-picker-copy";
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const steps = await import("@/app/(app)/settings/integrations/text-messaging/SenderPickerSteps");
const html = (el: unknown) => renderToStaticMarkup(el as ReactNode);
const PRICING = {
  asOf: "2026-12-06",
  lines: [
    { item: "Number (Twilio US local long code)", amount: "$1.15/month" },
    { item: "Brand registration", amount: "$4.50 one-time (Sole Proprietor or Low-Volume Standard); $46 one-time (Standard)" },
    { item: "Campaign vetting", amount: "$15 one-time" },
    { item: "Campaign", amount: "$1.50/month (Low-Volume Mixed) or $2/month (Sole Proprietor)" },
  ],
  note: "Carrier per-message fees are extra.",
  payer: "the studio",
};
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
describe("confirm", () => {
  const out = html(createElement(steps.PickerConfirm, { candidate: CANDIDATE, country: "US", areaCode: "212", pending: false, pricing: PRICING }));
  it("names the exact number and carries it, the country and the area code to the server", () => {
    expect(out).toContain('data-picker-step="confirm"');
    expect(out).toContain("(212) 555-0123");
    expect(out).toContain('name="phoneNumber" value="+12125550123"');
    expect(out).toContain('name="country" value="US"');
    expect(out).toContain('name="areaCode" value="212"');
  });
  it("asks for BOTH consent statements, unticked and required, in the wording the server records", () => {
    for (const [name, text] of [["consentTestText", PICKER_CONSENT_WORDING.testText], ["consentClientsOptIn", PICKER_CONSENT_WORDING.clientsOptIn]] as const) {
      const box = out.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? "";
      expect(box, name).toContain('type="checkbox"');
      expect(box, name).toContain('value="yes"');
      expect(box, name).toContain("required");
      expect(box, name).not.toContain("checked");
      expect(out).toContain(text.replace(/'/g, "&#x27;"));
    }
  });
  it("says texts to clients start only after carrier approval, and asks for the owner's own test number", () => {
    expect(out).toMatch(/carrier approves/i);
    expect(out).toContain('name="testDestination"');
    expect(out).toContain("Set up this number");
  });
  it("the connect form asks for the same two consents", () => {
    const connect = html(createElement(steps.PickerConsentFields));
    expect(connect).toContain('name="consentTestText"');
    expect(connect).toContain('name="consentClientsOptIn"');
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
describe("costs before the owner confirms (Sam, 6 Dec)", () => {
  const confirm = (pricing: typeof PRICING | (Omit<typeof PRICING, "payer"> & { payer: string | null })) =>
    html(createElement(steps.PickerConfirm, { candidate: CANDIDATE, country: "US", areaCode: "212", pending: false, pricing }));
  it("shows the exact number and each cost as its own line, the per-message note, the as-of date and who is charged", () => {
    const out = confirm(PRICING);
    expect(out).toContain("(212) 555-0123");
    const lines = out.match(/<li[^>]*data-cost-line[^>]*>[\s\S]*?<\/li>/g) ?? [];
    expect(lines).toHaveLength(4);
    for (const [i, l] of PRICING.lines.entries()) {
      expect(lines[i]).toContain(l.item);
      expect(lines[i]).toContain(l.amount);
    }
    expect(out).toContain("Carrier per-message fees are extra.");
    expect(out).toContain("2026-12-06");
    expect(out).toContain("Charged to: the studio");
    const button = out.match(/<button[^>]*type="submit"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(button).not.toMatch(/ disabled=""/);
  });
  it("with no payer configured: the confirm button is disabled and says 'Pricing not yet confirmed'", () => {
    const out = confirm({ ...PRICING, payer: null });
    const button = out.match(/<button[^>]*type="submit"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(button).toMatch(/disabled=""/);
    expect(button).toContain("Pricing not yet confirmed");
    expect(out).not.toContain("Charged to:");
    expect(out).toContain("$1.15/month");
  });
  it("the costs come from server config, not JSX literals", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["app/(app)/settings/integrations/text-messaging/SenderPickerSteps.tsx", "app/(app)/settings/integrations/text-messaging/SenderPicker.tsx"]) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/\$\d/);
    }
  });
});
describe("the texting name and support contact (Sam, 6 Dec, option A)", () => {
  it("prefills the contact from the studio's aftercare email but leaves the confirmation UNTICKED", async () => {
    const { PickerIdentityFields } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPickerSteps");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const html = renderToStaticMarkup(createElement(PickerIdentityFields, { helpContactPrefill: "care@willow.example", displayNamePrefill: "Willow Studio" }));
    expect(html).toMatch(/name="smsDisplayName"[^>]*maxLength="30"|maxLength="30"[^>]*name="smsDisplayName"/);
    expect(html).toMatch(/value="Willow Studio"/);
    expect(html).toMatch(/name="helpContact"[^>]*value="care@willow.example"|value="care@willow.example"[^>]*name="helpContact"/);
    const box = html.match(/<input[^>]*name="confirmIdentity"[^>]*\/>/)![0];
    expect(box).toMatch(/type="checkbox"/);
    expect(box).toMatch(/required=""/);
    expect(box).toMatch(/value="yes"/);
    expect(html).not.toMatch(/name="confirmIdentity"[^>]*checked/);
  });
  it("tells the owner the contact is shown to ANYONE who texts HELP, and warns against a personal mobile, in the hint and the tick line", async () => {
    const { PickerIdentityFields } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPickerSteps");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const html = renderToStaticMarkup(createElement(PickerIdentityFields, { helpContactPrefill: null, displayNamePrefill: null }))
      .replace(/&#x27;|&apos;/g, "'");
    expect(html).toContain("An email address or phone number. Anyone who texts HELP to your studio's number is shown it.");
    expect(html).toContain("Don't use a personal mobile number: it would be shown publicly.");
    expect(html).toContain("Use this name in my studio's texts, and show this support contact to anyone who texts HELP.");
  });
  it("the page prefills the contact from the post-care email only, never the owner's or the account's address", () => {
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    const prefill = page.slice(page.indexOf("identityPrefill={{"), page.indexOf("}}", page.indexOf("identityPrefill={{")));
    expect(prefill).toContain("helpContact: studio.postcare_contact_email ?? null,");
    expect(prefill).not.toMatch(/practitioner|user|owner|auth|account|\.email\b/i);
  });
  it("no prefill means empty fields, never another studio value", async () => {
    const { PickerIdentityFields } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPickerSteps");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const html = renderToStaticMarkup(createElement(PickerIdentityFields, { helpContactPrefill: null, displayNamePrefill: null }));
    expect(html).not.toMatch(/name="helpContact"[^>]*value="[^"]+"/);
    expect(html).not.toMatch(/name="smsDisplayName"[^>]*value="[^"]+"/);
  });
});

describe("HON-250: a toll-free number is set up without a test text", () => {
  it("the confirm step for a toll-free number shows the toll-free consent wording and no test number; a local number keeps both", async () => {
    const { renderToStaticMarkup: render } = await import("react-dom/server");
    const { createElement: h } = await import("react");
    const { PickerConfirm } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPickerSteps");
    const { PICKER_CONSENT_WORDING, PICKER_CONSENT_WORDING_TOLL_FREE } = await import("@/lib/sms/sender-picker-copy");
    const pricing = PRICING;
    const html = (phoneNumber: string, country: string) =>
      render(h(PickerConfirm, { candidate: { phoneNumber, formatted: phoneNumber, locality: null, region: null }, country, areaCode: null, pending: false, pricing }) as never);
    const escape = (t: string) => t.replace(/'/g, "&#x27;");
    const tollFree = html("+18445550123", "US");
    expect(tollFree).toContain(escape(PICKER_CONSENT_WORDING_TOLL_FREE.testText));
    expect(tollFree).toContain("from this number only after the carrier approves");
    expect(tollFree).toContain("shared number or by email");
    expect(tollFree).not.toContain(escape(PICKER_CONSENT_WORDING.testText));
    expect(tollFree).not.toContain('name="testDestination"');
    const local = html("+14165550123", "CA");
    expect(local).toContain(escape(PICKER_CONSENT_WORDING.testText));
    expect(local).toContain('name="testDestination"');
  });
});

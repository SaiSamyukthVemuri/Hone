import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import {
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_CONSENT_VERSION_FIELD,
  appointmentSmsConsentText,
  smsConsentWording,
} from "@/lib/sms/appointment-sms-copy";
import { heldConsentText } from "@/lib/sms/shared-number-hold";
const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
describe("stored consent wording = rendered consent wording", () => {
  const texts = ["Maple Test Studio", "  ", "O'Brien & Co", "Fern &lt; Co"].flatMap((s) => [appointmentSmsConsentText(s), heldConsentText(s)]);
  for (const text of texts) {
    it(`every stored line is rendered, in order: ${text.version}, "${text.label}"`, () => {
      const html = decode(renderToStaticMarkup(createElement(AppointmentSmsConsent, { text, checked: false, onChange: () => {} })));
      const spans = [...html.matchAll(/<span class="block"[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
      const stored = smsConsentWording(text).split("\n");
      expect(spans.slice(0, stored.length)).toEqual(stored);
    });
  }
  it("the booking form submits the wording it rendered", () => {
    const src = readFileSync("app/book/[slug]/PublicBookForm.tsx", "utf8");
    expect(src).toContain("fd.set(APPOINTMENT_SMS_CONSENT_VERSION_FIELD, smsConsentShown(smsConsentText));");
    expect(src).toContain("<AppointmentSmsConsent text={smsConsentText} ");
    expect(APPOINTMENT_SMS_CONSENT_VERSION_FIELD).toBe("sms_consent_version");
    expect(APPOINTMENT_SMS_CONSENT_VERSION).toMatch(/^[a-z0-9_]{1,64}$/);
  });
});

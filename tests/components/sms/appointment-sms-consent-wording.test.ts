import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import {
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_CONSENT_VERSION_FIELD,
  appointmentSmsConsentWording,
} from "@/lib/sms/appointment-sms-copy";
const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
describe("stored consent wording = rendered consent wording", () => {
  for (const studio of ["Maple Test Studio", "  ", "O'Brien & Co", "Fern &lt; Co"]) {
    it(`every stored line is rendered, in order, for studio "${studio}"`, () => {
      const html = decode(renderToStaticMarkup(createElement(AppointmentSmsConsent, { studioName: studio, checked: false, onChange: () => {} })));
      const spans = [...html.matchAll(/<span class="block"[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
      const stored = appointmentSmsConsentWording(studio).split("\n");
      expect(spans.slice(0, stored.length)).toEqual(stored);
    });
  }
  it("the booking form submits the version of the wording it rendered", () => {
    const src = readFileSync("app/book/[slug]/PublicBookForm.tsx", "utf8");
    expect(src).toContain("fd.set(APPOINTMENT_SMS_CONSENT_VERSION_FIELD, APPOINTMENT_SMS_CONSENT_VERSION);");
    expect(APPOINTMENT_SMS_CONSENT_VERSION_FIELD).toBe("sms_consent_version");
    expect(APPOINTMENT_SMS_CONSENT_VERSION).toMatch(/^[a-z0-9_]{1,64}$/);
  });
});

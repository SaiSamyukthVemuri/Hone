import { describe, expect, it } from "vitest";
import { PREVIEW_SOURCES, renderPreview } from "@/lib/email/render/preview";
import { TEMPLATE_KEYS, TEMPLATES } from "@/lib/email/render/registry";

const now = new Date("2026-12-17T15:00:00Z");
const studio = { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: null };
const timeLine = /\d{1,2}:\d{2}\s?(AM|PM) [A-Z]{2,5}\b/;
const takesAppointments = (key: (typeof TEMPLATE_KEYS)[number]) => TEMPLATES[key].fields.includes("appointment.date");

describe("a preview shows an appointment time only where the template can carry one", () => {
  const withoutAppointments = TEMPLATE_KEYS.filter((k) => !takesAppointments(k));
  it("covers templates without appointment fields", () => expect(withoutAppointments.length).toBeGreaterThan(0));
  for (const key of withoutAppointments) {
    for (const source of PREVIEW_SOURCES) {
      it(`${key} from ${source} shows no appointment date or time`, () => {
        const email = renderPreview({ templateKey: key, designKey: "hone_default", source, studio, test: false, assetOrigin: null, now });
        expect(email.text).not.toMatch(timeLine);
      });
    }
  }
  for (const key of TEMPLATE_KEYS.filter(takesAppointments)) {
    it(`${key} still shows the appointment time`, () => {
      const email = renderPreview({ templateKey: key, designKey: "hone_default", source: "studio", studio, test: false, assetOrigin: null, now });
      expect(email.text).toMatch(timeLine);
    });
  }
});

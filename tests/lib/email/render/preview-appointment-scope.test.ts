import { describe, expect, it, vi } from "vitest";
import type { EmailData } from "@/lib/email/render/types";

const seen = vi.hoisted(() => ({ data: [] as EmailData[] }));
vi.mock("@/lib/email/render/render", async (orig) => {
  const real = await orig<typeof import("@/lib/email/render/render")>();
  return { ...real, renderEmail: (input: Parameters<typeof real.renderEmail>[0]) => (seen.data.push(input.data), real.renderEmail(input)) };
});

const { PREVIEW_SOURCES, renderPreview } = await import("@/lib/email/render/preview");
const { TEMPLATE_KEYS, TEMPLATES } = await import("@/lib/email/render/registry");

const now = new Date("2026-12-17T15:00:00Z");
const studio = { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: null };
const takesAppointments = (key: (typeof TEMPLATE_KEYS)[number]) => TEMPLATES[key].fields.includes("appointment.date");
const previewData = (key: (typeof TEMPLATE_KEYS)[number], source: (typeof PREVIEW_SOURCES)[number]) => {
  renderPreview({ templateKey: key, designKey: "hone_default", source, studio, test: false, assetOrigin: null, now });
  return seen.data.at(-1)!;
};

describe("a preview carries an appointment only where the template can show one", () => {
  const withoutAppointments = TEMPLATE_KEYS.filter((k) => !takesAppointments(k));
  it("covers templates without appointment fields", () => expect(withoutAppointments.length).toBeGreaterThan(0));
  for (const key of withoutAppointments) {
    for (const source of PREVIEW_SOURCES) {
      it(`${key} from ${source} has no appointment`, () => expect(previewData(key, source).appointment).toBeNull());
    }
  }
  for (const key of TEMPLATE_KEYS.filter(takesAppointments)) {
    it(`${key} still has the sample appointment`, () => expect(previewData(key, "studio").appointment).not.toBeNull());
  }
});

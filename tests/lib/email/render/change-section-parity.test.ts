import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderEmail } from "@/lib/email/render/render";
import { renderPreview } from "@/lib/email/render/preview";
import { resolveTheme } from "@/lib/email/render/designs";
import { TEMPLATES } from "@/lib/email/render/registry";
import { SAMPLE_SCENARIO_KEYS } from "@/lib/email/render/sample-data";
import { clientEmailData } from "@/lib/email/render/send-data";

const now = new Date("2026-12-17T15:00:00Z");
const studio = { name: "Sample Studio", timezone: "America/Toronto" };
const appointment = { startsAt: new Date("2026-12-19T15:00:00Z"), endsAt: new Date("2026-12-19T15:30:00Z"), durationMinutes: 30, serviceName: "Electrolysis", practitionerName: "Avery" };
const CONTACT = "To change or cancel this appointment, please contact Sample Studio directly.";

function delivered(key: "booking_confirmation" | "appointment_reminder", actions: Record<string, string | null>) {
  return renderEmail({
    content: TEMPLATES[key].defaultContent(),
    theme: resolveTheme({ studioName: studio.name, global: { designKey: "minimal" } }),
    data: clientEmailData({ studio, clientName: "Jordan", appointment, bookingReference: "HN-1", actions }),
    now,
    assetOrigin: null,
  });
}

describe("the default 'Need to make a change?' section matches the built-in email", () => {
  it.each(["booking_confirmation", "appointment_reminder"] as const)("%s with no online change link tells the client to contact the studio, once", (key) => {
    const { html, text } = delivered(key, { manage: null, reschedule: null, cancel: null });
    expect(text.split(CONTACT)).toHaveLength(2);
    expect(html.split(CONTACT)).toHaveLength(2);
  });

  it.each(["booking_confirmation", "appointment_reminder"] as const)("%s with an online change link keeps the button text and no contact line", (key) => {
    const { text } = delivered(key, { reschedule: "https://hone.care/reschedule/t", cancel: "https://hone.care/cancel/t" });
    expect(text).toContain("Use the button above to review your options for rescheduling or cancelling.");
    expect(text).not.toContain(CONTACT);
  });

  it.each(SAMPLE_SCENARIO_KEYS)("the %s preview shows no deadline or fee line, since no delivered email carries one", (source) => {
    for (const key of ["booking_confirmation", "appointment_reminder"] as const) {
      const { text } = renderPreview({ templateKey: key, designKey: "minimal", source, studio: { name: "Sample Studio", timezone: "America/Toronto", contactEmail: null, address: null }, test: false, assetOrigin: null, now });
      expect(text).not.toMatch(/cancellation fee|cancel by|missed appointment may be charged|notice period/i);
    }
  });

  it("the editor does not promise deadline or fee lines", () => {
    const source = readFileSync("app/(app)/settings/messages/email-templates/TemplateEditor.tsx", "utf8");
    expect(source).not.toContain("added automatically from your cancellation settings");
  });
});

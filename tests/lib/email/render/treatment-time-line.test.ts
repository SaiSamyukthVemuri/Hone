import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderEmail } from "@/lib/email/render/render";
import { renderPreview } from "@/lib/email/render/preview";
import { resolveTheme } from "@/lib/email/render/designs";
import { TEMPLATES } from "@/lib/email/render/registry";
import { clientEmailData } from "@/lib/email/render/send-data";

const LINE = "Treatment time so far: 1h 35m · This will be session 4.";
const now = new Date("2026-12-17T15:00:00Z");
const studio = { name: "Sample Studio", timezone: "America/Toronto" };
const appointment = { startsAt: new Date("2026-12-19T15:00:00Z"), endsAt: new Date("2026-12-19T15:30:00Z"), durationMinutes: 30, serviceName: "Electrolysis", practitionerName: "Avery" };

function render(line: string | null, designKey: "hone_default" | "botanical" = "hone_default") {
  return renderEmail({
    content: TEMPLATES.booking_confirmation.defaultContent(),
    theme: resolveTheme({ studioName: studio.name, global: { designKey } }),
    data: clientEmailData({ studio, clientName: "Jordan", appointment, bookingReference: "HN-1", treatmentTimeLine: line }),
    now,
    assetOrigin: null,
  });
}

describe("the treatment-time line in published appointment emails", () => {
  it("sits at the end of the appointment details, in the built-in email's muted italic", () => {
    const { html, text } = render(LINE);
    const details = html.indexOf("Electrolysis");
    const line = html.indexOf(LINE.replace("·", "&middot;").replace("&middot;", "·"));
    expect(details).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(details);
    expect(html).toMatch(new RegExp(`<p style="[^"]*font-family:Georgia, serif; font-style:italic; color:#6B6B6B;[^"]*">${LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</p>`));
    expect(text.indexOf(LINE)).toBeGreaterThan(text.indexOf("Electrolysis"));
  });

  it("is absent when the studio has the line off", () => {
    const { html, text } = render(null);
    expect(text).not.toContain("Treatment time");
    expect(text).not.toContain("electrolysis session");
    expect(html).not.toContain("font-style:italic; color:#6B6B6B");
  });

  it("stays readable on a brand-coloured header", () => {
    const { html } = render(LINE, "botanical");
    expect(html).toContain(LINE);
  });

  it("is code-owned: no template offers it as an editable field", () => {
    for (const t of Object.values(TEMPLATES)) expect(t.fields.join(" ")).not.toMatch(/treatment/i);
  });
});

describe("the editor preview shows the line the same way", () => {
  const preview = (treatmentTime: boolean, key: "booking_confirmation" | "appointment_reminder" | "appointment_cancelled" = "booking_confirmation") =>
    renderPreview({ templateKey: key, designKey: "hone_default", source: "studio", studio: { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: null, treatmentTime }, test: false, assetOrigin: null, now });

  it("shows it on confirmations and reminders when the studio has it on", () => {
    for (const key of ["booking_confirmation", "appointment_reminder"] as const) {
      const { html, text } = preview(true, key);
      expect(text).toMatch(/Treatment time so far: .+ · This will be session \d+\./);
      expect(html).toContain("font-family:Georgia, serif; font-style:italic; color:#6B6B6B;");
    }
  });

  it("leaves it out when the studio has it off, and on emails that never carried it", () => {
    expect(preview(false).text).not.toContain("Treatment time");
    expect(preview(true, "appointment_cancelled").text).not.toContain("Treatment time");
  });

  it("the editor page tells the preview whether the studio has the line on", () => {
    const page = readFileSync("app/(app)/settings/messages/email-templates/page.tsx", "utf8");
    expect(page).toMatch(/treatmentTime: studio\.show_treatment_time_to_clients === true/);
  });
});

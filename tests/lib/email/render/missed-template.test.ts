import { describe, expect, it } from "vitest";
import { renderPreview } from "@/lib/email/render/preview";
import { TEMPLATES } from "@/lib/email/render/registry";

const studio = { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: "hello@sample.example" };
const NOW = new Date("2026-12-17T15:00:00Z");

describe("missed appointment template", () => {
  const r = renderPreview({ templateKey: "appointment_missed", designKey: "hone_default", source: "studio", studio, test: false, assetOrigin: null, now: NOW });

  it("is kind wording, a way to book again, and a subject with only the studio name", () => {
    expect(r.subject).toBe("We missed you at Sample Studio");
    expect(r.text).toMatch(/We missed you, \w+\./);
    expect(r.text).toContain("we'd be glad to find you a new time");
    expect(r.html).toContain("Book a new appointment");
  });

  it("never mentions a fee or manage links: a missed visit is not a booking to manage", () => {
    expect(r.text).not.toMatch(/fee|charge/i);
    expect(TEMPLATES.appointment_missed.actions).toEqual(["bookAgain", "managePreferences"]);
    expect(r.html).not.toContain("Manage appointment");
    expect(r.html).not.toContain("Add to calendar");
  });

});

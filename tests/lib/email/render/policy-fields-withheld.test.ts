import { describe, expect, it } from "vitest";
import { TEMPLATES } from "@/lib/email/render/registry";

describe("policy fields stay out of the field picker until every send path can fill them", () => {
  it("no template offers a policy field", () => {
    for (const [key, template] of Object.entries(TEMPLATES)) {
      expect(template.fields.filter((f) => f.startsWith("policy.")), key).toEqual([]);
    }
  });

  it("appointment templates keep their appointment and studio fields", () => {
    expect(TEMPLATES.appointment_cancelled.fields).toEqual(expect.arrayContaining(["client.firstName", "appointment.date", "studio.address"]));
  });
});

import { describe, expect, it } from "vitest";
import { TEMPLATE_KEYS, TEMPLATES } from "@/lib/email/render/registry";

describe("template registry metadata for the notification overview", () => {
  it.each(TEMPLATE_KEYS)("%s has a trigger summary and a required or optional label", (k) => {
    const d = TEMPLATES[k];
    expect(d.key).toBe(k);
    expect(d.trigger.trim().length).toBeGreaterThan(10);
    expect(d.trigger).not.toMatch(/[—_]/);
    expect(["required", "optional"]).toContain(d.requirement);
  });

  it("studio-chosen extras are optional; transactional notices are required", () => {
    expect(TEMPLATES.appointment_missed.requirement).toBe("optional");
    expect(TEMPLATES.booking_confirmation.requirement, "on by default, and the owner may switch it off").toBe("optional");
    expect(TEMPLATES.appointment_cancelled.requirement).toBe("required");
  });
});

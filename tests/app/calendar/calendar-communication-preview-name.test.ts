import { describe, expect, it } from "vitest";
import { buildPostcareEmail } from "@/lib/email/templates/postcare";
const code = (s: string) => s.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
describe("postcare preview and send use the same name", () => {
  it("the postcare email does not render the client's name today, so a preview and a send cannot differ by name", () => {
    const common = {
      studioName: "Synthetic Studio", studioEmail: null, practitionerName: null, serviceName: "Synthetic service",
      startsAt: new Date("2026-10-20T15:00:00Z"), timezone: "America/Toronto", aftercareText: "Synthetic aftercare",
      warningSignsText: null, productRecommendationsText: null, reviewUrl: null, reviewPromptText: null, bookingReference: "ABC123",
    } as Parameters<typeof buildPostcareEmail>[0];
    const withStored = buildPostcareEmail({ ...common, clientName: "Stored-Sentinel-Quill" });
    const withDisplay = buildPostcareEmail({ ...common, clientName: "Preferred-Sentinel-Fern" });
    expect(withStored.subject).toBe(withDisplay.subject);
    expect(withStored.text).toBe(withDisplay.text);
    expect(withStored.html).toBe(withDisplay.html);
    for (const sentinel of ["Stored-Sentinel-Quill", "Preferred-Sentinel-Fern"]) {
      expect(withStored.text + withStored.html + withStored.subject).not.toContain(sentinel);
    }
  });
});

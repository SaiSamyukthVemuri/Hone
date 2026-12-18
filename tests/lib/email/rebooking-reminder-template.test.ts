import { describe, expect, it } from "vitest";
import { buildRebookingReminderEmail } from "@/lib/email/templates/rebooking-reminder";

const props = {
  studioName: "Maple <Electrolysis>",
  bookingUrl: "https://app.test/book/maple",
  optOutUrl: "https://app.test/email-opt-out/abc.def",
};

describe("rebooking reminder email", () => {
  const e = buildRebookingReminderEmail(props);
  it("says time to book, names the studio and carries the booking and opt-out links", () => {
    expect(e.subject).toBe("Time to book your next visit at Maple <Electrolysis>");
    for (const body of [e.html, e.text]) {
      expect(body).toContain("Time to book your next visit");
      expect(body).toContain(props.bookingUrl);
      expect(body).toContain(props.optOutUrl);
    }
    expect(e.html).toContain("Maple &lt;Electrolysis&gt;");
    expect(e.html).not.toContain("Maple <Electrolysis>");
  });
  it("takes no treatment, service, practitioner, date or note input", () => {
    // The props type is the whole input: a new field would have to be added here on purpose.
    expect(Object.keys(props).sort()).toEqual(["bookingUrl", "optOutUrl", "studioName"]);
    for (const body of [e.subject, e.html, e.text]) {
      expect(body).not.toMatch(/treatment|session|appointment on|practitioner|\b20\d\d\b/i);
    }
  });
});

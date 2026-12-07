import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_FALLBACK, LEAKY_PRACTITIONERS, PRACTITIONER_EMAIL, expectNoPractitionerEmail } from "./practitioner-name-leak-helpers";

// HON-48. The "appointment updated" email names the appointment's (new)
// practitioner. A blank or email-shaped display name says "your practitioner"
// and never puts an email address in the subject, text or html. Synthetic data.

const sent = vi.hoisted(() => [] as Array<{ subject: string; html: string; text: string }>);
const practitioner = vi.hoisted(() => ({ display_name: "Synthetic Practitioner" as string | null }));

vi.mock("@/lib/email/send-appointment", () => ({
  sendEmailSafely: async (opts: { subject: string; html: string; text: string }) => {
    sent.push({ subject: opts.subject, html: opts.html, text: opts.text });
    return { ok: true, messageId: "synthetic" };
  },
}));
vi.mock("@/lib/booking/tokens", () => ({ generateCancellationToken: () => "tok_SYNTH" }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {} }));

import { notifyAppointmentMoved, type MoveNotificationKind } from "@/lib/email/notify-appointment-moved";

function admin() {
  const row = {
    id: "appt",
    starts_at: "2031-03-04T20:45:00Z",
    client: { name: "Synthetic Client", email: "client@synthetic.invalid" },
    service: { name: "Synthetic Consultation" },
    studio: { name: "Synthetic Studio", timezone: "America/Toronto", address: null, owner_email: null, postcare_contact_email: null },
    practitioner: { display_name: practitioner.display_name },
  };
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row, error: null }) };
  return { from: () => chain } as never;
}

const KINDS: MoveNotificationKind[] = ["reassigned", "moved_and_reassigned"];

describe("HON-48 appointment updated email: the practitioner is never named by email", () => {
  beforeEach(() => {
    sent.length = 0;
    practitioner.display_name = "Synthetic Practitioner";
  });

  for (const kind of KINDS) {
    it.each(LEAKY_PRACTITIONERS.filter(([label]) => label === "the practitioner's own email" || (kind === "reassigned" && label === "an email in mixed case")))(`${kind}: display name %s`, async (_label, displayName) => {
      practitioner.display_name = displayName;
      expect(await notifyAppointmentMoved(admin(), { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care", resultKind: kind })).toBe("sent");
      expectNoPractitionerEmail(sent[0]);
      expect(sent[0].text).toContain(CLIENT_FALLBACK);
      expect(sent[0].html).toContain(CLIENT_FALLBACK);
    });
  }

  it("a set display name is still used", async () => {
    await notifyAppointmentMoved(admin(), { appointmentId: "appt", studioId: "studio", appOrigin: "https://hone.care", resultKind: "reassigned" });
    expect(sent[0].text).toContain("Synthetic Practitioner");
    expect(sent[0].text).not.toContain(PRACTITIONER_EMAIL);
  });
});

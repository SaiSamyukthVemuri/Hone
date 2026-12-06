import { beforeEach, describe, expect, it, vi } from "vitest";
import { clientPreheader } from "@/lib/email/preheader";
import { plainTextPreview, previewLeaks, simulatedPreview } from "./helpers/email-preview";

const sent = vi.hoisted(() => [] as Array<{ subject: string; html: string; text: string }>);

vi.mock("@/lib/email/send-appointment", () => ({
  sendEmailSafely: async (opts: { subject: string; html: string; text: string }) => {
    sent.push({ subject: opts.subject, html: opts.html, text: opts.text });
    return { ok: true, messageId: "synthetic" };
  },
}));
vi.mock("@/lib/booking/tokens", () => ({ generateCancellationToken: () => "tok_SYNTH" }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {} }));

import { notifyAppointmentMoved, type MoveNotificationKind } from "@/lib/email/notify-appointment-moved";

const STUDIO_NAMES = ["Q", "Synthetic Studio"];

function admin(STUDIO: string) {
  const row = {
    id: "appt",
    starts_at: "2031-03-04T20:45:00Z",
    client: { name: "Zephyrine Synthetic-Client", email: "client@synthetic.invalid" },
    service: { name: "Synthetic Upper Lip Electrolysis" },
    studio: { name: STUDIO, timezone: "America/Toronto", owner_email: null, postcare_contact_email: null },
    practitioner: { display_name: "Synthetic Practitioner" },
  };
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: row, error: null }),
  };
  return { from: () => chain } as never;
}

describe.each(STUDIO_NAMES)("appointment moved email, studio %j: the preview names only the studio", (STUDIO) => {
  beforeEach(() => {
    sent.length = 0;
  });

  it.each<MoveNotificationKind>(["moved", "reassigned", "moved_and_reassigned"])("%s", async (kind) => {
    const status = await notifyAppointmentMoved(admin(STUDIO), {
      appointmentId: "appt",
      studioId: "studio",
      appOrigin: "https://hone.care",
      resultKind: kind,
    });
    expect(status).toBe("sent");
    expect(sent).toHaveLength(1);
    const { subject, html, text } = sent[0];
    const expected = clientPreheader(STUDIO);
    const preview = simulatedPreview(html);
    const rest = expected.startsWith(preview) ? "" : preview.startsWith(expected) ? preview.slice(expected.length) : null;
    expect(rest, preview).not.toBeNull();
    expect(previewLeaks(subject, rest ?? ""), preview).toEqual([]);
    expect(previewLeaks(subject, plainTextPreview(text)), text).toEqual([]);
    expect(text).toMatch(/Synthetic Upper Lip Electrolysis/);
  });
});

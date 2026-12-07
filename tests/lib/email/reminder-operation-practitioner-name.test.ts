import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_FALLBACK, PRACTITIONER_EMAIL, expectNoPractitionerEmail } from "./practitioner-name-leak-helpers";

// HON-48. The operation-governed 24h/2h reminder renders from a sealed
// projection that carries the practitioner's display name AND email. A blank or
// email-shaped display name says "your practitioner"; the email address never
// reaches the subject, text or html. Synthetic data, no provider call.

function projection(practitioner: { display_name: string | null; email: string | null } | null) {
  return {
    appointment: { id: "appointment", studio_id: "studio", client_id: "client", status: "confirmed", starts_at: "2026-10-23T12:00:00.000Z", ends_at: "2026-10-23T13:00:00.000Z", duration_minutes: 60, service_id: null, practitioner_id: practitioner ? "practitioner" : null },
    client: { id: "client", name: "Synthetic Client", email: "client@harness.local" },
    studio: { id: "studio", name: "Synthetic Studio", address: null, slug: "synthetic-studio", timezone: "America/Toronto", owner_email: "owner@harness.local", postcare_contact_email: null, show_treatment_time_to_clients: false, send_24h_reminders: true, send_2h_reminders: true, send_intake_reminders: true, client_cancellation_enabled: true, client_reschedule_enabled: true },
    service: null,
    practitioner: practitioner ? { id: "practitioner", ...practitioner } : null,
    treatmentTime: null, intake: null, attachments: null,
  };
}

async function render(practitioner: { display_name: string | null; email: string | null } | null, purpose: "reminder_24h" | "reminder_2h") {
  const { parseEmailOperationRender } = await import("@/lib/email/operation-state");
  const { buildAppointmentEmailOperationPayload } = await import("@/lib/email/send-appointment");
  const parsed = parseEmailOperationRender(projection(practitioner));
  expect(parsed).not.toBeNull();
  return buildAppointmentEmailOperationPayload(parsed!, purpose, "appointment", "both", undefined, true)!;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://example.invalid");
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "synthetic-appointment-secret-32-bytes");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("HON-48 operation reminder: the practitioner is never named by email", () => {
  for (const purpose of ["reminder_24h"] as const) {
    it.each([["the practitioner's own email", PRACTITIONER_EMAIL]] as const)(`${purpose}: display name %s`, async (_label, displayName) => {
      const payload = await render({ display_name: displayName, email: PRACTITIONER_EMAIL }, purpose);
      expectNoPractitionerEmail({ subject: payload.subject, text: payload.text, html: payload.html });
      expect(payload.text).toContain(CLIENT_FALLBACK);
    });
  }

  it("a set display name is still used", async () => {
    const payload = await render({ display_name: "Ana", email: PRACTITIONER_EMAIL }, "reminder_24h");
    expect(payload.text).toContain("with Ana");
    expect(payload.text).not.toContain(CLIENT_FALLBACK);
  });

  it("an appointment with no practitioner names none", async () => {
    const payload = await render(null, "reminder_24h");
    expect(payload.text).not.toContain(CLIENT_FALLBACK);
  });
});

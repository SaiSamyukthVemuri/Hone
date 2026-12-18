import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fallback: true,
  sms: { ok: true, messageSid: "SM-synthetic" } as Record<string, unknown>,
  ensure: vi.fn<(params: Record<string, unknown>) => Promise<{ id: string; url: string }>>(async () => ({ id: "intake-1", url: "https://synthetic.example.test/intake/t" })),
  emailed: vi.fn<(admin: unknown, intakeId: string) => Promise<void>>(async () => undefined),
  clientEmail: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({
  practitioner: { id: "A", role: "owner", active: true, display_name: "Owner A", email: "a@example.test" },
  studio: { studio_managed_appointments: false, id: "studio", timezone: "America/Toronto", practitioner_capacity_enabled: true,
    default_appointment_duration_minutes: 60, buffer_minutes: 0, send_confirmation_emails: true, send_confirmation_sms: true,
    confirmation_email_fallback: h.fallback, notify_practitioner_on_new_booking: false },
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc: async () => ({ data: [{ result: "created", appointment_id: "appointment" }], error: null }),
}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (table: string) => {
  const query: Record<string, unknown> = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => {
      if (table === "services") return { data: { id: "service", default_duration_minutes: 60 }, error: null };
      if (table === "clients") return { data: { id: "client", name: "Synthetic Client", email: "client@example.test", phone: "+15555550123", sms_consent_at: "2026-01-01T00:00:00Z", sms_opted_out_at: null }, error: null };
      if (table === "appointments") return { data: { id: "appointment", client_id: "client", practitioner_id: "A", starts_at: "2099-01-01T15:00:00.000Z" }, error: null };
      return { data: { id: "A", studio_id: "studio", active: true, display_name: "Owner A", email: "a@example.test" }, error: null };
    },
  };
  return query;
} }) }));
vi.mock("@/lib/booking/slots", () => ({ INTERNAL_SLOT_PACKING: {}, getAvailableSlots: async () => [{ start: "2099-01-01T15:00:00.000Z", end: "2099-01-01T16:00:00.000Z" }] }));
vi.mock("@/lib/booking/appointment-token", () => ({ generateAppointmentToken: () => "synthetic", hashAppointmentToken: () => "hash" }));
vi.mock("@/lib/booking/tokens", () => ({ generateCancellationToken: () => "synthetic" }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://synthetic.example.test" }));
vi.mock("@/lib/intake/queries", () => ({ ensureIntakeForClient: h.ensure, stampIntakeLinkEmailed: h.emailed }));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: h.clientEmail,
  sendBookingNotificationToPractitioner: vi.fn(),
  recordEmailAttempt: vi.fn(), logEmailFailure: vi.fn(),
  sendCancellationEmail: vi.fn(), sendPostcareToClient: vi.fn(),
}));
vi.mock("@/lib/sms/send-appointment", () => ({ sendBookingConfirmationSmsToClient: vi.fn(async () => h.sms) }));

import { bookAppointmentForClientAction } from "@/app/(app)/calendar/actions";

function book() {
  const form = new FormData();
  for (const [key, value] of Object.entries({ client_id: "client", service_id: "service", starts_at: "2099-01-01T15:00:00.000Z", practitioner_id: "A" })) form.set(key, value);
  return bookAppointmentForClientAction(form);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.fallback = true;
  h.sms = { ok: true, messageSid: "SM-synthetic" };
});

describe("confirmation in text-or-email mode keeps intake email metadata truthful", () => {
  it("a confirmation that went by text records the intake link as not emailed", async () => {
    expect(await book()).toEqual({ ok: true, appointmentId: "appointment" });
    expect(h.clientEmail).not.toHaveBeenCalled();
    expect(h.ensure).toHaveBeenCalledWith(expect.objectContaining({ emailed: false }));
    expect(h.emailed).not.toHaveBeenCalled();
  });

  it("a confirmation that fell back to email records the intake link as emailed once the email went", async () => {
    h.sms = { ok: false, skipped: true, reason: "client_no_consent" };
    await book();
    expect(h.clientEmail).toHaveBeenCalledWith(expect.objectContaining({ intakeUrl: "https://synthetic.example.test/intake/t" }));
    expect(h.ensure).toHaveBeenCalledWith(expect.objectContaining({ emailed: false }));
    expect(h.emailed).toHaveBeenCalledTimes(1);
    expect(h.emailed).toHaveBeenCalledWith(expect.anything(), "intake-1");
  });

  it("a fallback email that failed does not record the intake link as emailed", async () => {
    h.sms = { ok: false, skipped: true, reason: "client_no_consent" };
    h.clientEmail.mockResolvedValueOnce({ ok: false, error: "synthetic", retryable: false } as never);
    await book();
    expect(h.emailed).not.toHaveBeenCalled();
  });

  it("control: email-and-text mode records the link as emailed when the link is issued, as today", async () => {
    h.fallback = false;
    await book();
    expect(h.clientEmail).toHaveBeenCalledTimes(1);
    expect(h.ensure).toHaveBeenCalledWith(expect.objectContaining({ emailed: true }));
    expect(h.emailed).not.toHaveBeenCalled();
  });
});

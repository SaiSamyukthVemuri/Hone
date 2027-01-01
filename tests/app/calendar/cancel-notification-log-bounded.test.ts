import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCancellationEmail } from "@/lib/email/templates/appointment";
import { CLIENT_FALLBACK, LEAKY_CALL_SITE, PRACTITIONER_EMAIL, expectNoPractitionerEmail } from "../../lib/email/practitioner-name-leak-helpers";
const { PHONE, EMAIL } = vi.hoisted(() => ({ PHONE: "+1 555 010 0199", EMAIL: "leak.probe@example.test" }));
const state = vi.hoisted(() => ({
  sendCancellationEmail: vi.fn<(params: Record<string, unknown>) => Promise<unknown>>(),
  practitioner: { id: "p-1", display_name: "Synthetic Ana" as string | null, email: "ana@example.test", role: "owner" },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// HON-248: cancelling an appointment tells the client by email only. Every SMS entry point is wrapped so any call is recorded.
const smsCalls = vi.hoisted(() => [] as string[]);
const recordSms = vi.hoisted(() => (mod: Record<string, unknown>, prefix: string) =>
  Object.fromEntries(Object.entries(mod).map(([k, v]) => [k, typeof v === "function"
    ? (...a: unknown[]) => { smsCalls.push(`${prefix}.${k}`); return (v as (...x: unknown[]) => unknown)(...a); }
    : v])));
vi.mock("@/lib/sms/send-appointment", async (orig) => recordSms(await orig(), "send-appointment"));
vi.mock("@/lib/sms/twilio", async (orig) => recordSms(await orig(), "twilio"));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: state.practitioner,
    studio: { id: "s-1", slug: "synthetic", timezone: "America/Los_Angeles" },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: async () => ({ data: "cancelled", error: null }) }),
}));
vi.mock("@/lib/supabase/server", () => {
  const rows: Record<string, unknown> = {
    appointments: { client_id: "c-1", starts_at: "2031-05-12T19:00:00Z", duration_minutes: 30, service_id: "sv-1" },
    clients: { name: "Synthetic Client", email: EMAIL },
    services: { name: "Synthetic Service" },
  };
  return {
    createClient: async () => ({
      from: (table: string) => {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        };
        return q;
      },
    }),
  };
});
vi.mock("@/lib/email/send-appointment", () => ({
  logEmailFailure: vi.fn(),
  recordEmailAttempt: vi.fn(),
  sendBookingConfirmationToClient: vi.fn(),
  sendBookingNotificationToPractitioner: vi.fn(),
  sendCancellationEmail: state.sendCancellationEmail,
  sendPostcareToClient: vi.fn(),
}));
import { cancelAppointmentAction } from "@/app/(app)/calendar/actions";
function form(): FormData {
  const fd = new FormData();
  fd.set("appointment_id", "a-1");
  return fd;
}
function logged(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls
    .map((args: unknown[]) =>
      args
        .map((a: unknown) =>
          a instanceof Error ? `${a.name}|${a.message}|${a.stack ?? ""}` : typeof a === "string" ? a : JSON.stringify(a),
        )
        .join(" "),
    )
    .join("\n");
}
let errorSpy: { mock: { calls: unknown[][] }; mockClear: () => void; mockRestore: () => void };
beforeEach(() => {
  state.sendCancellationEmail.mockReset();
  state.practitioner.display_name = "Synthetic Ana";
  state.practitioner.email = "ana@example.test";
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorSpy.mockRestore());
describe("client cancel notification failure log (MSG-LOG-RAW-ERROR)", () => {
  it("a thrown error quoting a phone and email never reaches the log; the cancel still succeeds", async () => {
    state.sendCancellationEmail.mockRejectedValue(new Error(`Invalid recipient: ${PHONE} / ${EMAIL}`));
    await expect(cancelAppointmentAction(form())).resolves.toEqual({ ok: true });
    expect(state.sendCancellationEmail).toHaveBeenCalledTimes(1);
    const out = logged(errorSpy);
    expect(out).not.toContain(PHONE);
    expect(out).not.toMatch(/555\D{0,3}010|010\D?0199|5550100199/);
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain("Invalid recipient");
    expect(out).toContain("client_cancel_notification_email_failed");
    for (const call of errorSpy.mock.calls) {
      for (const arg of call) expect(arg).not.toBeInstanceOf(Error);
    }
  });
  it("logs a closed error name, and folds an unknown name into 'other'", async () => {
    state.sendCancellationEmail.mockRejectedValueOnce(new TypeError(`fetch failed for ${EMAIL}`));
    await cancelAppointmentAction(form());
    expect(logged(errorSpy)).toMatch(/"error_name":"TypeError"/);
    errorSpy.mockClear();
    const custom = new Error("x");
    custom.name = `Leak ${EMAIL}`;
    state.sendCancellationEmail.mockRejectedValueOnce(custom);
    await cancelAppointmentAction(form());
    const out = logged(errorSpy);
    expect(out).toMatch(/"error_name":"other"/);
    expect(out).not.toContain(EMAIL);
  });
  it("a thrown non-Error (string or object) is logged as its kind only", async () => {
    state.sendCancellationEmail.mockRejectedValueOnce(`raw ${PHONE}`);
    await cancelAppointmentAction(form());
    state.sendCancellationEmail.mockRejectedValueOnce({ to: EMAIL, message: PHONE });
    await cancelAppointmentAction(form());
    const out = logged(errorSpy);
    expect(out).toMatch(/"error_name":"non_error"/);
    expect(out).not.toContain(PHONE);
    expect(out).not.toContain(EMAIL);
  });
  it("HON-248: a practitioner's cancellation sends no text, only email", async () => {
    smsCalls.length = 0;
    await expect(cancelAppointmentAction(form())).resolves.toEqual({ ok: true });
    expect(state.sendCancellationEmail).toHaveBeenCalled();
    expect(smsCalls).toEqual([]);
  });
  it("no log line when the send resolves", async () => {
    state.sendCancellationEmail.mockResolvedValue({ ok: true });
    await expect(cancelAppointmentAction(form())).resolves.toEqual({ ok: true });
    expect(logged(errorSpy)).not.toContain("client_cancel_notification_email_failed");
  });
});
describe("HON-48 cancellation: the client email never names the cancelling practitioner by email", () => {
  it.each(LEAKY_CALL_SITE)("display name %s", async (_label, displayName) => {
    state.practitioner.display_name = displayName;
    state.practitioner.email = PRACTITIONER_EMAIL;
    state.sendCancellationEmail.mockResolvedValue({ ok: true });
    await expect(cancelAppointmentAction(form())).resolves.toEqual({ ok: true });
    const params = state.sendCancellationEmail.mock.calls[0][0];
    expect(params.isClient).toBe(true);
    expect(params.actorName).toBe(CLIENT_FALLBACK);
    expectNoPractitionerEmail(buildCancellationEmail({
      recipientName: "Synthetic Client", clientName: null, studioName: "Synthetic Studio", serviceName: "Synthetic Service",
      durationMinutes: 30, startsAt: new Date("2031-05-12T19:00:00Z"), timezone: "America/Los_Angeles",
      actorName: params.actorName as string, actorRole: "owner", reason: null, isClient: true, bookingReference: "REF1",
    } as Parameters<typeof buildCancellationEmail>[0]));
  });
  it("a set display name is still used", async () => {
    state.sendCancellationEmail.mockResolvedValue({ ok: true });
    await cancelAppointmentAction(form());
    expect(state.sendCancellationEmail.mock.calls[0][0].actorName).toBe("Synthetic Ana");
  });
});

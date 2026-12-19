import { describe, expect, it, vi } from "vitest";
import {
  sendMissedAppointmentEmailOnMark,
  shouldSendMissedEmail,
} from "@/app/(app)/calendar/missed-appointment-send";
import { noShowEmailFlagOn } from "@/lib/email/no-show-email-flag";

const APPT = "00000000-0000-4000-8000-0000000000a1";
const STUDIO = "00000000-0000-4000-8000-0000000000b1";
const ON = { HONE_NO_SHOW_EMAIL_ENABLED: "true" };

function adminWith(row: Record<string, unknown> | null, absent: string[] = []) {
  let cols = "";
  const query = {
    select: vi.fn((c?: string) => { cols = c ?? ""; return query; }),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(async () => {
      const missing = absent.find((c) => new RegExp(`\\b${c}\\b`).test(cols));
      return missing
        ? { data: null, error: { code: "42703", message: `column studios_1.${missing} does not exist` } }
        : { data: row, error: null };
    }),
  };
  return { from: vi.fn(() => query), query } as never as {
    from: ReturnType<typeof vi.fn>;
    query: typeof query;
  };
}

function row(over: Record<string, unknown> = {}) {
  return {
    id: APPT,
    status: "no_show",
    no_show_email_sent_at: null,
    client: { name: "Jordan Sample", email: "jordan@example.test" },
    studio: { id: STUDIO, name: "Sample Studio", slug: "sample-studio", send_no_show_followup: true },
    ...over,
  };
}

describe("missed-appointment email flag", () => {
  it("is off unless the variable is exactly true", () => {
    expect(noShowEmailFlagOn({})).toBe(false);
    expect(noShowEmailFlagOn({ HONE_NO_SHOW_EMAIL_ENABLED: "1" })).toBe(false);
    expect(noShowEmailFlagOn({ HONE_NO_SHOW_EMAIL_ENABLED: "TRUE" })).toBe(false);
    expect(noShowEmailFlagOn(ON)).toBe(true);
  });
});

describe("shouldSendMissedEmail", () => {
  const base = { flagOn: true, studioSetting: true, status: "no_show", sentAt: null, clientEmail: "a@example.test" };
  it("sends only when every condition holds", () => {
    expect(shouldSendMissedEmail(base)).toEqual({ ok: true });
    expect(shouldSendMissedEmail({ ...base, flagOn: false })).toEqual({ ok: false, reason: "skipped_flag" });
    expect(shouldSendMissedEmail({ ...base, studioSetting: false })).toEqual({ ok: false, reason: "skipped_setting" });
    expect(shouldSendMissedEmail({ ...base, studioSetting: null })).toEqual({ ok: false, reason: "skipped_setting" });
    expect(shouldSendMissedEmail({ ...base, status: "confirmed" })).toEqual({ ok: false, reason: "skipped_not_no_show" });
    expect(shouldSendMissedEmail({ ...base, sentAt: "2026-12-01T10:00:00Z" })).toEqual({ ok: false, reason: "skipped_already_sent" });
    expect(shouldSendMissedEmail({ ...base, clientEmail: "  " })).toEqual({ ok: false, reason: "skipped_no_email" });
  });
});

describe("sendMissedAppointmentEmailOnMark", () => {
  it("does not touch the database or the sender while the flag is off", async () => {
    const admin = adminWith(row());
    const send = vi.fn();
    const out = await sendMissedAppointmentEmailOnMark(admin as never, APPT, STUDIO, { env: {}, send });
    expect(out).toBe("skipped_flag");
    expect(admin.from).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends once and records the attempt when the flag and the studio setting are on", async () => {
    const admin = adminWith(row());
    const send = vi.fn<(args: Record<string, unknown>) => Promise<{ ok: true }>>(async () => ({ ok: true as const }));
    const record = vi.fn(async () => {});
    const out = await sendMissedAppointmentEmailOnMark(admin as never, APPT, STUDIO, {
      env: ON, send: send as never, record, origin: "https://app.example.test",
    });
    expect(out).toBe("sent");
    expect(admin.query.eq).toHaveBeenCalledWith("studio_id", STUDIO);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      appointmentId: APPT,
      clientEmail: "jordan@example.test",
      rebookUrl: "https://app.example.test/book/sample-studio",
    });
    expect(record).toHaveBeenCalledWith(admin, APPT, "no_show", true);
  });

  it("never resends after a successful send, so undo and re-mark stay silent", async () => {
    const send = vi.fn();
    const out = await sendMissedAppointmentEmailOnMark(adminWith(row({ no_show_email_sent_at: "2026-12-01T10:00:00Z" })) as never, APPT, STUDIO, {
      env: ON, send,
    });
    expect(out).toBe("skipped_already_sent");
    expect(send).not.toHaveBeenCalled();
  });

  it("records a failed send without stamping it sent", async () => {
    const admin = adminWith(row());
    const record = vi.fn(async () => {});
    const out = await sendMissedAppointmentEmailOnMark(admin as never, APPT, STUDIO, {
      env: ON, send: vi.fn(async () => ({ ok: false as const, reason: "provider_error" })) as never, record, origin: "https://x.test",
    });
    expect(out).toBe("failed");
    expect(record).toHaveBeenCalledWith(admin, APPT, "no_show", false);
  });

  it("stays silent when the studio has not switched it on", async () => {
    const send = vi.fn();
    const out = await sendMissedAppointmentEmailOnMark(adminWith(row({ studio: { id: STUDIO, name: "Sample Studio", slug: "s", send_no_show_followup: false } })) as never, APPT, STUDIO, {
      env: ON,
      send,
    });
    expect(out).toBe("skipped_setting");
    expect(send).not.toHaveBeenCalled();
  });

  it("never throws into the mark action", async () => {
    const admin = { from: () => { throw new Error("boom"); } };
    const out = await sendMissedAppointmentEmailOnMark(admin as never, APPT, STUDIO, { env: ON });
    expect(out).toBe("threw");
  });
});

describe("the missed-appointment email names the appointment", () => {
  it("passes the visit's time, length, service and practitioner to the sender", async () => {
    const admin = adminWith(row({
      starts_at: "2026-12-20T15:00:00.000Z", ends_at: "2026-12-20T16:00:00.000Z", duration_minutes: 60,
      service: { name: "Electrolysis" }, practitioner: { display_name: "Avery" },
      studio: { id: STUDIO, name: "Sample Studio", slug: "sample-studio", timezone: "America/Toronto", send_no_show_followup: true },
    }));
    const send = vi.fn<(p: Record<string, unknown>) => Promise<{ ok: true }>>(async () => ({ ok: true as const }));
    await sendMissedAppointmentEmailOnMark(admin as never, APPT, STUDIO, { env: ON, send: send as never, record: vi.fn() as never, origin: "https://app.example" });
    const select = String((admin.query.select.mock.calls[0] as unknown[])[0]);
    for (const col of ["starts_at", "ends_at", "duration_minutes", "timezone"]) expect(select).toContain(col);
    expect(send.mock.calls[0][0]).toMatchObject({
      appointment: { startsAt: new Date("2026-12-20T15:00:00.000Z"), endsAt: new Date("2026-12-20T16:00:00.000Z"), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: "Avery" },
    });
  });
});

describe("the missed-appointment email and the studio's location", () => {
  it("loads the studio address and who may see it, and hands both to the email", async () => {
    const admin = adminWith(row({ studio: { id: STUDIO, name: "Sample Studio", slug: "sample-studio", send_no_show_followup: true, address: "12 Sample Lane", address_visibility: "both" } }));
    const send = vi.fn<(p: { studio: unknown }) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
    await sendMissedAppointmentEmailOnMark(admin as never, APPT, STUDIO, { env: ON, send: send as never, record: vi.fn() as never, origin: "https://app.example" });
    const embed = String((admin.query.select.mock.calls[0] as unknown[])[0]).match(/studio:studios\(([^)]*)\)/)![1]!.split(",").map((c) => c.trim());
    expect(embed).toEqual(expect.arrayContaining(["address", "address_visibility"]));
    expect(send.mock.calls[0]![0].studio).toMatchObject({ address: "12 Sample Lane", address_visibility: "both" });
  });
});

describe("the missed-appointment email on a database without the newer studio settings", () => {
  it("still loads and sends, with the address and the booking link", async () => {
    const absent = ["address_visibility", "studio_managed_appointments", "client_portal_enabled"];
    const admin = adminWith(row({ studio: { id: STUDIO, name: "Sample Studio", slug: "sample-studio", send_no_show_followup: true, address: "12 Sample Lane" } }), absent);
    const send = vi.fn<(p: { studio: Record<string, unknown>; rebookUrl: string }) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
    const outcome = await sendMissedAppointmentEmailOnMark(admin as never, APPT, STUDIO, { env: ON, send: send as never, record: vi.fn() as never, origin: "https://app.example" });
    expect(outcome).toBe("sent");
    const input = send.mock.calls[0]![0];
    expect(input.studio).toMatchObject({ address: "12 Sample Lane" });
    for (const column of absent) expect(input.studio[column]).toBeUndefined();
    expect(input.rebookUrl).toBe("https://app.example/book/sample-studio");
  });
});


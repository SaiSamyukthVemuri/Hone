import { describe, expect, it, vi } from "vitest";
import {
  sendMissedAppointmentEmailOnMark,
  shouldSendMissedEmail,
} from "@/app/(app)/calendar/missed-appointment-send";
import { noShowEmailFlagOn } from "@/lib/email/no-show-email-flag";

const APPT = "00000000-0000-4000-8000-0000000000a1";
const STUDIO = "00000000-0000-4000-8000-0000000000b1";
const ON = { HONE_NO_SHOW_EMAIL_ENABLED: "true" };

function adminWith(row: Record<string, unknown> | null) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(async () => ({ data: row, error: null })),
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
    const out = await sendMissedAppointmentEmailOnMark(APPT, STUDIO, { env: {}, admin: admin as never, send });
    expect(out).toBe("skipped_flag");
    expect(admin.from).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends once and records the attempt when the flag and the studio setting are on", async () => {
    const admin = adminWith(row());
    const send = vi.fn<(args: Record<string, unknown>) => Promise<{ ok: true }>>(async () => ({ ok: true as const }));
    const record = vi.fn(async () => {});
    const out = await sendMissedAppointmentEmailOnMark(APPT, STUDIO, {
      env: ON, admin: admin as never, send: send as never, record, origin: "https://app.example.test",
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
    const out = await sendMissedAppointmentEmailOnMark(APPT, STUDIO, {
      env: ON, admin: adminWith(row({ no_show_email_sent_at: "2026-12-01T10:00:00Z" })) as never, send,
    });
    expect(out).toBe("skipped_already_sent");
    expect(send).not.toHaveBeenCalled();
  });

  it("records a failed send without stamping it sent", async () => {
    const admin = adminWith(row());
    const record = vi.fn(async () => {});
    const out = await sendMissedAppointmentEmailOnMark(APPT, STUDIO, {
      env: ON, admin: admin as never, send: vi.fn(async () => ({ ok: false as const, reason: "provider_error" })) as never, record, origin: "https://x.test",
    });
    expect(out).toBe("failed");
    expect(record).toHaveBeenCalledWith(admin, APPT, "no_show", false);
  });

  it("stays silent when the studio has not switched it on", async () => {
    const send = vi.fn();
    const out = await sendMissedAppointmentEmailOnMark(APPT, STUDIO, {
      env: ON,
      admin: adminWith(row({ studio: { id: STUDIO, name: "Sample Studio", slug: "s", send_no_show_followup: false } })) as never,
      send,
    });
    expect(out).toBe("skipped_setting");
    expect(send).not.toHaveBeenCalled();
  });

  it("never throws into the mark action", async () => {
    const admin = { from: () => { throw new Error("boom"); } };
    const out = await sendMissedAppointmentEmailOnMark(APPT, STUDIO, { env: ON, admin: admin as never });
    expect(out).toBe("threw");
  });
});

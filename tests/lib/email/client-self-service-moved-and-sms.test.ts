import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const sent = vi.hoisted(() => [] as Array<{ html: string; text: string }>);
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@hone.care>",
  getResendTransport: () => ({
    emails: {
      send: async (payload: { html: string; text: string }) => {
        sent.push(payload);
        return { data: { id: "00000000-0000-4000-8000-0000000000e1" }, error: null };
      },
    },
  }),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "synthetic-secret-for-hmac-tests-only-0123456789");
const { notifyAppointmentMoved } = await import(
  "@/lib/email/notify-appointment-moved"
);
const { smsManageUrlFor } = await import("@/lib/sms/send-appointment");
const ORIGIN = "https://app.example.invalid";
function fakeAdmin(studioRow: Record<string, unknown> | null, studioError: { code: string } | null = null) {
  return {
    rpc: vi.fn(async (name: string): Promise<{ data: unknown; error: null }> => {
      if (name === "claim_client_notice_email") {
        return { data: { id: "00000000-0000-4000-8000-0000000000d1", recovery: false }, error: null };
      }
      if (name === "settle_email_message") return { data: "settled", error: null };
      throw new Error("Unexpected RPC");
    }),
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          if (table === "studios") return { data: studioRow, error: studioError };
          return {
            data: {
              id: "00000000-0000-4000-8000-0000000000a1",
              client_id: "00000000-0000-4000-8000-0000000000c1",
              starts_at: "2031-03-04T15:00:00Z",
              client: { name: "Synthetic Client", email: "client@example.invalid" },
              service: { name: "Synthetic Service" },
              studio: { name: "Synthetic Studio", timezone: "America/Toronto", owner_email: "owner@example.invalid", postcare_contact_email: null },
              practitioner: null,
            },
            error: null,
          };
        },
      };
      return chain;
    },
  };
}
async function moved(studioRow: Record<string, unknown> | null, studioError: { code: string } | null = null) {
  sent.length = 0;
  const admin = fakeAdmin(studioRow, studioError);
  const status = await notifyAppointmentMoved(admin as never, {
    appointmentId: "00000000-0000-4000-8000-0000000000a1",
    studioId: "00000000-0000-4000-8000-000000000047",
    committed: { clientId: "00000000-0000-4000-8000-0000000000c1", startsAt: "2031-03-04T15:00:00+00:00" },
    appOrigin: ORIGIN,
  });
  expect(admin.rpc.mock.calls).toEqual([
    ["claim_client_notice_email", {
      p_studio_id: "00000000-0000-4000-8000-000000000047", p_subject_id: "00000000-0000-4000-8000-0000000000a1",
      p_client_id: "00000000-0000-4000-8000-0000000000c1", p_recipient: "client@example.invalid",
      p_starts_at: "2031-03-04T15:00:00Z", p_purpose: "appointment_reschedule",
      p_recovery: null, p_phone: null, p_phone_hashes: null, p_key_ids: null,
    }],
    ["settle_email_message", {
      p_message_id: "00000000-0000-4000-8000-0000000000d1", p_outcome: "accepted",
      p_provider_email_id: "00000000-0000-4000-8000-0000000000e1", p_provider_error: null, p_skip_reason: null,
    }],
  ]);
  expect(sent).toHaveLength(1);
  const m = sent[0];
  return { status, both: m ? `${m.html}\n${m.text}` : "" };
}
beforeEach(() => {
  sent.length = 0;
});
describe("staff 'appointment moved' email", () => {
  it("does not claim a later change or another client's move", async () => {
    const admin = fakeAdmin({ id: "s" });
    for (const committed of [
      { clientId: "00000000-0000-4000-8000-0000000000c2", startsAt: "2031-03-04T15:00:00Z" },
      { clientId: "00000000-0000-4000-8000-0000000000c1", startsAt: "2031-03-05T15:00:00Z" },
    ]) {
      expect(await notifyAppointmentMoved(admin as never, {
        appointmentId: "00000000-0000-4000-8000-0000000000a1",
        studioId: "00000000-0000-4000-8000-000000000047",
        appOrigin: ORIGIN, committed,
      })).toBe("degraded");
    }
    expect(admin.rpc).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });
  it("does not deliver the update on an unavailable subject or an already claimed move", async () => {
    const admin = fakeAdmin({ id: "s" });
    admin.rpc.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ data: null, error: null });
    const input = {
      appointmentId: "00000000-0000-4000-8000-0000000000a1",
      studioId: "00000000-0000-4000-8000-000000000047",
      appOrigin: ORIGIN,
    };
    expect(await notifyAppointmentMoved(admin as never, input)).toBe("degraded");
    expect(await notifyAppointmentMoved(admin as never, input)).toBe("degraded");
    expect(sent).toHaveLength(0);
    expect(admin.rpc).toHaveBeenCalledTimes(2);
  });
  it("DEFAULT (no policy columns): Reschedule and manage links, exactly as before", async () => {
    const r = await moved({ id: "s", name: "Synthetic Studio" });
    expect(r.status).toBe("sent");
    expect(r.both).toContain(`${ORIGIN}/reschedule/`);
    expect(r.both).toContain(`${ORIGIN}/manage/`);
    expect(r.both).toContain("Manage or reschedule:");
  });
  it("rescheduling off: manage link only, no reschedule link", async () => {
    const r = await moved({ id: "s", name: "Synthetic Studio", client_reschedule_enabled: false });
    expect(r.status).toBe("sent");
    expect(r.both).not.toContain("/reschedule/");
    expect(r.both).toContain(`${ORIGIN}/manage/`);
  });
  it("all off: still delivered, with the contact line and no link", async () => {
    const r = await moved({
      id: "s",
      name: "Synthetic Studio",
      client_reschedule_enabled: false,
      client_cancellation_enabled: false,
      client_portal_enabled: false,
    });
    expect(r.status).toBe("sent");
    expect(r.both).not.toMatch(/\/(manage|reschedule)\//);
    expect(r.both).toContain("Please contact Synthetic Studio directly.");
    expect(r.both).toContain("Synthetic Service");
  });
  it("an UNREADABLE policy withdraws every link but still delivers the update", async () => {
    const silence = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await moved(null, { code: "57014" });
    silence.mockRestore();
    expect(r.status).toBe("sent");
    expect(r.both).not.toMatch(/\/(manage|reschedule)\//);
  });
});
describe("SMS manage line", () => {
  const URL = `${ORIGIN}/manage/T`;
  it("DEFAULT (no policy columns): the manage line is kept", () => {
    expect(smsManageUrlFor({}, URL)).toBe(URL);
  });
  it.each([
    [{ studio_managed_appointments: true }, null],
    [{ client_cancellation_enabled: false }, URL],
    [{ client_reschedule_enabled: false }, URL],
    [{ client_portal_enabled: false }, URL],
    [{ client_cancellation_enabled: false, client_reschedule_enabled: false }, URL],
    [{ client_cancellation_enabled: false, client_reschedule_enabled: false, client_portal_enabled: false }, null],
  ])("%o -> %s", (flags, expected) => {
    expect(smsManageUrlFor(flags, URL)).toBe(expected);
  });
});

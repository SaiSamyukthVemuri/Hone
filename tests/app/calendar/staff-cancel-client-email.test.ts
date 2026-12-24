import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  send: vi.fn<(params: Record<string, unknown>) => Promise<unknown>>(),
  alerts: [] as unknown[],
  client: null as Record<string, unknown> | null,
  columns: [] as string[],
  rpcResult: "cancelled",
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: unknown) => { state.alerts.push(a); } }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p-1", display_name: "Synthetic Ana", email: "ana@example.test", role: "owner" },
    studio: { id: "s-1", slug: "synthetic", timezone: "America/Toronto" },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: async () => ({ data: state.rpcResult, error: null }) }),
}));
vi.mock("@/lib/notifications/appointment-cancel-notification", () => ({ recordAppointmentCancelNotifications: async () => undefined }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const q = {
        select: (columns: string) => { if (table === "clients") state.columns.push(columns); return q; },
        eq: () => q,
        maybeSingle: async () => ({
          data: table === "clients" ? state.client
            : table === "appointments" ? { client_id: "c-1", starts_at: "2031-05-12T19:00:00Z", duration_minutes: 30, service_id: null }
              : null,
          error: null,
        }),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/email/send-appointment", () => ({
  logEmailFailure: vi.fn(),
  recordEmailAttempt: vi.fn(),
  sendBookingConfirmationToClient: vi.fn(),
  sendBookingNotificationToPractitioner: vi.fn(),
  sendCancellationEmail: state.send,
  sendPostcareToClient: vi.fn(),
}));

import { cancelAppointmentAction } from "@/app/(app)/calendar/actions";

function cancel() {
  const fd = new FormData();
  fd.set("appointment_id", "a-1");
  return cancelAppointmentAction(fd);
}

beforeEach(() => {
  state.send.mockReset().mockResolvedValue({ ok: true });
  state.alerts = [];
  state.columns = [];
  state.client = { name: "Synthetic Client", email: "client@example.test", pending_email: null };
  state.rpcResult = "cancelled";
});

describe("staff cancelling from the calendar", () => {
  it.each(["timeout", "provider_rejected", "not_configured"])("tells staff and raises one alert when the client email fails (%s)", async (error) => {
    state.send.mockResolvedValue({ ok: false, error, retryable: false });
    expect(await cancel()).toEqual({ ok: true, clientEmail: "unconfirmed" });
    expect(state.alerts).toEqual([expect.objectContaining({
      severity: "warning", event: "staff_cancellation_client_email_unconfirmed", studioId: "s-1", appointmentId: "a-1",
      safeDetails: { channel: "email", recipient_role: "client", reason: error },
    })]);
    expect(JSON.stringify(state.alerts)).not.toContain("client@example.test");
  });

  it("tells staff when the client could not be read", async () => {
    state.client = null;
    expect(await cancel()).toEqual({ ok: true, clientEmail: "unconfirmed" });
    expect(state.alerts).toHaveLength(1);
  });

  it("emails a client whose address is still pending", async () => {
    state.client = { name: "Synthetic Client", email: null, pending_email: "pending@example.test" };
    expect(await cancel()).toEqual({ ok: true });
    expect(state.columns[0]).toContain("pending_email");
    expect(state.send.mock.calls.map((c) => c[0].to)).toEqual(["pending@example.test"]);
  });

  it("stays quiet for a client with no address and for a repeat cancellation", async () => {
    state.client = { name: "Synthetic Client", email: null, pending_email: null };
    expect(await cancel()).toEqual({ ok: true });
    state.rpcResult = "already_cancelled";
    expect(await cancel()).toEqual({ ok: true });
    expect(state.send).not.toHaveBeenCalled();
    expect(state.alerts).toEqual([]);
  });
});

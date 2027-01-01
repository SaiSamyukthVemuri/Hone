import { beforeEach, describe, expect, it, vi } from "vitest";

const { EMAIL } = vi.hoisted(() => ({ EMAIL: "leak.probe@example.test" }));
const ID = "a0000000-0000-4000-8000-000000000004";
const state = vi.hoisted(() => ({
  claim: { data: null, error: null } as { data: unknown; error: unknown } | "slow",
  provider: vi.fn(), alerts: vi.fn(), rpc: vi.fn(), readError: false, client: null as Record<string, unknown> | null,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/sms/appointment-change-jobs", () => ({ scheduleAppointmentChangeSms: vi.fn() }));
vi.mock("@/lib/notifications/appointment-cancel-notification", () => ({ recordAppointmentCancelNotifications: vi.fn() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: state.alerts }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "studio@harness.local", resend: null, getResendTransport: () => ({ emails: { send: state.provider } }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p-1", display_name: "Synthetic Ana", email: "ana@example.test", role: "owner" },
    studio: { id: "s-1", name: "Synthetic Studio", slug: "synthetic", timezone: "America/Toronto" },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: state.rpc }) }));
vi.mock("@/lib/supabase/server", () => {
  const rows: Record<string, unknown> = {
    appointments: { client_id: "c-1", starts_at: "2031-05-12T19:00:00Z", duration_minutes: 30, service_id: null },
    get clients() { return state.client; },
  };
  return { createClient: async () => ({ from: (table: string) => {
    const q = { select: () => q, eq: () => q,
      maybeSingle: async () => state.readError ? { data: null, error: { code: "08006" } } : { data: rows[table] ?? null, error: null } };
    return q;
  } }) };
});
import { cancelAppointmentAction } from "@/app/(app)/calendar/actions";

function cancel() {
  const form = new FormData();
  form.set("appointment_id", ID);
  return cancelAppointmentAction(form);
}
const claimed = { data: { id: "a0000000-0000-0000-0000-000000000001", recovery: false }, error: null };

describe("staff learn when a cancelled client was not emailed", () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    state.readError = false;
    state.client = { name: "Synthetic Client", email: EMAIL };
    log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.provider.mockResolvedValue({ data: { id: "b0000000-0000-0000-0000-000000000002" }, error: null });
    state.rpc.mockImplementation((name: string) => {
      if (name === "practitioner_cancel_appointment") return Promise.resolve({ data: "cancelled", error: null });
      if (name !== "claim_client_notice_email") return Promise.resolve({ data: "settled", error: null });
      return state.claim === "slow" ? new Promise(() => {}) : Promise.resolve(state.claim);
    });
  });
  const claims = () => state.rpc.mock.calls.filter(([name]) => name === "claim_client_notice_email").length;

  it("says nothing more when the email went out", async () => {
    state.claim = claimed;
    expect(await cancel()).toEqual({ ok: true });
    expect(state.provider).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.flat().join()).not.toContain("email_send_failed");
  });

  it.each(["error", "slow"])("keeps the cancellation, tells staff and logs without client data on a claim %s", async (kind) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state.claim = kind === "slow" ? "slow" : { data: null, error: { code: "08006", message: EMAIL } };
    const result = cancel();
    await vi.advanceTimersByTimeAsync(2_600);
    expect(await result).toEqual({ ok: true, clientEmail: "not_sent" });
    expect(state.provider).not.toHaveBeenCalled();
    expect(claims()).toBe(1);
    const out = log.mock.calls.flat().join("\n");
    expect(out).toMatch(/"event":"email_send_failed","emailType":"cancellation"/);
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain("Synthetic Client");
  });

  it("does not report a closed notice as a failed email", async () => {
    state.claim = { data: null, error: null };
    expect(await cancel()).toEqual({ ok: true, clientEmail: "closed" });
    expect(state.provider).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join()).not.toContain("email_send_failed");
  });

  it("calls a provider outcome it cannot know unconfirmed and never sends twice", async () => {
    state.claim = claimed;
    state.provider.mockRejectedValue(new Error("socket hang up " + EMAIL));
    expect(await cancel()).toEqual({ ok: true, clientEmail: "unconfirmed" });
    expect(state.provider).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.flat().join()).toContain("email_send_failed");
  });

  it("calls a provider refusal not sent", async () => {
    state.claim = claimed;
    state.provider.mockResolvedValue({ data: null, error: { statusCode: 422, name: "validation_error", message: EMAIL } });
    expect(await cancel()).toEqual({ ok: true, clientEmail: "not_sent" });
    expect(log.mock.calls.flat().join()).not.toContain(EMAIL);
  });

  it("tells staff when the saved cancellation could not be read back for its email", async () => {
    state.readError = true;
    expect(await cancel()).toEqual({ ok: true, clientEmail: "not_sent" });
    expect(log.mock.calls.flat().join()).toContain("email_send_failed");
  });

  it.each([null, EMAIL])("keeps the cancellation and says there is no confirmed address (pending address %s)", async (pending_email) => {
    state.client = { name: "Synthetic Client", email: null, pending_email };
    expect(await cancel()).toEqual({ ok: true, clientEmail: "no_address" });
    expect(claims()).toBe(0);
    expect(state.provider).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join()).not.toContain("email_send_failed");
  });

  it("does not blame the address when the client could not be found", async () => {
    state.client = null;
    expect(await cancel()).toEqual({ ok: true, clientEmail: "not_sent" });
  });
});

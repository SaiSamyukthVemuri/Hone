import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const APPT = "1a0c1a2e-1111-4222-8333-444455556666";
const m = vi.hoisted(() => ({ rpc: vi.fn(), expire: vi.fn(), rows: {} as Record<string, unknown>, role: "owner" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", user_id: "u", role: m.role }, studio: { id: "s" } }),
}));
vi.mock("@/lib/billing/visit-payments", () => ({ visitHasSplitMoney: async () => false }));
vi.mock("@/lib/billing/prepared-charge-expiry", () => ({ expireStalePreparedCharges: m.expire }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: m.rpc,
    from(table: string) {
      const q: Record<string, unknown> = {};
      for (const k of ["select", "eq", "order", "limit"]) q[k] = () => q;
      q.maybeSingle = async () => ({ data: m.rows[table] ?? null, error: null });
      return q;
    },
  }),
}));
const { loadAppointmentRepairStateAction, revertAppointmentOutcomeAction } = await import("@/app/(app)/calendar/appointment-repair-actions");
const { AppointmentOutcomeRepair } = await import("@/app/(app)/calendar/AppointmentOutcomeRepair");

const REASON =
  "This visit has a cancellation or no-show fee, so its outcome cannot be changed. If this page lets you cancel, close or fully refund the fee, do that first. If it is still being processed, wait. If this message stays, contact support.";

beforeEach(() => {
  vi.resetAllMocks();
  m.role = "owner";
  m.rows = { appointments: { status: "no_show" }, appointment_audit: { created_at: new Date().toISOString() } };
  m.expire.mockResolvedValue({ ok: true, expired: 0 });
});

describe("undoing an outcome whose fee is prepared, in progress or charged", () => {
  it("the page shows the reason and no button", async () => {
    m.rpc.mockResolvedValue({ data: "manual_fee", error: null });
    const repairState = await loadAppointmentRepairStateAction(APPT);
    expect(repairState).toEqual({ repairable: false, reason: REASON });
    const html = renderToStaticMarkup(createElement(AppointmentOutcomeRepair, { appointmentId: APPT, status: "no_show", repairState }));
    expect(html).toContain(REASON);
    expect(html).not.toContain("<button");
  });

  it("a press from an older page gets the same reason", async () => {
    m.rpc.mockResolvedValue({ data: "blocked_manual_fee", error: null });
    expect(await revertAppointmentOutcomeAction({ appointmentId: APPT, expectedStatus: "no_show", reason: "Marked by mistake" })).toEqual({ ok: false, error: REASON });
  });

  it.each(["no_show", "cancelled", "completed"])("a %s visit whose prepared fee of either kind expired is offered again", async (status) => {
    m.rows.appointments = { status };
    for (const expiredReason of ["no_show_fee", "late_cancellation_fee"]) {
      m.rpc.mockReset().mockResolvedValueOnce({ data: "manual_fee", error: null }).mockResolvedValueOnce({ data: null, error: null });
      m.expire.mockReset().mockImplementation(async (_admin, scope) => ({ ok: true, expired: scope.studioId === "s" && scope.appointmentId === APPT && scope.chargeReason === expiredReason ? 1 : 0 }));
      expect(await loadAppointmentRepairStateAction(APPT)).toEqual({ repairable: true });
    }
  });

  it("is offered when another open page closed the expired fee first", async () => {
    m.rpc.mockReset().mockResolvedValueOnce({ data: "manual_fee", error: null }).mockResolvedValueOnce({ data: null, error: null });
    m.expire.mockResolvedValue({ ok: true, expired: 0 });
    expect(await loadAppointmentRepairStateAction(APPT)).toEqual({ repairable: true });
  });

  it("a practitioner who is not the owner closes nothing", async () => {
    m.role = "practitioner";
    m.rpc.mockResolvedValue({ data: "manual_fee", error: null });
    expect(await loadAppointmentRepairStateAction(APPT)).toEqual({ repairable: false, reason: REASON });
    expect(m.expire).not.toHaveBeenCalled();
  });

  it("a visit without a fee expires nothing", async () => {
    m.rpc.mockResolvedValue({ data: null, error: null });
    expect(await loadAppointmentRepairStateAction(APPT)).toEqual({ repairable: true });
    expect(m.expire).not.toHaveBeenCalled();
  });
});

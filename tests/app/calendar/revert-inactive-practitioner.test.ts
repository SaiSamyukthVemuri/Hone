import { beforeEach, describe, expect, it, vi } from "vitest";

const APPT = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";
const ANN = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";

const ctx = vi.hoisted(() => ({
  rpc: [] as { name: string; args: Record<string, unknown> }[],
  revertResult: "ok" as unknown,
  blocking: null as string | null,
  appt: null as Record<string, unknown> | null,
  practitioners: [] as Record<string, unknown>[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/billing/visit-payments", () => ({ visitHasSplitMoney: async () => false }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: OWNER, role: "owner", active: true, user_id: "55555555-5555-4555-8555-555555555555" },
    studio: { id: "studio-1" },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const k of ["select", "eq", "order", "limit"]) chain[k] = () => chain;
      chain.maybeSingle = async () => {
        if (table === "appointments") return { data: ctx.appt, error: null };
        if (table === "appointment_audit") return { data: { created_at: new Date(Date.now() - 3600e3).toISOString() }, error: null };
        return { data: null, error: null };
      };
      chain.then = (resolve: (v: unknown) => unknown) =>
        resolve({ data: table === "practitioners" ? ctx.practitioners : [], error: null });
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      ctx.rpc.push({ name, args });
      if (name === "appointment_has_blocking_dependents") return { data: ctx.blocking, error: null };
      return { data: ctx.revertResult, error: null };
    },
  }),
}));

import { loadAppointmentRepairStateAction, revertAppointmentOutcomeAction } from "@/app/(app)/calendar/appointment-repair-actions";

const future = () => new Date(Date.now() + 5 * 864e5).toISOString();
const past = () => new Date(Date.now() - 2 * 3600e3).toISOString();

beforeEach(() => {
  ctx.rpc.length = 0;
  ctx.revertResult = "ok";
  ctx.blocking = null;
  ctx.appt = { status: "cancelled", starts_at: future(), practitioner_id: GONE };
  ctx.practitioners = [
    { id: OWNER, display_name: "Olive", email: null, active: true, role: "owner" },
    { id: ANN, display_name: "Ann", email: null, active: true, role: "practitioner" },
    { id: GONE, display_name: "Gil", email: null, active: false, role: "practitioner" },
  ];
});

describe("restoring an appointment whose practitioner has left (Sam, 17 Dec)", () => {
  it("the repair state asks for a replacement and offers only active practitioners", async () => {
    const state = await loadAppointmentRepairStateAction(APPT);
    expect(state).toEqual({
      repairable: true,
      replacement: {
        formerName: "Gil",
        options: [
          { id: ANN, displayName: "Ann" },
          { id: OWNER, displayName: "Olive" },
        ],
      },
    });
  });
  it("a past appointment, or one on an active practitioner, needs no replacement", async () => {
    ctx.appt = { status: "completed", starts_at: past(), practitioner_id: GONE };
    expect(await loadAppointmentRepairStateAction(APPT)).toEqual({ repairable: true });
    ctx.appt = { status: "cancelled", starts_at: future(), practitioner_id: ANN };
    expect(await loadAppointmentRepairStateAction(APPT)).toEqual({ repairable: true });
  });
  it("the chosen replacement is passed to the command in the same call", async () => {
    const out = await revertAppointmentOutcomeAction({
      appointmentId: APPT, expectedStatus: "cancelled", reason: "Cancelled by mistake today", replacementPractitionerId: ANN,
    });
    expect(out).toEqual({ ok: true });
    const call = ctx.rpc.find((c) => c.name === "revert_appointment_outcome")!;
    expect(call.args).toMatchObject({ p_appointment_id: APPT, p_expected_status: "cancelled", p_replacement_practitioner_id: ANN });
  });
  it("without a replacement the call is unchanged, and a malformed one is refused before the command", async () => {
    await revertAppointmentOutcomeAction({ appointmentId: APPT, expectedStatus: "cancelled", reason: "Cancelled by mistake today" });
    expect(ctx.rpc.find((c) => c.name === "revert_appointment_outcome")!.args).not.toHaveProperty("p_replacement_practitioner_id");
    ctx.rpc.length = 0;
    const bad = await revertAppointmentOutcomeAction({
      appointmentId: APPT, expectedStatus: "cancelled", reason: "Cancelled by mistake today", replacementPractitionerId: "nope",
    });
    expect(bad.ok).toBe(false);
    expect(ctx.rpc.find((c) => c.name === "revert_appointment_outcome")).toBeUndefined();
  });
  it("the command's refusals read as plain sentences", async () => {
    const run = () => revertAppointmentOutcomeAction({ appointmentId: APPT, expectedStatus: "cancelled", reason: "Cancelled by mistake today" });
    ctx.revertResult = "practitioner_inactive";
    expect(await run()).toEqual({
      ok: false,
      error: "The practitioner on this appointment is no longer on the team. Choose who will see this client, then restore it.",
    });
    ctx.revertResult = "invalid_replacement";
    expect(await run()).toEqual({ ok: false, error: "That practitioner is not available. Choose another practitioner." });
    ctx.revertResult = "not_eligible";
    expect(await run()).toEqual({ ok: false, error: "That practitioner does not offer this service. Choose another practitioner." });
    ctx.revertResult = "outside_availability";
    expect(await run()).toEqual({ ok: false, error: "That practitioner is not working at this appointment's time. Choose another practitioner." });
    ctx.revertResult = "replacement_not_needed";
    expect(await run()).toEqual({ ok: false, error: "This appointment changed while you were looking at it. Refresh and try again." });
  });
});

describe("the restore panel says why a replacement is needed", () => {
  it("shows the former practitioner's name and the plain reason, with no em dash", async () => {
    vi.doMock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { AppointmentOutcomeRepair } = await import("@/app/(app)/calendar/AppointmentOutcomeRepair");
    const html = renderToStaticMarkup(
      createElement(AppointmentOutcomeRepair, {
        appointmentId: APPT,
        status: "cancelled",
        repairState: { repairable: true, replacement: { formerName: "Gil", options: [{ id: ANN, displayName: "Ann" }] } },
      }),
    );
    expect(html).toContain('data-testid="outcome-repair-replacement-note"');
    expect(html).toContain("Gil is no longer on the team. Choose who will see this client when you restore it.");
    expect(html).not.toContain("—");
  });
});

it("a finished visit with an insurance claim says why it stays finished and what to do instead", async () => {
  ctx.appt = { status: "completed", starts_at: past(), practitioner_id: ANN };
  ctx.blocking = "insurance_claim";
  expect(await loadAppointmentRepairStateAction(APPT)).toEqual({
    repairable: false,
    reason: "An insurance claim was prepared for this visit, so it stays finished. Close the claim and book the client again.",
  });
});

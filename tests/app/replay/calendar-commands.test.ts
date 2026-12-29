import { beforeEach, expect, it, vi } from "vitest";
import * as admin from "@/lib/supabase/admin-server";
import { replayPair } from "../../helpers/replay";
import { markAppointmentNoShowAction, setVisitAftercareAction } from "@/app/(app)/calendar/actions";
import { revertAppointmentOutcomeAction, setAppointmentNotesAction } from "@/app/(app)/calendar/appointment-repair-actions";
import { supersedeAppointmentSettlementAction } from "@/app/(app)/appointment-settlement-actions";

const studio = { id: "studio" };
const practitioner = { id: "owner", user_id: "user", active: true, role: "owner" };
const appointmentId = "10000000-0000-4000-8000-000000000001";
const reason = "Synthetic correction";
const scoped = { p_studio_id: studio.id, p_appointment_id: appointmentId };
const actor = { ...scoped, p_actor_user_id: practitioner.user_id };
const rpc = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ studio, practitioner }) }));
vi.spyOn(admin, "createAdminClient").mockImplementation(() => ({ rpc }) as unknown as ReturnType<typeof admin.createAdminClient>);
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/billing/visit-payments", () => ({ visitHasSplitMoney: async () => false }));

beforeEach(() => { rpc.mockReset(); });

it("6311: no-show and corrective reversal each transition only once", async () => {
  const history = ["confirmed"];
  rpc.mockImplementation(async (name, args) => {
    if (name === "mark_appointment_no_show") {
      expect(args).toEqual({ ...scoped, p_practitioner_id: practitioner.id });
      if (history.at(-1) !== "confirmed") return { data: "not_confirmed" };
      history.push("no_show");
      return { data: "marked" };
    }
    expect(name).toBe("revert_appointment_outcome");
    expect(args).toEqual({ ...actor, p_expected_status: "no_show", p_reason: reason });
    if (history.at(-1) !== args.p_expected_status) return { data: "status_mismatch" };
    history.push("confirmed");
    return { data: "ok" };
  });
  const marked = await replayPair(() => {
    const data = new FormData();
    data.set("appointment_id", appointmentId);
    return markAppointmentNoShowAction(data);
  });
  expect(marked.filter(r => r.ok)).toHaveLength(1);
  const reversed = await replayPair(() => revertAppointmentOutcomeAction({ appointmentId, expectedStatus: "no_show", reason }));
  expect(reversed.filter(r => r.ok)).toHaveLength(1);
  expect(history).toEqual(["confirmed", "no_show", "confirmed"]);
  expect(rpc).toHaveBeenCalledTimes(4);
});

it("6312: duplicate aftercare and note saves preserve independent visit fields", async () => {
  const visit = { notes: "", aftercare: "", skip: true };
  rpc.mockImplementation(async (name, args) => {
    if (name === "set_postcare_visit_override") {
      expect(args).toEqual({ ...scoped, p_actor_practitioner_id: practitioner.id, p_text: "Aftercare", p_skip: false });
      visit.aftercare = args.p_text;
      visit.skip = args.p_skip;
      return { data: "saved" };
    }
    expect(name).toBe("set_appointment_notes");
    expect(args).toEqual({ ...actor, p_notes: "Private" });
    visit.notes = args.p_notes;
    return { data: "ok" };
  });
  const saved = await replayPair(() => setVisitAftercareAction({ appointmentId, text: "Aftercare", skip: false }));
  const noted = await replayPair(() => setAppointmentNotesAction({ appointmentId, notes: "Private" }));
  expect([...saved, ...noted].every(r => r.ok)).toBe(true);
  expect(visit).toEqual({ notes: "Private", aftercare: "Aftercare", skip: false });
  expect(rpc).toHaveBeenCalledTimes(4);
});

it("6313: two corrections against one settlement do not replace the winner", async () => {
  const revisions = ["original"];
  rpc.mockImplementation(async (name, args) => {
    expect(name).toBe("supersede_appointment_settlement");
    expect(args).toEqual({
      p_studio_id: studio.id, p_expected_settlement_id: "original", p_method: "paid_cash", p_amount_cents: 500,
      p_reason: reason, p_note: null, p_livemode: false,
    });
    if (revisions.at(-1) !== args.p_expected_settlement_id) return { data: [{ result: "stale_target" }] };
    revisions.push("replacement");
    return { data: [{ result: "corrected", settlement_id: "replacement" }] };
  });
  const result = await replayPair(() => {
    const data = new FormData();
    for (const [k, v] of Object.entries({
      appointment_id: appointmentId, settlement_id: "original", method: "paid_cash", amount_cents: "500", reason,
    })) data.set(k, v);
    return supersedeAppointmentSettlementAction(data);
  });
  expect(result.find(r => r.ok)).toMatchObject({ code: "corrected", settlementId: "replacement" });
  expect(result.find(r => !r.ok)).toMatchObject({ code: "stale_target" });
  expect(revisions).toEqual(["original", "replacement"]);
});

// Golden paths: public-booking, treatment-memory, self-manage. The spec is tests/golden/models/appointment.model.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { latestCheckValues, latestSqlFunction } from "../../scripts/golden-paths.mjs";
import { REVERTIBLE_STATUSES } from "../../app/(app)/calendar/appointment-repair-contract";
import { check, mutate } from "./machine";
import { STATUSES, appointmentModel as model, statusesOf, type Appt, type World } from "./models/appointment.model";

const set = (w: World, i: number, patch: Partial<Appt>): World => ({ appts: w.appts.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
const fresh = (slot: "A" | "B", from: number | null = null): Appt => ({ status: "confirmed", slot, past: false, cancelledBy: null, kind: null, from, to: null, charted: false, tokenLive: true });

// One exhaustive run (~75k states) feeds every assertion below that needs the full space.
const full = check(model, { statusOf: statusesOf });
const statusEdges = () => full.edges;

describe("appointment spec: every reachable state", () => {
  it("holds every invariant and every action can fire", () => {
    const r = full;
    expect(r.violation, r.violation?.trace.join("\n")).toBeNull();
    expect([...r.fired].sort()).toEqual(model.actions.map((a) => a.name).sort());
    expect(r.states).toBeGreaterThan(50);
  });
});

describe("appointment spec is tied to the real code", () => {
  it("status domain equals the appointments_status_check constraint", () => {
    expect(latestCheckValues({ constraint: "appointments_status_check", table: "appointments", column: "status" })?.values).toEqual([...STATUSES].sort());
  });

  it("the model's status edges equal appointment_transition_allowed exactly", () => {
    const fn = latestSqlFunction("appointment_transition_allowed");
    const sqlEdges = [...fn!.text.matchAll(/\(\s*'(\w+)'\s*,\s*'(\w+)'\s*\)/g)].map((m) => `${m[1]}->${m[2]}`).sort();
    expect(sqlEdges.length).toBeGreaterThan(0);
    expect([...statusEdges()].sort()).toEqual(sqlEdges);
  });

  it("revert sources equal REVERTIBLE_STATUSES in the repair contract", () => {
    const sources = [...statusEdges()].filter((e) => e.endsWith("->confirmed")).map((e) => e.split("->")[0]);
    expect(sources.sort()).toEqual([...REVERTIBLE_STATUSES].sort());
  });

  it("revert refuses a rescheduled or charted visit, as the model's guard assumes", () => {
    const fn = latestSqlFunction("appointment_has_blocking_dependents")!.text;
    expect(fn).toMatch(/return 'rescheduled'/);
    expect(fn).toMatch(/return 'linked_session'/);
    expect(latestSqlFunction("revert_appointment_outcome")!.text).toMatch(/appointment_has_blocking_dependents/);
  });

  it("cancel and revert keep the token hash, so a reverted visit's emailed link works again, as revertOutcome assumes", () => {
    for (const name of ["revert_appointment_outcome", "public_cancel_appointment_with_token"]) {
      expect(latestSqlFunction(name)!.text, name).not.toMatch(/cancellation_token_hash\s*=\s*null/i);
    }
    expect(latestSqlFunction("public_cancel_appointment_with_token")!.text).toMatch(/cancellation_token_hash/);
  });

  it("completion is refused before starts_at and outside confirmed", () => {
    const fn = latestSqlFunction("mark_appointment_complete")!.text;
    expect(fn).toMatch(/starts_at/);
    expect(fn).toMatch(/'confirmed'/);
  });

  it("client cancel and reschedule refuse past and non-confirmed visits", () => {
    for (const name of ["public_cancel_appointment_with_token", "reschedule_appointment_v3"]) {
      const fn = latestSqlFunction(name)!.text;
      expect(fn, name).toMatch(/'confirmed'/);
      expect(fn, name).toMatch(/starts_at\s*<=?\s*(now\(\)|v_now)|now\(\)\s*>=?\s*\w*\.?starts_at|v_now\s*>=?\s*\w*\.?starts_at/);
    }
    expect(latestSqlFunction("reschedule_appointment_v3")!.text).toMatch(/rescheduled_to_appointment_id/);
  });

  it("the exclusion constraint that NoDoubleBooking models is still declared on confirmed rows", () => {
    const sql = readFileSync("supabase/migrations/0152_actual_overlap_hard_buffer_soft.sql", "utf8");
    expect(sql).toMatch(/no_overlapping_appointments_per_practitioner/);
    expect(sql).toMatch(/where\s*\(\s*status\s*=\s*'confirmed'/i);
  });
});

describe("broken specs must fail: the checker catches each bug class", () => {
  const cases: [string, ReturnType<typeof mutate<World>>, string][] = [
    ["booking ignores the slot", mutate(model, "publicBook", (w) => (w.appts.length >= 3 ? [] : [{ appts: [...w.appts, fresh("A")] }])), "NoDoubleBooking"],
    ["completion before start", mutate(model, "markComplete", (w) => w.appts.flatMap((a, i) => (a.status === "confirmed" ? [set(w, i, { status: "completed" })] : []))), "CompletedOnlyAfterStart"],
    ["client cancels a past visit", mutate(model, "clientCancelByToken", (w) => w.appts.flatMap((a, i) => (a.tokenLive && a.status === "confirmed" ? [set(w, i, { status: "cancelled", cancelledBy: "client", tokenLive: false })] : []))), "ClientCancelOnlyBeforeStart"],
    ["cancel leaves the token live", mutate(model, "staffCancel", (w) => w.appts.flatMap((a, i) => (a.status === "confirmed" ? [set(w, i, { status: "cancelled", cancelledBy: "staff" })] : []))), "CancelledTokenIsDead"],
    [
      "reschedule forgets the back-link",
      mutate(model, "clientRescheduleByToken", (w) =>
        w.appts.length >= 3 ? [] : w.appts.flatMap((a, i) => (a.status === "confirmed" && !a.past && a.slot === "A" && !w.appts.some((b) => b.slot === "B" && b.status === "confirmed") ? [{ appts: [...set(w, i, { status: "cancelled", cancelledBy: "client", kind: "rescheduled", to: w.appts.length, tokenLive: false }).appts, fresh("B")] }] : [])),
      ),
      "RescheduleLinkedBothWays",
    ],
    ["revert ignores the reschedule", mutate(model, "revertOutcome", (w) => w.appts.flatMap((a, i) => (a.status !== "confirmed" && !w.appts.some((b, j) => j !== i && b.slot === a.slot && b.status === "confirmed") ? [set(w, i, { status: "confirmed" })] : []))), "RescheduledOriginalStaysCancelled"],
  ];
  it.each(cases)("%s", (_name, mutant, invariant) => {
    const r = check(mutant);
    expect(r.violation?.invariant).toBe(invariant);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-48 slice 1a: the practitioner-scoped availability actions are callable by
// a practitioner for THEIR OWN scope only; an owner may change anyone's. These
// tests call the server actions directly, as a tampered client would, and pin
// that a refused call reaches no database command. The database re-applies the
// same rule (tests/db/practitioner-self-availability.db.test.ts).

const ME = "11111111-1111-4111-8111-111111111111";
const COLLEAGUE = "22222222-2222-4222-8222-222222222222";
const OWNER = "33333333-3333-4333-8333-333333333333";

const scenario = {
  actor: { id: ME, role: "practitioner" as "owner" | "practitioner" },
  rpcData: "ok" as unknown,
  rpcError: null as null | { code: string; message: string },
  ruleScope: ME as string | null,
  ruleReadFails: false,
};
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { ...scenario.actor, active: true },
    studio: { id: "s1", timezone: "UTC", practitioner_capacity_enabled: true, time_format_preference: "24h" },
  }),
}));
vi.mock("@/lib/booking/availability-conflicts", () => ({
  findPractitionerAvailabilityConflicts: async () => [
    { startsAt: "2031-09-15T09:00:00.000Z", endsAt: "2031-09-15T10:00:00.000Z" },
  ],
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return { data: scenario.rpcData, error: scenario.rpcError };
    },
  }),
}));
// Session client: the active-practitioner lookup (resolveScopeTarget) and the
// recurring-break rule lookup. Any id in this studio resolves.
function chain(table: string) {
  const self = {
    select: () => self,
    eq: () => self,
    is: () => self,
    maybeSingle: async () =>
      table === "studio_recurring_break_rules" && scenario.ruleReadFails
        ? { data: null, error: { code: "08006", message: "connection failure" } }
        : table === "studio_recurring_break_rules"
        ? {
            data: {
              practitioner_id: scenario.ruleScope,
              label: "Lunch",
              days_of_week: [1],
              start_local_time: "12:00:00",
              end_local_time: "12:30:00",
            },
            error: null,
          }
        : { data: { id: "x" }, error: null },
  };
  return self;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (t: string) => chain(t) }),
}));

import {
  createRecurringBreakRuleAction,
  customizePractitionerWeekAction,
  deleteRecurringBreakRuleAction,
  resetPractitionerDayAction,
  resetPractitionerOverrideAction,
  resetPractitionerWeekAction,
  toggleRecurringBreakRuleActiveAction,
  updateRecurringBreakRuleAction,
  upsertScopedDayDefaultAction,
  upsertScopedOverrideAction,
} from "@/app/(app)/settings/availability/actions";

const form = (e: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(e)) f.set(k, v);
  return f;
};
const SELF_ONLY = /only your own availability/;

const hours = (pid: string) =>
  upsertScopedDayDefaultAction(form({ practitioner_id: pid, day_of_week: "1", is_open: "true", open_time: "10:00", close_time: "14:00" }));
const dayOff = (pid: string) =>
  upsertScopedOverrideAction(form({ practitioner_id: pid, effective_date: "2031-09-22", is_open: "false" }));
const breakForm = (pid: string, extra: Record<string, string> = {}) =>
  form({ practitioner_id: pid, label: "Lunch", days_of_week: "1,2", start_local: "12:00", end_local: "12:30", ...extra });

beforeEach(() => {
  scenario.actor = { id: ME, role: "practitioner" };
  scenario.rpcData = "ok";
  scenario.rpcError = null;
  scenario.ruleScope = ME;
  scenario.ruleReadFails = false;
  rpcCalls.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a practitioner edits their own availability", () => {
  it("weekly hours go to the locked command with the session actor and their own scope", async () => {
    const r = await hours(ME);
    expect(r.ok).toBe(true);
    expect(rpcCalls).toEqual([
      expect.objectContaining({
        name: "upsert_availability_day_locked",
        args: expect.objectContaining({ p_actor_practitioner_id: ME, p_scope_practitioner_id: ME }),
      }),
    ]);
  });

  it("a day off, a one-off change and the resets all reach their commands", async () => {
    expect((await dayOff(ME)).ok).toBe(true);
    expect((await resetPractitionerDayAction(form({ practitioner_id: ME, day_of_week: "1" }))).ok).toBe(true);
    expect((await resetPractitionerWeekAction(form({ practitioner_id: ME }))).ok).toBe(true);
    expect((await resetPractitionerOverrideAction(form({ practitioner_id: ME, effective_date: "2031-09-22" }))).ok).toBe(true);
    expect((await customizePractitionerWeekAction(form({ practitioner_id: ME }))).ok).toBe(true);
    expect(rpcCalls.map((c) => c.name)).toEqual([
      "upsert_availability_override_locked",
      "delete_availability_day_locked",
      "delete_availability_day_locked",
      "delete_availability_override_locked",
      "save_weekly_availability_as",
    ]);
    // The full-week save carries the actor so the database can re-check it.
    expect(rpcCalls[4].args).toMatchObject({ p_actor_practitioner_id: ME, p_scope_practitioner_id: ME });
  });

  it("breaks are created, updated, toggled and deleted through the actor-gated commands", async () => {
    expect((await createRecurringBreakRuleAction(breakForm(ME))).ok).toBe(true);
    expect((await updateRecurringBreakRuleAction(breakForm(ME, { id: "r1" }))).ok).toBe(true);
    expect((await toggleRecurringBreakRuleActiveAction(form({ id: "r1", active: "false" }))).ok).toBe(true);
    expect((await deleteRecurringBreakRuleAction(form({ id: "r1" }))).ok).toBe(true);
    expect(rpcCalls.map((c) => c.name)).toEqual([
      "create_recurring_break_rule_as",
      "update_recurring_break_rule_as",
      "update_recurring_break_rule_as",
      "delete_recurring_break_rule_as",
    ]);
    for (const c of rpcCalls) expect(c.args.p_actor_practitioner_id).toBe(ME);
  });
});

describe("a practitioner is refused for a colleague's or the studio's availability, before any command", () => {
  it.each([
    ["weekly hours", () => hours(COLLEAGUE)],
    ["a day off", () => dayOff(COLLEAGUE)],
    ["reset a day", () => resetPractitionerDayAction(form({ practitioner_id: COLLEAGUE, day_of_week: "1" }))],
    ["reset the week", () => resetPractitionerWeekAction(form({ practitioner_id: COLLEAGUE }))],
    ["customize the week", () => customizePractitionerWeekAction(form({ practitioner_id: COLLEAGUE }))],
    ["reset a date", () => resetPractitionerOverrideAction(form({ practitioner_id: COLLEAGUE, effective_date: "2031-09-22" }))],
    ["studio-wide hours (empty scope)", () => hours("")],
    ["studio-wide day off (empty scope)", () => dayOff("")],
    ["a break for a colleague", () => createRecurringBreakRuleAction(breakForm(COLLEAGUE))],
    ["a studio-wide break", () => createRecurringBreakRuleAction(breakForm(""))],
  ])("%s", async (_n, run) => {
    const r = await run();
    expect(r).toEqual({ ok: false, error: expect.stringMatching(SELF_ONLY) });
    expect(rpcCalls).toHaveLength(0);
  });

  it("a colleague's existing break cannot be edited, toggled or deleted, even with the caller's own scope submitted", async () => {
    scenario.ruleScope = COLLEAGUE;
    for (const r of [
      await updateRecurringBreakRuleAction(breakForm(ME, { id: "r1" })),
      await toggleRecurringBreakRuleActiveAction(form({ id: "r1", active: "false" })),
      await deleteRecurringBreakRuleAction(form({ id: "r1" })),
    ]) {
      expect(r).toEqual({ ok: false, error: expect.stringMatching(SELF_ONLY) });
    }
    scenario.ruleScope = null; // a studio-wide break
    expect(await deleteRecurringBreakRuleAction(form({ id: "r1" }))).toEqual({ ok: false, error: expect.stringMatching(SELF_ONLY) });
    expect(rpcCalls).toHaveLength(0);
  });

  it("a failed read of the break says the delete could not be checked, never that the break is someone else's, and deletes nothing", async () => {
    scenario.ruleReadFails = true;
    const r = await deleteRecurringBreakRuleAction(form({ id: "r1" }));
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/^Could not remove this break/) });
    expect(rpcCalls).toHaveLength(0);
  });

  it("their own break cannot be moved onto a colleague", async () => {
    expect(await updateRecurringBreakRuleAction(breakForm(COLLEAGUE, { id: "r1" }))).toEqual({
      ok: false,
      error: expect.stringMatching(SELF_ONLY),
    });
    expect(rpcCalls).toHaveLength(0);
  });

  it("a database refusal reads as the same sentence, never database text", async () => {
    scenario.rpcData = "not_authorized";
    expect(await hours(ME)).toEqual({ ok: false, error: expect.stringMatching(SELF_ONLY) });
    scenario.rpcData = null;
    scenario.rpcError = { code: "42501", message: "schedule_editor_not_authorized" };
    expect(await createRecurringBreakRuleAction(breakForm(ME))).toEqual({ ok: false, error: expect.stringMatching(SELF_ONLY) });
  });
});

describe("the owner manages a selected practitioner", () => {
  it("may change a practitioner's hours, day off and breaks", async () => {
    scenario.actor = { id: OWNER, role: "owner" };
    scenario.ruleScope = COLLEAGUE;
    expect((await hours(COLLEAGUE)).ok).toBe(true);
    expect((await dayOff(COLLEAGUE)).ok).toBe(true);
    expect((await createRecurringBreakRuleAction(breakForm(COLLEAGUE))).ok).toBe(true);
    expect((await deleteRecurringBreakRuleAction(form({ id: "r1" }))).ok).toBe(true);
    expect(rpcCalls.map((c) => c.args.p_actor_practitioner_id)).toEqual([OWNER, OWNER, OWNER, OWNER]);
    expect(rpcCalls[0].args.p_scope_practitioner_id).toBe(COLLEAGUE);
  });
});

describe("conflicts with existing appointments are reported, never acted on", () => {
  it("a saved practitioner change returns the appointments now outside the hours", async () => {
    const r = await hours(ME);
    expect(r).toEqual({ ok: true, conflicts: [{ date: expect.any(String), start: "09:00", end: "10:00" }] });
    // Only the hours command ran: nothing touched an appointment.
    expect(rpcCalls.map((c) => c.name)).toEqual(["upsert_availability_day_locked"]);
  });
});

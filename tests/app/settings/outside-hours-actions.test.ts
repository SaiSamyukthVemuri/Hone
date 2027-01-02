import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ role: "owner", rpc: "ok", check: vi.fn(), rpcCalls: [] as string[] }));
const studio = { id: "s1", timezone: "UTC", practitioner_capacity_enabled: true };
const userClient = vi.hoisted(() => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is"]) q[m] = () => q;
  q.maybeSingle = async () => ({ data: { id: "me" }, error: null });
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
  return { from: () => q };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "me", role: s.role, active: true }, studio }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: async (name: string) => { s.rpcCalls.push(name); return { data: s.rpc, error: null }; } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => userClient }));
vi.mock("@/lib/booking/outside-hours", () => ({ checkOutsideHours: s.check }));
import * as actions from "@/app/(app)/settings/availability/actions";

const expectCheckedOnce = async (scope: string | null, saved: unknown) => {
  expect(s.check.mock.calls.map((c) => c.slice(1))).toEqual([[studio, scope, saved]]);
  expect(await s.check.mock.calls[0][0]).toBe(userClient);
};
const form = (e: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(e)) f.set(k, v); return f; };
const day = { day_of_week: "1", is_open: "false" };
const date = { effective_date: "2027-01-05", is_open: "false" };
const studioSaves = [
  ["one day", { weekday: 1 }, () => actions.upsertDayDefaultAction(form(day))],
  ["the week", "week", () => actions.saveWeeklyDefaultsAction(form({}))],
  ["a closed date", { date: "2027-01-05" }, () => actions.upsertOverrideAction(form(date))],
  ["removing special hours", { date: "2027-01-05" }, () => actions.deleteOverrideAction(form({ id: "o1", effective_date: "2027-01-05" }))],
  ["removing special hours from a page opened before this change", "week", () => actions.deleteOverrideAction(form({ id: "o1" }))],
] as const;
const personSaves = [
  ["one day", { weekday: 1 }, (id: string) => actions.upsertScopedDayDefaultAction(form({ ...day, practitioner_id: id }))],
  ["day reset", { weekday: 1 }, (id: string) => actions.resetPractitionerDayAction(form({ day_of_week: "1", practitioner_id: id }))],
  ["copied week", "week", (id: string) => actions.customizePractitionerWeekAction(form({ practitioner_id: id }))],
  ["week reset", "week", (id: string) => actions.resetPractitionerWeekAction(form({ practitioner_id: id }))],
  ["a closed date", { date: "2027-01-05" }, (id: string) => actions.upsertScopedOverrideAction(form({ ...date, practitioner_id: id }))],
  ["date reset", { date: "2027-01-05" }, (id: string) => actions.resetPractitionerOverrideAction(form({ effective_date: "2027-01-05", practitioner_id: id }))],
] as const;

beforeEach(() => {
  Object.assign(s, { role: "owner", rpc: "ok" });
  s.rpcCalls.length = 0;
  s.check.mockReset().mockResolvedValue({ checked: true, visits: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("every save of hours checks the visits on the days it touched", () => {
  it.each(studioSaves)("studio: %s", async (_n, saved, save) => {
    const visits = [{ id: "v" }];
    s.check.mockResolvedValue({ checked: true, visits });
    expect(await save()).toEqual({ ok: true, outsideHours: { checked: true, visits } });
    await expectCheckedOnce(null, saved);
  });
  it.each(personSaves)("one person: %s, read with the caller's own access", async (_n, saved, save) => {
    s.role = "practitioner";
    expect(await save("me")).toMatchObject({ ok: true });
    await expectCheckedOnce("me", saved);
  });
  it.each(personSaves)("a practitioner naming a colleague gets no list: %s", async (_n, _saved, save) => {
    s.role = "practitioner";
    expect(await save("colleague")).toMatchObject({ ok: false });
    expect(s.check).not.toHaveBeenCalled();
    expect(s.rpcCalls).toEqual([]);
  });
});

describe("the check never changes the outcome of the save", () => {
  it("a check that could not be made is still a saved change, written once", async () => {
    s.check.mockResolvedValue({ checked: false });
    expect(await actions.upsertOverrideAction(form(date))).toEqual({ ok: true, outsideHours: { checked: false } });
    expect(s.rpcCalls).toEqual(["upsert_availability_override_locked"]);
  });
  it("a refused save is not followed by a check", async () => {
    s.rpc = "not_authorized";
    expect(await actions.upsertOverrideAction(form(date))).toMatchObject({ ok: false });
    expect(s.check).not.toHaveBeenCalled();
  });
});

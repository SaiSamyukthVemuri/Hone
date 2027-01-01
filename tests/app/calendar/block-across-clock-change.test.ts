import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner", active: true, role: "owner" },
    studio: { id: "studio", timezone: "America/Toronto", practitioner_capacity_enabled: false },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { db.rows.push(row); return { error: null }; } }) }),
}));
const { createCalendarTimedBlockAction } = await import("@/app/(app)/calendar/calendar-block-actions");
const { createTimedBlockAction } = await import("@/app/(app)/settings/availability/actions");

const form = (date: string, start: string, end: string) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ date, start_local: start, end_local: end, category: "other" })) fd.set(k, v);
  return fd;
};
beforeEach(() => { db.rows = []; });

it.each([["the calendar", createCalendarTimedBlockAction], ["settings", createTimedBlockAction]])("a block added in %s never starts or ends at a time that does not exist, and covers a repeated hour in full", async (_name, add) => {
  expect(await add(form("2030-03-10", "01:00", "02:30"))).toMatchObject({
    ok: false, error: "2:30 AM doesn't exist on Mar 10, 2030: the clocks go forward. Choose 1:30 AM or 3:30 AM.",
  });
  expect(db.rows).toEqual([]);
  expect(await add(form("2030-11-03", "01:00", "01:30"))).toMatchObject({ ok: true });
  expect(await add(form("2030-06-12", "12:00", "13:00"))).toMatchObject({ ok: true });
  expect(db.rows.map((r) => [r.starts_at, r.ends_at])).toEqual([
    ["2030-11-03T05:00:00.000Z", "2030-11-03T06:30:00.000Z"],
    ["2030-06-12T16:00:00.000Z", "2030-06-12T17:00:00.000Z"],
  ]);
});

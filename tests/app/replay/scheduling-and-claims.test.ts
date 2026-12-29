import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { createBlockoutAction, createTimedBlockAction, createRecurringBreakRuleAction } from "@/app/(app)/settings/availability/actions";
import { claimNextWaitlistEntriesAction } from "@/app/(app)/settings/waitlist/actions";
import { clearCalendarFeedTokenAction, rotateCalendarFeedTokenAction } from "@/app/(app)/settings/profile/actions";
import { createCalendarTimedBlockAction } from "@/app/(app)/calendar/calendar-block-actions";
import { hashCalendarFeedToken } from "@/lib/calendar-feed/token";

const studio = "00000000-0000-4000-8000-000000000001";
const actor = "00000000-0000-4000-8000-000000000002";
const user = "00000000-0000-4000-8000-000000000003";
const key = "00000000-0000-4000-8000-000000000004";
const fresh = "00000000-0000-4000-8000-000000000005";
type Row = Record<string, unknown>;
const rpc = vi.fn<(name: string, args: Row) => unknown>();
const insert = vi.fn<(table: string, values: Row) => unknown>();
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({
  practitioner: { id: actor, user_id: user, role: "owner", active: true },
  studio: { id: studio, timezone: "UTC" },
}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  rpc, from: (table: string) => ({ insert: (values: Row) => insert(table, values) }),
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ delete: vi.fn() }) }));

function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-01-01T10:00:00Z"));
  vi.resetAllMocks();
});
afterEach(() => { vi.useRealTimers(); });

it.each([
  [6231, "createBlockoutAction", createBlockoutAction, "studio_blockouts",
    { starts_on: "2030-01-02", ends_on: "2030-01-03" }, { starts_on: "2030-01-02", ends_on: "2030-01-03" }],
  [6238, "createCalendarTimedBlockAction", createCalendarTimedBlockAction, "studio_timed_blocks",
    { date: "2030-01-02", start_local: "10:00", end_local: "11:00", reason: "break" },
    { starts_at: "2030-01-02T10:00:00.000Z", ends_at: "2030-01-02T11:00:00.000Z", category: "other", private_note: "break", created_by: actor }],
  [6232, "createTimedBlockAction", createTimedBlockAction, "studio_timed_blocks",
    { date: "2030-01-02", start_local: "10:00", end_local: "11:00", category: "meeting" },
    { starts_at: "2030-01-02T10:00:00.000Z", ends_at: "2030-01-02T11:00:00.000Z", category: "meeting", created_by: actor }],
] as const)("[seed %i] %s handles the exclusion constraint on an overlapping insert", async (_, __, action, table, input, expected) => {
  const reservations: Row[] = [];
  insert.mockImplementation((name, values) => {
    expect(name).toBe(table);
    if (reservations.length) return { error: { code: "23P01" } };
    reservations.push(values);
    return { error: null };
  });
  rpc.mockImplementation((name, args) => {
    expect(name).toBe("find_scoped_calendar_conflict");
    expect(args.p_studio_id).toBe(studio);
    return { data: [] };
  });
  const result = await replayPair(() => action(form(input)));
  expect(result).toContainEqual({ ok: true });
  expect(result).toContainEqual({ ok: false, error: expect.stringMatching(/overlaps/) });
  expect(reservations).toEqual([expect.objectContaining({ ...expected, studio_id: studio })]);
});

it("[seed 6233] claimNextWaitlistEntriesAction consumes the requested count only once", async () => {
  const waiting = [1, 2, 3, 4, 5];
  const receipts = new Map<string, number>();
  rpc.mockImplementation((name, args) => {
    expect(args).toMatchObject({ p_studio_id: studio, p_actor_user_id: user });
    const count = Number(args.p_count);
    if (name === "claim_new_client_waitlist_entries_once") {
      const id = String(args.p_request_id);
      if (receipts.has(id)) return receipts.get(id) === count ? { data: [] } : { error: { code: "HN409" } };
      receipts.set(id, count);
    } else expect(name).toBe("claim_new_client_waitlist_entries");
    return { data: waiting.splice(0, count).map(entry => ({ result: "claimed", entry_id: entry })) };
  });
  const claim = (nonce = key, count = "2") => claimNextWaitlistEntriesAction(form({ count, submission_id: nonce }));
  await replayPair(claim);
  expect(waiting).toEqual([3, 4, 5]);
  vi.setSystemTime(Date.now() + 3_600_000);
  await claim();
  await expect(claim(key, "3")).rejects.toThrow(/different details/);
  await expect(claim("")).rejects.toThrow(/out of date/);
  await claim(fresh);
  expect(waiting).toEqual([5]);
  expect(receipts.size).toBe(2);
});

it.each([[6234, "false"], [6235, "true"]])("[seed %i] createRecurringBreakRuleAction retains one rule when active=%s", async (_, active) => {
  const rules: Row[] = [];
  const receipts = new Map<string, unknown>();
  rpc.mockImplementation((name, args) => {
    expect(args).toMatchObject({ p_studio_id: studio, p_created_by: actor, p_days_of_week: [1, 3], p_active: active === "true" });
    if (name === "create_recurring_break_rule_once") {
      const id = String(args.p_request_id);
      if (receipts.has(id)) return receipts.get(id) === args.p_label ? { data: "replayed" } : { error: { code: "HN409" } };
      receipts.set(id, args.p_label);
    } else expect(name).toBe("create_recurring_break_rule_and_materialize");
    rules.push(args);
    return { data: "created" };
  });
  const save = (nonce = key, label = "Lunch") => createRecurringBreakRuleAction(form({
    submission_id: nonce, days_of_week: "1,3", start_local: "12:00", end_local: "12:30", active: String(active), label,
  }));
  expect(await replayPair(save)).toEqual([{ ok: true }, { ok: true }]);
  expect(rules).toHaveLength(1);
  vi.setSystemTime(Date.now() + 86_400_000);
  expect(await save()).toEqual({ ok: true });
  expect(await save(key, "Other")).toMatchObject({ ok: false, error: expect.stringMatching(/different details/) });
  expect(await save("")).toMatchObject({ ok: false, error: expect.stringMatching(/out of date/) });
  expect(rules).toHaveLength(1);
  if (active === "false") {
    expect(await save(fresh)).toEqual({ ok: true });
    expect(rules).toHaveLength(2);
  }
});

it("[seed 6236] rotateCalendarFeedTokenAction returns only the winning URL and cannot undo a later revocation", async () => {
  const hashes: unknown[] = [];
  const receipts = new Set<unknown>();
  rpc.mockImplementation((name, args) => {
    expect(args.p_studio_id).toBe(studio);
    if (name === "rotate_own_calendar_feed_token_once") {
      if (receipts.has(args.p_request_id)) return { data: null };
      receipts.add(args.p_request_id);
    } else expect(name).toBe("set_own_calendar_feed_token_hash");
    hashes.push(args.p_token_hash);
    return { data: actor };
  });
  const rotate = () => rotateCalendarFeedTokenAction(key);
  const responses = await replayPair(rotate);
  expect(hashes).toHaveLength(1);
  const winners = responses.filter(r => r.ok);
  expect(winners).toHaveLength(1);
  expect(hashCalendarFeedToken(winners[0].token)).toBe(hashes[0]);
  expect(JSON.stringify(rpc.mock.calls)).not.toContain(winners[0].token);
  expect(await rotateCalendarFeedTokenAction(fresh)).toMatchObject({ ok: true });
  expect(hashes[1]).not.toBe(hashes[0]);
  expect(await clearCalendarFeedTokenAction()).toMatchObject({ ok: true });
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await rotate()).toMatchObject({ ok: false });
  expect(await rotateCalendarFeedTokenAction()).toMatchObject({ ok: false });
  expect(hashes).toHaveLength(3);
  expect(hashes.at(-1)).toBeNull();
});

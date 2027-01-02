import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkOutsideHours, OUTSIDE_HOURS_CHECK_LIMIT_MS, type SavedDays } from "@/lib/booking/outside-hours";

type Row = Record<string, unknown>;
const ME = "me", OTHER = "other";

// Applies the filters it is given, so a missing filter shows up as a wrong list.
// beforePage runs just before each appointments page is answered, as a change by someone else would.
function db(tables: Record<string, Row[]>, failing?: string, beforePage: (page: number) => void = () => {}) {
  const reads: string[] = [];
  let pages = 0;
  const from = (table: string) => {
    reads.push(table);
    const filters: ((r: Row) => boolean)[] = [];
    let window: [number, number] | null = null;
    const orders: string[] = [];
    const key = (r: Row) => orders.map((c) => String(r[c])).join("|");
    const sorted = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r))).sort((a, b) => (key(a) < key(b) ? -1 : 1));
    const keep = (f: (r: Row) => boolean) => { filters.push(f); return q; };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      is: (c: string, v: unknown) => keep((r) => r[c] === v),
      gt: (c: string, v: string) => keep((r) => String(r[c]) > v),
      gte: (c: string, v: string) => keep((r) => String(r[c]) >= v),
      lt: (c: string, v: string) => keep((r) => String(r[c]) < v),
      lte: (c: string, v: string) => keep((r) => String(r[c]) <= v),
      order: (c: string) => { orders.push(c); return q; },
      range: (a: number, b: number) => { window = [a, b]; return q; },
      then: (ok: (v: unknown) => unknown) => {
        if (table === "appointments") beforePage(++pages);
        return Promise.resolve(table === failing ? { data: null, error: { code: "57014" } } : { data: window ? sorted().slice(window[0], window[1] + 1) : sorted(), error: null }).then(ok);
      },
    };
    return q;
  };
  return { client: { from } as unknown as SupabaseClient, reads };
}

const visit = (id: string, starts_at: string, ends_at: string, over: Row = {}): Row => ({
  id, studio_id: "s", practitioner_id: ME, status: "confirmed", starts_at, ends_at,
  client: { name: `Client ${id}`, preferred_name: null }, practitioner: { display_name: "Mia" }, ...over,
});
const week = (practitioner_id: string | null, open: string, close: string): Row[] =>
  [0, 1, 2, 3, 4, 5, 6].map((day_of_week) => ({ studio_id: "s", practitioner_id, day_of_week, is_open: true, open_time: open, close_time: close }));
const date = (effective_date: string, practitioner_id: string | null, open: string | null, close: string | null): Row =>
  ({ studio_id: "s", practitioner_id, effective_date, is_open: open !== null, open_time: open, close_time: close, note: null });

const studio = { id: "s", timezone: "UTC", practitioner_capacity_enabled: true, time_format_preference: "12h" as const };
const run = async (tables: { visits: Row[]; hours?: Row[]; dates?: Row[] }, scope: string | null = ME, over: Partial<typeof studio> = {}, saved: SavedDays = "week") => {
  const { client } = db({
    appointments: tables.visits,
    studio_availability_default: tables.hours ?? week(null, "09:00:00", "17:00:00"),
    studio_availability_overrides: tables.dates ?? [],
  });
  const result = await checkOutsideHours(client, { ...studio, ...over }, scope, saved);
  if (!result.checked) throw new Error("not checked");
  return result.visits;
};
const ids = (v: { id: string }[]) => v.map((x) => x.id);

beforeEach(() => { vi.useFakeTimers({ now: new Date("2027-01-04T08:00:00Z"), toFake: ["Date"] }); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("which booked visits are outside the hours", () => {
  it("counts a visit partly outside, and not one that starts at opening or ends at closing", async () => {
    expect(ids(await run({ visits: [
      visit("late", "2027-01-05T16:30:00Z", "2027-01-05T17:30:00Z"),
      visit("early", "2027-01-05T08:45:00Z", "2027-01-05T09:45:00Z"),
      visit("to-closing", "2027-01-05T16:00:00Z", "2027-01-05T17:00:00Z"),
      visit("from-opening", "2027-01-05T09:00:00Z", "2027-01-05T10:00:00Z"),
    ] }))).toEqual(["early", "late"]);
  });
  it("counts every visit on a closed date, and only that date", async () => {
    expect(ids(await run({
      visits: [visit("closed", "2027-01-06T10:00:00Z", "2027-01-06T11:00:00Z"), visit("open", "2027-01-07T10:00:00Z", "2027-01-07T11:00:00Z")],
      dates: [date("2027-01-06", ME, null, null)],
    }, ME, {}, { date: "2027-01-06" }))).toEqual(["closed"]);
  });
  it("leaves out cancelled, past and other people's visits when one person's hours are saved", async () => {
    const late = ["2027-01-05T18:00:00Z", "2027-01-05T19:00:00Z"] as const;
    expect(ids(await run({ visits: [
      visit("mine", ...late),
      visit("cancelled", ...late, { status: "cancelled" }),
      visit("completed", ...late, { status: "completed" }),
      visit("colleague", ...late, { practitioner_id: OTHER }),
      visit("other-studio", ...late, { studio_id: "x" }),
      visit("past", "2027-01-04T06:00:00Z", "2027-01-04T07:00:00Z"),
    ] }))).toEqual(["mine"]);
  });
  it("for the studio, leaves out a person with their own hours and names the others, sorted by start", async () => {
    const visits = [
      visit("b-studio-hours", "2027-01-06T18:00:00Z", "2027-01-06T19:00:00Z"),
      visit("own-evening", "2027-01-05T18:00:00Z", "2027-01-05T19:00:00Z", { practitioner_id: OTHER, practitioner: { display_name: "Ana" } }),
      visit("a-own-morning", "2027-01-05T10:00:00Z", "2027-01-05T11:00:00Z", { practitioner_id: OTHER, practitioner: { display_name: "Ana" } }),
      visit("c-nobody", "2027-01-07T18:00:00Z", "2027-01-07T19:00:00Z", { practitioner_id: null, practitioner: null }),
    ];
    const hours = [...week(null, "09:00:00", "17:00:00"), ...week(OTHER, "12:00:00", "20:00:00")];
    const list = await run({ visits, hours }, null);
    expect(list.map((v) => [v.id, v.practitioner])).toEqual([["b-studio-hours", "Mia"], ["c-nobody", null]]);
    expect(ids(await run({ visits, hours }, null, { practitioner_capacity_enabled: false }))).toEqual(["own-evening", "b-studio-hours", "c-nobody"]);
  });
  it("finds a visit after the first pages, far ahead, and honours that date's special hours", async () => {
    const inside = Array.from({ length: 1100 }, (_, i) => visit(`in-${String(i).padStart(4, "0")}`, "2027-01-05T10:00:00Z", "2027-01-05T11:00:00Z"));
    expect(ids(await run({
      visits: [...inside, visit("special", "2027-11-02T19:00:00Z", "2027-11-02T20:00:00Z"), visit("far", "2027-11-03T19:00:00Z", "2027-11-03T20:00:00Z")],
      dates: [date("2027-11-02", null, "09:00:00", "21:00:00")],
    }))).toEqual(["far"]);
  });
});

describe("studio time", () => {
  const ny = { timezone: "America/New_York" };
  it("reads the clock in the studio's zone on both sides of a clock change", async () => {
    const list = await run({ visits: [
      visit("winter-in", "2027-03-12T21:00:00Z", "2027-03-12T22:00:00Z"),
      visit("winter-out", "2027-03-12T21:30:00Z", "2027-03-12T22:30:00Z"),
      visit("summer-in", "2027-03-15T20:00:00Z", "2027-03-15T21:00:00Z"),
      visit("summer-out", "2027-03-15T21:00:00Z", "2027-03-15T22:00:00Z"),
    ] }, ME, ny);
    expect(list.map((v) => [v.id, v.when])).toEqual([
      ["winter-out", "Friday, March 12, 4:30 PM to 5:30 PM"],
      ["summer-out", "Monday, March 15, 5:00 PM to 6:00 PM"],
    ]);
  });
  it("counts a visit that runs past midnight, and adds the year when it is not this one", async () => {
    const [v] = await run({ visits: [visit("night", "2028-01-06T04:30:00Z", "2028-01-06T05:30:00Z")], hours: week(null, "09:00:00", "23:59:00") }, ME, { ...ny, time_format_preference: "24h" as never });
    expect(v.when).toBe("Wednesday, January 5, 2028, 23:30 to 00:30");
  });
  it("shows the name the calendar shows", async () => {
    const late = ["2027-01-05T18:00:00Z", "2027-01-05T19:00:00Z"] as const;
    const list = await run({ visits: [visit("a", ...late, { client: { name: "Legal Name", preferred_name: "Sky" } }), visit("b", ...late, { client: null })] });
    expect(list.map((v) => v.client)).toEqual(["Sky", "Client"]);
  });
});

describe("only the days the save touched", () => {
  const late = (id: string, day: string, over: Row = {}) => visit(id, `${day}T18:00:00Z`, `${day}T19:00:00Z`, over);
  const visits = [late("tue", "2027-01-05"), late("wed", "2027-01-06"), late("next-tue", "2027-01-12"), late("tue-colleague", "2027-01-05", { practitioner_id: OTHER })];
  it("one date lists that date only", async () => {
    expect(ids(await run({ visits }, ME, {}, { date: "2027-01-05" }))).toEqual(["tue"]);
    expect(ids(await run({ visits }, null, {}, { date: "2027-01-05" }))).toEqual(["tue", "tue-colleague"]);
  });
  it("one weekday lists that weekday in every week", async () => {
    expect(ids(await run({ visits }, ME, {}, { weekday: 2 }))).toEqual(["tue", "next-tue"]);
  });
  it("a week lists every day", async () => {
    expect(ids(await run({ visits }, ME, {}, "week"))).toEqual(["tue", "wed", "next-tue"]);
  });
  it.each([["Pacific/Kiritimati", "+14:00"], ["Pacific/Pago_Pago", "-11:00"]])("takes the whole date, first minute to last, on the studio's clock: %s", async (timezone, offset) => {
    const at = (id: string, from: string, to: string) => visit(id, new Date(from + offset).toISOString(), new Date(to + offset).toISOString());
    const edges = [at("day-before", "2027-01-19T23:30", "2027-01-19T23:45"), at("first", "2027-01-20T00:00", "2027-01-20T00:30"), at("last", "2027-01-20T23:30", "2027-01-20T23:59"), at("day-after", "2027-01-21T00:00", "2027-01-21T00:30")];
    expect(ids(await run({ visits: edges }, ME, { timezone }, { date: "2027-01-20" }))).toEqual(["first", "last"]);
    expect(ids(await run({ visits: edges }, ME, { timezone }, { weekday: 3 }))).toEqual(["first", "last"]);
  });
  it("leaves out a day whose hours this save did not set", async () => {
    const ownDate = [date("2027-01-05", OTHER, "09:00:00", "17:00:00")];
    expect(ids(await run({ visits, dates: ownDate }, null, {}, { weekday: 2 }))).toEqual(["tue", "next-tue"]);
    expect(ids(await run({ visits, dates: ownDate }, null, {}, { date: "2027-01-05" }))).toEqual(["tue"]);
    const closed = [date("2027-01-05", null, null, null)];
    expect(ids(await run({ visits, dates: closed }, ME, {}, { weekday: 2 }))).toEqual(["next-tue"]);
  });
  it("after the studio removes a date, still counts a person whose own weekday then applies", async () => {
    const hours = [...week(null, "09:00:00", "20:00:00"), ...week(OTHER, "09:00:00", "17:00:00")];
    expect(ids(await run({ visits, hours }, null, {}, { date: "2027-01-05" }))).toEqual(["tue-colleague"]);
  });
  it("reads only the rows around one date", async () => {
    const far = Array.from({ length: 1100 }, (_, i) => late(`far-${i}`, "2027-03-01"));
    const { client, reads } = db({ appointments: [...visits, ...far], studio_availability_default: week(null, "09:00:00", "17:00:00") });
    await checkOutsideHours(client, studio, ME, { date: "2027-01-05" });
    expect(reads.filter((t) => t === "appointments")).toHaveLength(1);
  });
});

describe("rows that change between pages", () => {
  const many = () => Array.from({ length: 1100 }, (_, i) => visit(`v-${String(i).padStart(4, "0")}`, "2027-01-05T18:00:00Z", "2027-01-05T19:00:00Z"));
  const check = async (change: (rows: Row[]) => void) => {
    const rows = many();
    const { client } = db({ appointments: rows, studio_availability_default: week(null, "09:00:00", "17:00:00") }, undefined, (page) => { if (page === 2) change(rows); });
    const result = await checkOutsideHours(client, studio, ME, "week");
    if (!result.checked) throw new Error("not checked");
    return ids(result.visits);
  };
  it("three cancelled after the first page: every visit still booked is listed", async () => {
    const list = await check((rows) => { for (const r of rows.slice(0, 3)) r.status = "cancelled"; });
    expect(list).toEqual(many().map((r) => r.id));
  });
  it("three added earlier after the first page: nothing is listed twice", async () => {
    const list = await check((rows) => { for (const n of [1, 2, 3]) rows.push(visit(`a-${n}`, "2027-01-04T18:00:00Z", "2027-01-04T19:00:00Z")); });
    expect(list).toEqual(many().map((r) => r.id));
  });
});

describe("when the check cannot be made", () => {
  it.each(["appointments", "studio_availability_default", "studio_availability_overrides"])("a failed read of %s is reported, never an empty list", async (table) => {
    const { client } = db({ appointments: [visit("v", "2027-01-05T10:00:00Z", "2027-01-05T11:00:00Z")], studio_availability_default: week(null, "09:00:00", "17:00:00") }, table);
    expect(await checkOutsideHours(client, studio, ME, "week")).toEqual({ checked: false });
  });
  it("a connection that cannot be made is reported the same way", async () => {
    expect(await checkOutsideHours(Promise.reject(new Error("no session")), studio, ME, "week")).toEqual({ checked: false });
  });
  it("a read that never answers stops at the time limit", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-04T08:00:00Z") });
    const settled = vi.fn();
    void checkOutsideHours(new Promise<never>(() => {}), studio, ME, "week").then(settled);
    await vi.advanceTimersByTimeAsync(OUTSIDE_HOURS_CHECK_LIMIT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith({ checked: false });
  });
  it("reads no hours when nothing is booked", async () => {
    const { client, reads } = db({});
    expect(await checkOutsideHours(client, studio, null, "week")).toEqual({ checked: true, visits: [] });
    expect(reads).toEqual(["appointments"]);
  });
});

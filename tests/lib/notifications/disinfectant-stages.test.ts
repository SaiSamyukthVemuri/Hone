import { describe, expect, it } from "vitest";
import { checkDisinfectantNotices, computeDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { addDays, localDateString } from "@/lib/booking/tz";

type Row = { id: string; disinfectant_name: string | null; discard_due_date: string | null; date_discarded: string | null };
const row = (id: string, due: string | null, discarded: string | null = null): Row => ({
  id,
  disinfectant_name: `Jar ${id}`,
  discard_due_date: due,
  date_discarded: discarded,
});
const at = (iso: string, tz: string, rows: Row[]) => computeDisinfectantNotices(rows, localDateString(new Date(iso), tz));
const stateAt = (iso: string, tz: string, due: string) => at(iso, tz, [row("r1", due)])[0]?.state ?? "none";

describe("HON-304: a replacement is announced the day before, on the day, and after it", () => {
  const DUE = "2026-07-13";
  it.each([
    ["2026-07-11", []],
    ["2026-07-12", [["due_tomorrow", "info", "Due tomorrow", "Disinfectant replacement due tomorrow."]]],
    ["2026-07-13", [["due_today", "warning", "Due today", "Disinfectant replacement due today."]]],
    ["2026-07-14", [["overdue", "danger", "Overdue", "Disinfectant replacement overdue by 1 day."]]],
    ["2026-07-15", [["overdue", "danger", "Overdue", "Disinfectant replacement overdue by 2 days."]]],
    ["2026-08-13", [["overdue", "danger", "Overdue", "Disinfectant replacement overdue by 31 days."]]],
  ])("on %s", (today, expected) => {
    expect(computeDisinfectantNotices([row("r1", DUE)], today).map((n) => [n.state, n.tone, n.stage, n.title])).toEqual(expected);
  });

  it("every stage is the same single notice, linked to its own record", () => {
    const seen = ["2026-07-12", "2026-07-13", "2026-07-14", "2026-07-20"].map((today) => computeDisinfectantNotices([row("r1", DUE)], today));
    for (const notices of seen) {
      expect(notices).toHaveLength(1);
      expect(notices[0].id).toBe("disinfectant:r1");
      expect(notices[0].href).toBe("/records?section=disinfectants&record=r1#disinfectant-r1");
    }
  });

  it.each(["2026-07-12", "2026-07-13", "2026-07-14"])("discarding the batch clears its notice on %s, and the record itself is not touched", (today) => {
    const open = row("r1", DUE);
    const before = structuredClone(open);
    expect(computeDisinfectantNotices([open], today)).toHaveLength(1);
    expect(open).toEqual(before);
    expect(computeDisinfectantNotices([{ ...open, date_discarded: today }], today)).toEqual([]);
  });

  it("several disinfectants each keep their own stage, most urgent first", () => {
    const rows = [row("tomorrow", "2026-07-14"), row("later", "2026-07-15"), row("late", "2026-07-01"), row("today", DUE), row("gone", "2026-07-01", "2026-07-12"), row("also-late", "2026-07-12"), row("undated", null)];
    expect(computeDisinfectantNotices(rows, DUE).map((n) => [n.recordId, n.state])).toEqual([
      ["late", "overdue"],
      ["also-late", "overdue"],
      ["today", "due_today"],
      ["tomorrow", "due_tomorrow"],
    ]);
    const replaced = rows.map((r) => (r.id === "today" ? { ...r, date_discarded: DUE } : r));
    expect(computeDisinfectantNotices(replaced, DUE).map((n) => n.recordId)).toEqual(["late", "also-late", "tomorrow"]);
  });
});

describe("HON-304: the day is the studio's own calendar day", () => {
  it.each([
    ["New York, clocks go forward on the due date", "America/New_York", "2026-03-08", ["2026-03-07T04:59:59Z", "2026-03-07T05:00:00Z", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z"]],
    ["New York, clocks go forward on the day before", "America/New_York", "2026-03-09", ["2026-03-08T04:59:59Z", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z", "2026-03-10T04:00:00Z"]],
    ["Toronto, clocks go back on the day before", "America/Toronto", "2026-11-02", ["2026-11-01T03:59:59Z", "2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z", "2026-11-03T05:00:00Z"]],
    ["London, a 25-hour due date", "Europe/London", "2026-10-25", ["2026-10-23T22:59:59Z", "2026-10-23T23:00:00Z", "2026-10-24T23:00:00Z", "2026-10-26T00:00:00Z"]],
    ["Sydney, a day ahead of the server", "Australia/Sydney", "2026-10-04", ["2026-10-02T13:59:59Z", "2026-10-02T14:00:00Z", "2026-10-03T14:00:00Z", "2026-10-04T13:00:00Z"]],
    ["a new year", "America/Toronto", "2027-01-01", ["2026-12-31T04:59:59Z", "2026-12-31T05:00:00Z", "2027-01-01T05:00:00Z", "2027-01-02T05:00:00Z"]],
  ])("%s", (_name, tz, due, [beforeWarning, warning, dueDay, late]) => {
    const justBefore = (iso: string) => new Date(Date.parse(iso) - 1000).toISOString();
    expect(stateAt(beforeWarning, tz, due)).toBe("none");
    expect(stateAt(warning, tz, due)).toBe("due_tomorrow");
    expect(stateAt(justBefore(dueDay), tz, due)).toBe("due_tomorrow");
    expect(stateAt(dueDay, tz, due)).toBe("due_today");
    expect(stateAt(justBefore(late), tz, due)).toBe("due_today");
    expect(stateAt(late, tz, due)).toBe("overdue");
  });

  it("days overdue count whole calendar days across a clock change", () => {
    expect(at("2026-03-10T16:00:00Z", "America/New_York", [row("r1", "2026-03-07")])[0].title).toBe("Disinfectant replacement overdue by 3 days.");
    expect(at("2026-10-27T12:00:00Z", "Europe/London", [row("r1", "2026-10-24")])[0].title).toBe("Disinfectant replacement overdue by 3 days.");
  });
});

describe("HON-304: the read returns tomorrow's batches too", () => {
  it.each(["2026-07-12", "2026-12-31", "2028-02-28"])("asked on %s, it reads this studio's open batches due by the next calendar day", async (today) => {
    const calls: unknown[][] = [];
    const tomorrow = addDays(today, 1);
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "not", "lte", "order"]) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
    q.limit = async () => ({ data: [row("r1", tomorrow)], error: null });
    const check = await checkDisinfectantNotices({ from: () => q } as never, "studio", today);
    expect(calls).toContainEqual(["eq", "studio_id", "studio"]);
    expect(calls).toContainEqual(["is", "date_discarded", null]);
    expect(calls).toContainEqual(["lte", "discard_due_date", tomorrow]);
    expect(check).toMatchObject({ status: "ok", alerts: [{ recordId: "r1", state: "due_tomorrow" }] });
  });
});

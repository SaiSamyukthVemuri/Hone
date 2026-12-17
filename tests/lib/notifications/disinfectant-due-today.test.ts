import { describe, expect, it } from "vitest";
import { computeDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { localDateString } from "@/lib/booking/tz";

type Row = { id: string; disinfectant_name: string | null; discard_due_date: string | null; date_discarded: string | null };
const row = (id: string, due: string | null, discarded: string | null = null): Row => ({
  id,
  disinfectant_name: `Jar ${id}`,
  discard_due_date: due,
  date_discarded: discarded,
});
const at = (iso: string, tz: string, rows: Row[]) => computeDisinfectantNotices(rows, localDateString(new Date(iso), tz));

describe("HON-304: a disinfectant due today raises its own notice", () => {
  it("due today is an amber, actionable notice that links to its record", () => {
    const [n, ...rest] = computeDisinfectantNotices([row("r1", "2026-07-13")], "2026-07-13");
    expect(rest).toEqual([]);
    expect(n.state).toBe("due_today");
    expect(n.tone).toBe("warning");
    expect(n.title).toBe("Disinfectant replacement due today.");
    expect(n.daysOverdue).toBe(0);
    expect(n.statusText).toBe("Due today");
    expect(n.href).toBe("/records?section=disinfectants&record=r1#disinfectant-r1");
  });
  it("overdue stays urgent and says how many days overdue", () => {
    const [n] = computeDisinfectantNotices([row("r1", "2026-07-10")], "2026-07-13");
    expect(n.state).toBe("overdue");
    expect(n.tone).toBe("danger");
    expect(n.title).toBe("Replace disinfectant now");
    expect(n.statusText).toBe("3 days overdue");
  });
  it("due soon and scheduled raise nothing", () => {
    expect(computeDisinfectantNotices([row("a", "2026-07-14"), row("b", "2026-09-01")], "2026-07-13")).toEqual([]);
  });
});

describe("HON-304: due today becoming overdue is one notice, not two", () => {
  it("keeps the same id across midnight and only changes state", () => {
    const r = row("r1", "2026-07-13");
    const today = computeDisinfectantNotices([r], "2026-07-13");
    const tomorrow = computeDisinfectantNotices([r], "2026-07-14");
    expect(today).toHaveLength(1);
    expect(tomorrow).toHaveLength(1);
    expect(tomorrow[0].id).toBe(today[0].id);
    expect(today[0].id).toBe("disinfectant:r1");
    expect([today[0].state, tomorrow[0].state]).toEqual(["due_today", "overdue"]);
    expect(tomorrow[0].statusText).toBe("1 day overdue");
  });
});

describe("HON-304: several disinfectants are tracked separately", () => {
  it("one notice per record, overdue first (most overdue first), then due today, ties by id", () => {
    const out = computeDisinfectantNotices(
      [row("t2", "2026-07-13"), row("o1", "2026-07-12"), row("t1", "2026-07-13"), row("o9", "2026-07-01"), row("s", "2026-07-20")],
      "2026-07-13",
    );
    expect(out.map((n) => [n.recordId, n.state])).toEqual([
      ["o9", "overdue"],
      ["o1", "overdue"],
      ["t1", "due_today"],
      ["t2", "due_today"],
    ]);
    expect(new Set(out.map((n) => n.id)).size).toBe(4);
  });
});

describe("HON-304: replacement or disposal clears the notice", () => {
  it("a record marked discarded (replaced) on its due date raises nothing", () => {
    expect(computeDisinfectantNotices([row("r1", "2026-07-13", "2026-07-13")], "2026-07-13")).toEqual([]);
  });
  it("a record disposed of while overdue raises nothing, and only that record clears", () => {
    const out = computeDisinfectantNotices(
      [row("gone", "2026-07-01", "2026-07-12"), row("kept", "2026-07-01"), row("today", "2026-07-13")],
      "2026-07-13",
    );
    expect(out.map((n) => n.recordId)).toEqual(["kept", "today"]);
  });
});

describe("HON-304: the day is the studio's local calendar day, across DST and midnight", () => {
  const due = [row("r1", "2026-03-08")];
  it("New York spring-forward day (8 Mar 2026): 23:59 local is due today, 00:00 next day is overdue", () => {
    expect(at("2026-03-09T03:59:00Z", "America/New_York", due)[0].state).toBe("due_today");
    expect(at("2026-03-09T04:00:00Z", "America/New_York", due)[0].state).toBe("overdue");
    expect(at("2026-03-08T04:59:00Z", "America/New_York", due)).toEqual([]);
    expect(at("2026-03-08T05:00:00Z", "America/New_York", due)[0].state).toBe("due_today");
  });
  it("London fall-back day (25 Oct 2026, a 25-hour day): due today from 00:00 to 23:59 local", () => {
    const d = [row("r1", "2026-10-25")];
    expect(at("2026-10-24T22:59:00Z", "Europe/London", d)).toEqual([]);
    expect(at("2026-10-24T23:00:00Z", "Europe/London", d)[0].state).toBe("due_today");
    expect(at("2026-10-25T23:59:00Z", "Europe/London", d)[0].state).toBe("due_today");
    expect(at("2026-10-26T00:00:00Z", "Europe/London", d)[0].state).toBe("overdue");
  });
  it("Sydney DST start (4 Oct 2026): the server's UTC day is not the studio's day", () => {
    const d = [row("r1", "2026-10-04")];
    expect(at("2026-10-03T13:59:00Z", "Australia/Sydney", d)).toEqual([]);
    expect(at("2026-10-03T14:00:00Z", "Australia/Sydney", d)[0].state).toBe("due_today");
    expect(at("2026-10-04T12:59:00Z", "Australia/Sydney", d)[0].state).toBe("due_today");
    expect(at("2026-10-04T13:00:00Z", "Australia/Sydney", d)[0].state).toBe("overdue");
  });
  it("days overdue count whole calendar days across a DST change", () => {
    const [n] = at("2026-03-10T16:00:00Z", "America/New_York", [row("r1", "2026-03-07")]);
    expect(n.daysOverdue).toBe(3);
    const [m] = at("2026-10-27T12:00:00Z", "Europe/London", [row("r1", "2026-10-24")]);
    expect(m.daysOverdue).toBe(3);
  });
});

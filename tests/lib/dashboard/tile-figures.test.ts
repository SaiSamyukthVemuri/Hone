import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ range: vi.fn() }));
vi.mock("@/lib/booking/queries", () => ({ getAppointmentsForRange: db.range }));

import { calendarLoadRange } from "@/lib/calendar/calendar-load-range";
import { buildTimeInsights, insightPeriod } from "@/lib/calendar/time-insights";
import { rosterInsightSelection, rosterVisits, type RosterScope } from "@/lib/dashboard/roster-scope";
import { daysAhead, loadDaysAhead } from "@/lib/dashboard/tile-figures";

const TZ = "America/Toronto";
const NOW = new Date("2026-11-19T18:00:00Z");
const STUDIO = { id: "studio-1", timezone: TZ };
const owner = { id: "pr-1", role: "owner" };
const practitioner = { id: "pr-2", role: "practitioner" };

type Row = Parameters<typeof daysAhead>[0]["visits"][number];
const visit = (id: string, starts_at: string, minutes: number, who: string | null, status: Row["status"] = "confirmed", service = "Electrolysis"): Row => ({
  id,
  status,
  starts_at,
  ends_at: new Date(Date.parse(starts_at) + minutes * 60_000).toISOString(),
  duration_minutes: minutes,
  practitioner_id: who,
  practitioner: who ? { id: who, display_name: "Someone", color: "teal" } : null,
  service: { name: service },
} as Row);

const ROWS = [
  visit("overnight", "2026-11-19T04:30:00Z", 60, "pr-1", "completed"),
  visit("done", "2026-11-19T14:00:00Z", 60, "pr-1", "completed"),
  visit("missed", "2026-11-19T15:00:00Z", 30, "pr-2", "no_show"),
  visit("to-finish", "2026-11-19T16:00:00Z", 45, "pr-1"),
  visit("cancelled", "2026-11-19T18:05:00Z", 60, "pr-1", "cancelled"),
  visit("in-chair", "2026-11-19T17:45:00Z", 60, "pr-2"),
  visit("next", "2026-11-19T18:25:00Z", 45, "pr-2", "confirmed", "Laser"),
  visit("later", "2026-11-19T21:00:00Z", 60, "pr-1"),
  visit("no-one", "2026-11-19T22:00:00Z", 30, null),
  visit("crosses", "2026-11-21T04:30:00Z", 60, "pr-1"),
  visit("day-eight", "2026-11-26T15:00:00Z", 60, "pr-1"),
];
const figures = (scope: RosterScope, viewerId = "pr-1", visits = ROWS, now = NOW) => daysAhead({ visits, now, timezone: TZ, scope, viewerId });

describe("appointments today", () => {
  it("counts every visit but the cancelled ones, and splits them into completed, remaining, to finish and no-show", () => {
    const { today } = figures("everyone");
    expect(today).toEqual({ total: 7, completed: 1, remaining: 4, toFinish: 1, noShows: 1 });
    expect(today.completed + today.remaining + today.toFinish + today.noShows).toBe(today.total);
  });

  it.each([["everyone", "pr-1"], ["mine", "pr-1"], ["mine", "pr-2"]] as const)("agrees with the visit list under %s for %s", (scope, viewerId) => {
    const { startUtc, endUtc } = calendarLoadRange("day", "2026-11-19", TZ);
    const dayRows = ROWS.filter((r) => Date.parse(r.starts_at) >= startUtc.getTime() && Date.parse(r.starts_at) < endUtc.getTime());
    const list = rosterVisits(dayRows, scope, viewerId);
    const { today } = figures(scope, viewerId);
    expect(today.total).toBe(list.length);
    expect(today.completed).toBe(list.filter((r) => r.status === "completed").length);
  });

  it("uses the studio's day, not the server's: a visit at 11:30 pm the evening before is not today's", () => {
    expect(rosterVisits(ROWS, "everyone", "pr-1").some((r) => r.id === "overnight")).toBe(true);
    expect(figures("everyone").today.completed).toBe(1);
  });

  it("an empty day is all zeros", () => {
    expect(figures("everyone", "pr-1", [])).toMatchObject({ today: { total: 0, completed: 0, remaining: 0, toFinish: 0, noShows: 0 }, next: null, hours: { minutes: 0 } });
  });
});

describe("next appointment", () => {
  it("is the first confirmed visit that has not started, never one in progress or cancelled", () => {
    expect(figures("everyone").next).toEqual({ id: "next", startsAt: "2026-11-19T18:25:00Z", service: "Laser", minutes: 45 });
  });

  it("Mine looks at the viewer's own visits, on a later day too", () => {
    expect(figures("mine", "pr-1").next?.id).toBe("later");
    expect(figures("mine", "pr-1", ROWS, new Date("2026-11-19T21:30:00Z")).next?.id).toBe("crosses");
  });

  it("carries no client", () => {
    expect(Object.keys(figures("everyone").next!).sort()).toEqual(["id", "minutes", "service", "startsAt"]);
  });
});

describe("treatment hours", () => {
  it("counts seven studio days, splits a visit over midnight and leaves out cancelled and later visits", () => {
    const { hours } = figures("everyone");
    expect(hours.days.map((d) => d.minutes)).toEqual([30 + 60 + 30 + 45 + 60 + 45 + 60 + 30, 30, 30, 0, 0, 0, 0]);
    expect(hours.minutes).toBe(hours.days.reduce((sum, d) => sum + d.minutes, 0));
  });

  it.each(["everyone", "mine"] as const)("today's hours are the Calendar day view's hours under %s", (scope) => {
    const { startUtc, endUtc } = calendarLoadRange("day", "2026-11-19", TZ);
    const calendar = buildTimeInsights({ appointments: ROWS, period: insightPeriod(startUtc, endUtc), selection: rosterInsightSelection(scope, "pr-1"), practitioners: [], periodLabel: "Today" } as Parameters<typeof buildTimeInsights>[0]);
    expect(calendar.minutes).toBeGreaterThan(0);
    expect(figures(scope).hours.days[0]!.minutes).toBe(calendar.minutes);
  });
});

describe("one read feeds all three tiles", () => {
  beforeEach(() => {
    db.range.mockReset().mockResolvedValue(ROWS);
  });

  it("asks once for the seven studio days and the evening before", async () => {
    await loadDaysAhead(owner, STUDIO, "everyone", NOW);
    expect(db.range).toHaveBeenCalledTimes(1);
    expect(db.range).toHaveBeenCalledWith("studio-1", "2026-11-18T05:00:00.000Z", "2026-11-26T05:00:00.000Z");
  });

  it("a practitioner who asks for Everyone still gets only their own work", async () => {
    expect(await loadDaysAhead(practitioner, STUDIO, "everyone", NOW)).toEqual(figures("mine", "pr-2"));
    expect(await loadDaysAhead(owner, STUDIO, "everyone", NOW)).toEqual(figures("everyone"));
  });

  it("a failed read is a failure, not an empty day", async () => {
    db.range.mockRejectedValue(new Error("down"));
    await expect(loadDaysAhead(owner, STUDIO, "everyone", NOW)).rejects.toThrow();
  });
});

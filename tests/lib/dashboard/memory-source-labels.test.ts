import { describe, expect, it } from "vitest";
import { createMemorySourceLabels, memorySourceLabels, studioDayKey, studioDayLabel, type MemorySources } from "@/lib/dashboard/memory-source-labels";
import { compactSummary } from "@/lib/dashboard/today-treatment-summary";
import { toDashboardPrepSummary, toDisclosureSummary } from "@/lib/dashboard/dashboard-prep-summary";
import { buildTodayWorkflow, type TodayWorkflowInput } from "@/lib/dashboard/today-workflow";
import type { AppointmentPrepMemory } from "@/lib/sessions/appointment-prep-memory";
import { DASHBOARD_WITH_ROWS } from "../../app/dashboard/helpers/dashboard-source";
const NOW = "2026-11-12T15:00:00Z";
const TZ = "America/New_York";
const src = (over: Partial<MemorySources> = {}): MemorySources => ({ latestAt: "2026-11-10T15:00:00Z", notes: null, setup: null, ...over });
describe("memorySourceLabels", () => {
  it("the same visit is dated, with no excuse", () => {
    const l = memorySourceLabels(
      src({ notes: { at: "2026-11-10T15:00:00Z", isLatest: true }, setup: { at: "2026-11-10T15:00:00Z", isLatest: true } }),
      NOW,
      TZ,
    );
    expect(l).toEqual({ notes: "Notes from 10 Nov", setup: "Setup from 10 Nov" });
  });
  it("an earlier source names its own date AND the latest visit's, and why", () => {
    const l = memorySourceLabels(
      src({ notes: { at: "2026-10-03T15:00:00Z", isLatest: false }, setup: { at: "2026-10-20T15:00:00Z", isLatest: false } }),
      NOW,
      TZ,
    );
    expect(l.notes).toBe("Notes from 3 Oct (the latest visit on 10 Nov has no notes)");
    expect(l.setup).toBe("Setup from 20 Oct (the latest visit on 10 Nov has no charted setup)");
  });
  it("never presents an earlier source as the latest, even when the latest date cannot be shown", () => {
    const l = memorySourceLabels({ latestAt: null, notes: { at: "2026-10-03T15:00:00Z", isLatest: false }, setup: null }, NOW, TZ);
    expect(l.notes).toBe("Notes from 3 Oct (an earlier visit)");
  });
  it("no source means no label (no history is not a source)", () => {
    expect(memorySourceLabels(src(), NOW, TZ)).toEqual({ notes: null, setup: null });
    expect(memorySourceLabels(null, NOW, TZ)).toEqual({ notes: null, setup: null });
    expect(memorySourceLabels(undefined, NOW, TZ)).toEqual({ notes: null, setup: null });
  });
  it("adds the year only when the source is not in the studio's current year", () => {
    expect(studioDayLabel("2025-12-30T15:00:00Z", NOW, TZ)).toBe("30 Dec 2025");
    expect(studioDayLabel("2026-01-02T15:00:00Z", NOW, TZ)).toBe("2 Jan");
  });
  it("dates are the STUDIO's calendar day, not UTC and not the server's", () => {
    expect(studioDayLabel("2026-10-04T02:30:00Z", NOW, "America/New_York")).toBe("3 Oct");
    expect(studioDayLabel("2026-10-04T02:30:00Z", NOW, "UTC")).toBe("4 Oct");
    expect(studioDayLabel("2026-10-04T02:30:00Z", NOW, "Pacific/Auckland")).toBe("4 Oct");
  });
  it("an unusable date or timezone never throws and never invents a date", () => {
    expect(studioDayLabel("not a date", NOW, TZ)).toBeNull();
    expect(studioDayLabel("2026-10-03T15:00:00Z", NOW, "Not/AZone")).toBe("3 Oct");
    expect(memorySourceLabels(src({ notes: { at: "nope", isLatest: false } }), NOW, TZ).notes).toBeNull();
  });
});
describe("Dashboard source labels across visits", () => {
  it("builds formatters only for the dates needed and reuses them across rows", () => {
    const original = Intl.DateTimeFormat;
    let built = 0;
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) {
        built++;
        return Reflect.construct(target, args);
      },
    });
    try {
      const labels = createMemorySourceLabels(NOW, TZ);
      expect(labels(undefined)).toEqual({ notes: null, setup: null });
      expect(built).toBe(0);
      for (const day of ["11", "12", "13"]) {
        const notes = { at: `2025-10-${day}T15:00:00Z`, isLatest: false };
        expect(labels(src({ notes })).notes).toBe(`Notes from ${day} Oct 2025 (the latest visit on 10 Nov has no notes)`);
      }
      expect(built).toBeGreaterThan(0);
      expect(built).toBeLessThanOrEqual(4);
    } finally {
      Intl.DateTimeFormat = original;
    }
  });
  it("uses each render's studio day and current year, even when renders interleave", () => {
    const now = "2027-01-01T04:59:59Z";
    const newYork = createMemorySourceLabels(now, TZ);
    const utc = createMemorySourceLabels(now, "UTC");
    const nextYear = createMemorySourceLabels("2027-01-01T05:00:00Z", TZ);
    const sources = src({
      latestAt: "2027-01-01T00:01:00Z",
      notes: { at: "2026-12-31T23:59:00Z", isLatest: false },
      setup: { at: "2027-01-01T00:01:00Z", isLatest: true },
    });

    expect(newYork(sources)).toEqual({ notes: "Notes from 31 Dec", setup: "Setup from 31 Dec" });
    expect(utc(sources)).toEqual({
      notes: "Notes from 31 Dec 2026 (the latest visit on 1 Jan has no notes)",
      setup: "Setup from 1 Jan",
    });
    expect(nextYear(sources)).toEqual({ notes: "Notes from 31 Dec 2026", setup: "Setup from 31 Dec 2026" });
    expect(newYork(src({ setup: { at: "2026-01-02T03:00:00Z", isLatest: true } }))).toEqual({
      notes: null,
      setup: "Setup from 1 Jan",
    });
  });
  it("falls back to UTC for the labels and day comparison without retaining a previous source", () => {
    const labels = createMemorySourceLabels("2027-01-01T00:10:00Z", "Not/AZone");
    const notes = { at: "2026-12-31T23:58:00Z", isLatest: false };
    expect(labels(src({ latestAt: "2026-12-31T23:59:00Z", notes })).notes).toBe("Notes from 31 Dec 2026");
    expect(labels(src({ latestAt: "2027-01-01T00:00:00Z", notes })).notes).toBe(
      "Notes from 31 Dec 2026 (the latest visit on 1 Jan has no notes)",
    );
    expect(labels(src({ latestAt: "invalid", notes }))).toEqual({ notes: "Notes from 31 Dec 2026 (an earlier visit)", setup: null });
    expect(labels(undefined)).toEqual({ notes: null, setup: null });
  });
});
describe("the labels reach the row through the workflow, and only with something to label", () => {
  const base: TodayWorkflowInput = {
    appointmentId: "a", clientId: "c", clientName: "Test Client", timeLabel: "9:00 AM", status: "confirmed", serviceName: null,
    unavailable: false, hasHistory: true, nextVisitNote: "plan text", cautionNote: null, setupLine: "27.12 MHz",
    reminders: [], intake: "none", charting: "none",
    notesSourceLabel: "Notes from 3 Oct (the latest visit on 10 Nov has no notes)",
    setupSourceLabel: "Setup from 20 Oct (the latest visit on 10 Nov has no charted setup)",
  };
  const one = (over: Partial<TodayWorkflowInput>) => buildTodayWorkflow([{ ...base, ...over }]).items[0];
  it("no note shown means no notes label; no setup shown means no setup label", () => {
    const w = one({ nextVisitNote: null, cautionNote: null, setupLine: null });
    expect(w.notesSourceLabel).toBeNull();
    expect(w.setupSourceLabel).toBeNull();
  });
  it("a failed or absent history read shows no source line at all", () => {
    expect(one({ hasHistory: false }).notesSourceLabel).toBeNull();
    expect(one({ unavailable: true, hasHistory: false }).notesSourceLabel).toBeNull();
  });
  it("an input without labels (older callers) labels nothing", () => {
    const { notesSourceLabel: _n, setupSourceLabel: _s, ...legacy } = base;
    void _n; void _s;
    const w = buildTodayWorkflow([legacy]).items[0];
    expect(w.notesSourceLabel).toBeNull();
    expect(w.setupSourceLabel).toBeNull();
  });
});
describe("the treatment strip's date is the studio's calendar day (no server-locale date)", () => {
  const memory = { startedAt: "2026-10-04T02:30:00Z", modality: "electrolysis", areaHeadline: "Chin", totalMinutes: 30 } as unknown as AppointmentPrepMemory;
  it("uses the studio timezone when given one", () => {
    expect(compactSummary(memory, "America/New_York")).toContain("Oct 3, 2026");
    expect(compactSummary(memory, "UTC")).toContain("Oct 4, 2026");
  });
  it("the dashboard summary passes the timezone through and carries the plan note's source line", () => {
    const s = toDashboardPrepSummary({ memory, unavailable: false, planNote: "plan", timeZone: "America/New_York", planSourceLabel: "Notes from 3 Oct (the latest visit on 10 Nov has no notes)" });
    expect(s.compactSummary).toContain("Oct 3, 2026");
    expect(s.rememberSource).toContain("3 Oct");
    expect(toDashboardPrepSummary({ memory: null, unavailable: false, planNote: null, planSourceLabel: "x" }).rememberSource).toBeNull();
    expect(Object.keys(toDisclosureSummary(s)).sort()).toEqual(["compactSummary", "hasTreatment", "unavailable"]);
  });
});
describe("Codex P2: the off-Today plan label names what is actually missing", () => {
  const sources = { latestAt: "2026-11-10T15:00:00Z", notes: { at: "2026-10-03T15:00:00Z", isLatest: false }, setup: null };
  it("a plan from an earlier visit says the latest visit has no PLAN for next time, never that it has no notes (it may have a caution)", () => {
    const l = memorySourceLabels({ ...sources, notesKind: "plan" }, "2026-11-12T12:00:00Z", "America/New_York");
    expect(l.notes).toBe("Plan from 3 Oct (the latest visit on 10 Nov has no plan for next time)");
    expect(l.notes).not.toContain("has no notes");
  });
  it("the Today pick keeps its wording (a skipped visit there has neither a plan nor a caution)", () => {
    const l = memorySourceLabels(sources, "2026-11-12T12:00:00Z", "America/New_York");
    expect(l.notes).toBe("Notes from 3 Oct (the latest visit on 10 Nov has no notes)");
  });
  it("the same plan from the latest visit is just dated", () => {
    expect(memorySourceLabels({ ...sources, notes: { at: "2026-11-10T15:00:00Z", isLatest: true }, notesKind: "plan" }, "2026-11-12T12:00:00Z", "America/New_York").notes).toBe("Plan from 10 Nov");
  });
});
describe("the dashboard dates the caution and scopes its one-visit plan separately", () => {
  it("uses the studio-local source label only on a verified clinical caution", () => {
    const page = DASHBOARD_WITH_ROWS;
    expect(page).toContain("const sourceLabels = createMemorySourceLabels(renderNow.toISOString(), studio.timezone);");
    expect(page).toContain("const labels = sourceLabels(preview?.sources);");
    expect(page).toContain("notesSourceLabel: labels.notes");
    expect(page).toContain("=> (workflow && !workflow.unavailable && workflow.hasHistory ? workflow : null);");
    expect(page).toContain("const history = readableHistory(row);");
    expect(page).toContain("cautionSource={history?.notesSourceLabel ?? null}");
    expect(page).toMatch(/planNote: plansForVisit\.get\(appt\.id\) \?\? null/);
    expect(page).not.toMatch(/planNote: load\.narrative\.plan|planSourceLabel: memorySourceLabels/);
  });
});
describe("HON-10: a skipped latest visit on the same studio day is not excused", () => {
  const same = (over: Partial<MemorySources>) => memorySourceLabels({ latestAt: "2026-11-05T19:00:00Z", notes: null, setup: null, ...over }, NOW, TZ);
  it("a same-day empty draft after the note-bearing visit: dated, with no parenthetical", () => {
    const l = same({ notes: { at: "2026-11-05T15:00:00Z", isLatest: false }, setup: { at: "2026-11-05T15:00:00Z", isLatest: false } });
    expect(l).toEqual({ notes: "Notes from 5 Nov", setup: "Setup from 5 Nov" });
  });
  it("the plan kind and the earlier-visit-with-an-unshowable-latest case keep their own behaviour", () => {
    expect(same({ notes: { at: "2026-11-05T15:00:00Z", isLatest: false }, notesKind: "plan" }).notes).toBe("Plan from 5 Nov");
    expect(memorySourceLabels({ latestAt: null, notes: { at: "2026-11-05T15:00:00Z", isLatest: false }, setup: null }, NOW, TZ).notes).toBe("Notes from 5 Nov (an earlier visit)");
  });
  it("a different studio day keeps the explanation", () => {
    expect(same({ notes: { at: "2026-11-04T15:00:00Z", isLatest: false } }).notes).toBe("Notes from 4 Nov (the latest visit on 5 Nov has no notes)");
  });
  it("'same day' is the STUDIO's day, not UTC: two UTC days that are one New York day are the same; one UTC day that is two New York days is not", () => {
    expect(memorySourceLabels({ latestAt: "2026-11-05T03:00:00Z", notes: { at: "2026-11-04T23:00:00Z", isLatest: false }, setup: null }, NOW, TZ).notes).toBe("Notes from 4 Nov");
    expect(memorySourceLabels({ latestAt: "2026-11-05T15:00:00Z", notes: { at: "2026-11-05T03:00:00Z", isLatest: false }, setup: null }, NOW, TZ).notes).toBe("Notes from 4 Nov (the latest visit on 5 Nov has no notes)");
  });
});
describe("HON-10: the same-day check compares a studio date key", () => {
  it("studioDayKey is yyyy-mm-dd in the STUDIO's calendar, null for an unusable date, and falls back to UTC for an unusable zone like the label does", () => {
    expect(studioDayKey("2026-10-04T02:30:00Z", "America/New_York")).toBe("2026-10-03");
    expect(studioDayKey("2026-10-04T02:30:00Z", "UTC")).toBe("2026-10-04");
    expect(studioDayKey("2026-10-04T02:30:00Z", "Pacific/Auckland")).toBe("2026-10-04");
    expect(studioDayKey("not-a-date", "UTC")).toBeNull();
    expect(studioDayKey("2026-10-04T02:30:00Z", "Not/AZone")).toBe("2026-10-04");
    expect(studioDayLabel("2026-10-04T02:30:00Z", NOW, "Not/AZone")).toBe("4 Oct");
  });
  const labels = createMemorySourceLabels(NOW, TZ);
  const labelFor = (latestAt: string, at: string) => labels({ latestAt, notes: { at, isLatest: false }, setup: null }).notes;
  it("FALL-BACK day (New York, 1 Nov 2026, 25 hours): 00:30 and 23:59 are one studio day although they are 24h29m apart; 00:00 the next morning is another", () => {
    expect(labelFor("2026-11-02T04:59:00Z", "2026-11-01T04:30:00Z")).toBe("Notes from 1 Nov");
    expect(labelFor("2026-11-02T05:00:00Z", "2026-11-01T04:30:00Z")).toBe("Notes from 1 Nov (the latest visit on 2 Nov has no notes)");
  });
  it("SPRING-FORWARD day (New York, 8 Mar 2026, 23 hours): 00:00 and 23:59 are one studio day; 00:00 the next morning is another", () => {
    expect(labelFor("2026-03-09T03:59:00Z", "2026-03-08T05:00:00Z")).toBe("Notes from 8 Mar");
    expect(labelFor("2026-03-09T04:00:00Z", "2026-03-08T05:00:00Z")).toBe("Notes from 8 Mar (the latest visit on 9 Mar has no notes)");
  });
});

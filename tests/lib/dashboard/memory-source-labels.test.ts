import { describe, expect, it } from "vitest";
import { memorySourceLabels, studioDayKey, studioDayLabel, type MemorySources } from "@/lib/dashboard/memory-source-labels";
import { compactSummary } from "@/lib/dashboard/today-treatment-summary";
import { toDashboardPrepSummary, toDisclosureSummary } from "@/lib/dashboard/dashboard-prep-summary";
import { buildTodayWorkflow, type TodayWorkflowInput } from "@/lib/dashboard/today-workflow";
import type { AppointmentPrepMemory } from "@/lib/sessions/appointment-prep-memory";

// Where a Today-row memory line came from, said out loud. Synthetic data only.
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
    // 2026-10-04T02:30Z is 3 Oct 22:30 in New York.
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

describe("the labels reach the row through the workflow, and only with something to label", () => {
  const base: TodayWorkflowInput = {
    appointmentId: "a", clientId: "c", clientName: "Test Client", timeLabel: "9:00 AM", status: "confirmed", serviceName: null,
    unavailable: false, hasHistory: true, nextVisitNote: "plan text", cautionNote: null, setupLine: "27.12 MHz",
    reminders: [], intake: "none", charting: "none",
    notesSourceLabel: "Notes from 3 Oct (the latest visit on 10 Nov has no notes)",
    setupSourceLabel: "Setup from 20 Oct (the latest visit on 10 Nov has no charted setup)",
  };
  const one = (over: Partial<TodayWorkflowInput>) => buildTodayWorkflow([{ ...base, ...over }]).items[0];
  it("carries both labels when notes and setup are shown", () => {
    const w = one({});
    expect(w.notesSourceLabel).toContain("3 Oct");
    expect(w.setupSourceLabel).toContain("20 Oct");
  });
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
    // The browser-bound projection still carries no note and no source line.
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
  it("uses the studio-local source label only on a verified clinical caution", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
    expect(page).toMatch(/memorySourceLabels\(preview\?\.sources, nowIsoForLabels, studio\.timezone\)/);
    expect(page).toMatch(/cautionSource=\{workflow && !workflow\.unavailable && workflow\.hasHistory \? workflow\.notesSourceLabel : null\}/);
    expect(page).toMatch(/planNote: plansForVisit\.get\(appt\.id\) \?\? null/);
    expect(page).not.toMatch(/planNote: load\.narrative\.plan|planSourceLabel: memorySourceLabels/);
  });
});

// HON-10, the same-day wording. A skipped "latest visit" that falls on the SAME studio calendar day as the source used to read
// "Notes from 5 Nov (the latest visit on 5 Nov has no notes)": true of two sessions that day (an abandoned empty draft after the charted one is
// common), but it says the 5 Nov visit has no notes right beside notes from 5 Nov. When the days are equal there is nothing to excuse, so the label is
// just dated. A DIFFERENT day keeps the explanation: that is the case the parenthetical exists for. Which visit is picked never changes.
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
    // 2026-11-04T23:00Z is 4 Nov 18:00 in New York; 2026-11-05T03:00Z is 4 Nov 22:00 there: the same studio day.
    expect(memorySourceLabels({ latestAt: "2026-11-05T03:00:00Z", notes: { at: "2026-11-04T23:00:00Z", isLatest: false }, setup: null }, NOW, TZ).notes).toBe("Notes from 4 Nov");
    // 2026-11-05T03:00Z is 4 Nov in New York and 2026-11-05T15:00Z is 5 Nov: one UTC day, two studio days.
    expect(memorySourceLabels({ latestAt: "2026-11-05T15:00:00Z", notes: { at: "2026-11-05T03:00:00Z", isLatest: false }, setup: null }, NOW, TZ).notes).toBe("Notes from 4 Nov (the latest visit on 5 Nov has no notes)");
  });
});

// HON-10 follow-up. "Same studio day" is decided on a DATE KEY (en-CA yyyy-mm-dd through the studio's Intl time zone), never on the label text, so a future
// shorter or reworded label format cannot silently break it.
describe("HON-10: the same-day check compares a studio date key", () => {
  it("studioDayKey is yyyy-mm-dd in the STUDIO's calendar, null for an unusable date, and falls back to UTC for an unusable zone like the label does", () => {
    expect(studioDayKey("2026-10-04T02:30:00Z", "America/New_York")).toBe("2026-10-03");
    expect(studioDayKey("2026-10-04T02:30:00Z", "UTC")).toBe("2026-10-04");
    expect(studioDayKey("2026-10-04T02:30:00Z", "Pacific/Auckland")).toBe("2026-10-04");
    expect(studioDayKey("not-a-date", "UTC")).toBeNull();
    expect(studioDayKey("2026-10-04T02:30:00Z", "Not/AZone")).toBe("2026-10-04");
    expect(studioDayLabel("2026-10-04T02:30:00Z", NOW, "Not/AZone")).toBe("4 Oct");
  });
  const labelFor = (latestAt: string, at: string) => memorySourceLabels({ latestAt, notes: { at, isLatest: false }, setup: null }, NOW, TZ).notes;
  it("FALL-BACK day (New York, 1 Nov 2026, 25 hours): 00:30 and 23:59 are one studio day although they are 24h29m apart; 00:00 the next morning is another", () => {
    // 2026-11-01T04:30Z = 00:30 EDT; 2026-11-02T04:59Z = 23:59 EST (clocks went back at 06:00Z); 2026-11-02T05:00Z = 00:00 EST on 2 Nov.
    expect(labelFor("2026-11-02T04:59:00Z", "2026-11-01T04:30:00Z")).toBe("Notes from 1 Nov");
    expect(labelFor("2026-11-02T05:00:00Z", "2026-11-01T04:30:00Z")).toBe("Notes from 1 Nov (the latest visit on 2 Nov has no notes)");
  });
  it("SPRING-FORWARD day (New York, 8 Mar 2026, 23 hours): 00:00 and 23:59 are one studio day; 00:00 the next morning is another", () => {
    // 2026-03-08T05:00Z = 00:00 EST; 2026-03-09T03:59Z = 23:59 EDT (clocks went forward at 07:00Z); 2026-03-09T04:00Z = 00:00 EDT on 9 Mar.
    expect(labelFor("2026-03-09T03:59:00Z", "2026-03-08T05:00:00Z")).toBe("Notes from 8 Mar");
    expect(labelFor("2026-03-09T04:00:00Z", "2026-03-08T05:00:00Z")).toBe("Notes from 8 Mar (the latest visit on 9 Mar has no notes)");
  });
});

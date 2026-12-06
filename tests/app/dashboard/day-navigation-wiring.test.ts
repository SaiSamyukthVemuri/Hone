import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPOSED_DASHBOARD } from "./helpers/composed-dashboard";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const PAGE = COMPOSED_DASHBOARD;
const SNAPSHOT = read("app/(app)/dashboard/practice-snapshot.tsx");
const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const CODE = strip(PAGE);
const SNAPSHOT_CODE = strip(SNAPSHOT);

describe("the selected day is resolved once, defensively, from the URL", () => {
  it("the raw param never reaches a date helper unvalidated", () => {
    expect(CODE).toMatch(
      /const selectedDayLocal = resolveSelectedDay\(sp\.day, todayLocal\)/,
    );
    expect((CODE.match(/sp\.day/g) ?? []).length).toBe(1);
  });

  it("actual-today is still its own value and is NOT redefined from the URL", () => {
    expect(CODE).toMatch(/const todayLocal = todayInTz\(studio\.timezone\)/);
    expect((CODE.match(/const todayLocal =/g) ?? []).length).toBe(1);
    expect(CODE).not.toMatch(/todayLocal = selectedDay/);
  });

  it("the surfaces anchored to ACTUAL today still read todayLocal", () => {
    expect(CODE).toMatch(/getClientBirthdaysForMonth\([^)]*todayLocal/s);
    expect(CODE).toMatch(/getExpiringSterileItems\(studio\.id, todayLocal\)/);
    expect(CODE).toMatch(/todayLocal,\s*\}\)/);
  });

  it("the 'am I on today' test compares against that ONE value", () => {
    expect(CODE).toMatch(
      /const viewingToday = isViewingTodayFn\(selectedDayLocal, todayLocal\)/,
    );
    expect((CODE.match(/todayInTz\(/g) ?? []).length).toBe(1);
  });
});

describe("the roster window is the SELECTED day, and it is DST-correct", () => {
  it("both bounds come from local midnight — never start-plus-24h", () => {
    expect(CODE).toMatch(
      /utcInstantFromLocal\(selectedDayLocal, "00:00", studio\.timezone\)/,
    );
    expect(CODE).toMatch(
      /utcInstantFromLocal\(selectedDayEndLocal, "00:00", studio\.timezone\)/,
    );
    expect(CODE).toMatch(/const selectedDayEndLocal = addDays\(selectedDayLocal, 1\)/);
    expect(CODE).not.toMatch(/86_?400_?000|24 \* 60 \* 60 \* 1000/);
  });
});

describe("OFF TODAY THE PAGE ASKS NO HISTORY QUESTION — the load-bearing rule", () => {
  it("the BEFORE-TODAY loader is still skipped off Today", () => {
    expect(CODE).toMatch(/viewingToday\s*\?\s*getBeforeTodayPreviews\(/);
    expect(CODE.match(/getBeforeTodayPreviews\(/g) ?? []).toHaveLength(1);
  });

  it("the APPOINTMENT-PREP loader now runs for the selected day", () => {
    expect(CODE).not.toMatch(/const prepLoads = !viewingToday/);
    expect(CODE).toMatch(/loadLastChartedTreatmentsForClients\(\{/);
    expect(CODE.match(/loadLastChartedTreatmentsForClients\(/g) ?? []).toHaveLength(1);
    expect(CODE).not.toMatch(/viewingToday\s*\?\s*loadLastChartedTreatmentsForClients\(/);
    expect(CODE).toMatch(/requestKey: a\.id/);
    expect(CODE).toMatch(/before: a\.starts_at/);
    expect(CODE).toMatch(/excludeAppointmentId: a\.id/);
  });

  it("the workflow INPUTS are empty off today, so no row can carry a history claim", () => {
    expect(CODE).toMatch(
      /const todayWorkflowInputs: TodayWorkflowInput\[\] = \(\s*viewingToday \? visibleAppointments : \[\]\s*\)\.map/,
    );
  });

  it("limits relationship claims, caution and record reminders to an actual Today workflow", () => {
    expect(CODE).toMatch(/\{workflow && !workflow\.unavailable && !workflow\.hasHistory && !prepSummary\.hasTreatment && !prepSummary\.unavailable && \(\s*<p[^>]*>New client · No charted history yet/);
    expect(CODE).toMatch(/caution=\{workflow && !workflow\.unavailable && workflow\.hasHistory \? workflow\.caution : null\}/);
    expect(CODE).toMatch(/\{workflow && workflow\.missingRecords\.length > 0 && \(/);
  });

  it("the treatment memory is NOT behind it — it has its own authority", () => {
    expect(CODE).not.toMatch(/\{workflow\?\.hasHistory && \(/);
    expect(CODE).toMatch(
      /\{\(prepSummary\.hasTreatment \|\| prepSummary\.unavailable\) && \(/,
    );
  });

  it("uses the verified immediate target for the selected appointment, independent of the Today workflow", () => {
    expect(CODE).toMatch(/immediateVisitPlans\(supabase, studio\.id, visibleAppointments, prepLoads\)\)\.catch\(/);
    expect(CODE).toMatch(/planNote: plansForVisit\.get\(appt\.id\) \?\? null/);
    expect(CODE).toMatch(/memory: null,\s*unavailable: false,\s*planNote: null,/);
    expect(CODE).not.toMatch(/planNote: load\.narrative\.plan/);
  });

  it("renders the same one-use plan on its target row on any day, with no older workflow fallback", () => {
    expect(CODE).toContain("{prepSummary.remember && <NextSessionReminder note={prepSummary.remember} />}");
    expect(CODE.match(/\{prepSummary\.remember && /g) ?? []).toHaveLength(1);
    expect(readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8").match(/\{note\}<\/p>/g) ?? []).toHaveLength(1);
    expect(CODE).not.toMatch(/\{workflow\.remember\}/);
  });

  it("the page states NOTHING about history in the unasked direction either", () => {
    expect(CODE).not.toMatch(/History unavailable/);
    expect(CODE).not.toMatch(/Returning client/);
  });

  it("the primary action is never handed a fabricated absence", () => {
    expect(CODE).not.toMatch(/resolveNextAction\(\{/);
    expect(CODE).toMatch(/resolveDayNextAction\(\{/);
    const actionCall = CODE.slice(
      CODE.indexOf("resolveDayNextAction({"),
      CODE.indexOf("});", CODE.indexOf("resolveDayNextAction({")),
    );
    expect(actionCall).toMatch(/history: !historyAsked\s*\?\s*\{ asked: false \}/);
    expect(actionCall).toMatch(
      /prepSummary\.unavailable && !\(workflow\?\.hasHistory \?\? false\)\s*\?\s*\{ asked: false \}/,
    );
    expect(actionCall).toMatch(
      /hasHistory:\s*\(workflow\?\.hasHistory \?\? false\) \|\| prepSummary\.hasTreatment/,
    );
    expect(CODE).toMatch(/historyAsked=\{viewingToday\}/);
  });

  it("resolveNextAction itself is UNTOUCHED, so today's action cannot drift", () => {
    const nextAction = read("lib/dashboard/next-action.ts");
    expect(nextAction).toMatch(/hasHistory: boolean;/);
    expect(nextAction).toMatch(/if \(input\.hasHistory\) \{/);
  });
});

describe("time-relative surfaces stay anchored to the REAL present", () => {
  it("the Current pill cannot appear on a day that is not today", () => {
    expect(CODE).toMatch(
      /const currentAppointmentIdSet = !viewingToday\s*\?\s*new Set<string>\(\)\s*:\s*currentAppointmentIds\(/,
    );
  });
});

describe("the two day controls do not fight each other", () => {
  it("day links carry the period", () => {
    for (const id of ["dashboard-prev-day", "dashboard-today", "dashboard-next-day"]) {
      expect(PAGE, id).toMatch(new RegExp(`data-testid="${id}"`));
    }
    const uses = [...CODE.matchAll(/dashboardDayHref\(\{[\s\S]*?\}\)/g)];
    expect(uses).toHaveLength(3);
    for (const u of uses) expect(u[0]).toMatch(/\bperiod,?\s*\}/);
    expect(CODE).not.toMatch(/href="\/dashboard\?day=/);
  });

  it("period links carry the DAY — they are not hardcoded back to /dashboard", () => {
    expect(SNAPSHOT_CODE).not.toMatch(/`\/dashboard\?period=\$\{/);
    expect(SNAPSHOT_CODE).toMatch(
      /href=\{dashboardDayHref\(\{ day: selectedDay, todayLocal, period: p\.key \}\)\}/,
    );
    expect(CODE).toMatch(
      /<PracticeSnapshot[\s\S]{0,300}?selectedDay=\{selectedDayLocal\}[\s\S]{0,120}?todayLocal=\{todayLocal\}/,
    );
  });

  it("the period pills decline Next's default scroll-to-top", () => {
    expect((SNAPSHOT_CODE.match(/<PendingLink\b/g) ?? []).length).toBe(1);
    expect((SNAPSHOT_CODE.match(/<Link\b/g) ?? []).length).toBe(0);
    const periodLink = SNAPSHOT_CODE.slice(SNAPSHOT_CODE.indexOf("<PendingLink"));
    expect(periodLink).toMatch(/scroll=\{false\}/);
    expect(periodLink).toMatch(/href=\{dashboardDayHref\(/);
    expect(periodLink).toMatch(/aria-current=\{metrics\.period === p\.key/);
  });

  it("the fix is the Link's own behaviour — not a client-side scroll shim", () => {
    expect(SNAPSHOT_CODE).not.toMatch(/"use client"/);
    expect(SNAPSHOT_CODE).not.toMatch(/window\.scrollTo|scrollIntoView/);
    expect(SNAPSHOT_CODE).not.toMatch(/sessionStorage|localStorage/);
    expect(SNAPSHOT_CODE).not.toMatch(/useRouter|router\.replace|router\.push/);
  });

  it("the outward control is disabled at the horizon, never a rejected link", () => {
    expect(CODE).toMatch(/\{canGoBack \? \(/);
    expect(CODE).toMatch(/\{canGoForward \? \(/);
    expect((CODE.match(/data-disabled="true"/g) ?? []).length).toBe(2);
  });
});

describe("#598 survives on every day", () => {
  it("card status and the consultation action are outside the history block", () => {
    const row = CODE.slice(CODE.indexOf("function AppointmentRow("));
    expect(row).toMatch(/\{isOwner && <CardOnFilePill status=\{cardOnFile\} \/>\}/);
    expect(row).toContain("href: `/clients/${appt.client_id}?tab=treatment`");
    expect(readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8")).toMatch(/<PendingLink href=\{consultation\.href\} data-testid="today-consultation-notes"/);
    const historyStart = row.indexOf("{workflow && !workflow.unavailable && !workflow.hasHistory");
    const historyEnd = row.indexOf("</p>", historyStart);
    expect(row.indexOf("<CardOnFilePill")).toBeLessThan(historyStart);
    expect(row.indexOf("tab=treatment")).toBeLessThan(historyStart);
    expect(row.indexOf("tab=treatment")).toBeGreaterThan(row.indexOf("<VisitActionRow"));
    expect(historyEnd).toBeGreaterThan(historyStart);
  });

  it("the card load is still ONE bounded, studio-scoped batch for the day's clients", () => {
    expect(CODE).toMatch(/loadCardOnFileForStudio\(studio\.id, selectedDayClientIds\)/);
    expect((CODE.match(/loadCardOnFileForStudio\(/g) ?? []).length).toBe(1);
  });
});

describe("both Dashboard exits to the Calendar carry the selected day", () => {
  it("no bare /calendar link survives", () => {
    expect(CODE).not.toMatch(/href="\/calendar"/);
    expect((CODE.match(/calendarHrefForDashboardDay\(/g) ?? []).length).toBe(2);
  });

  it("both build the href from the RESOLVED day, never the raw param", () => {
    expect(CODE).toMatch(
      /calendarHrefForDashboardDay\(\{\s*selectedDay: selectedDayLocal,\s*todayLocal,\s*\}\)/,
    );
    expect(CODE).toMatch(
      /calendarHrefForDashboardDay\(\{ selectedDay, todayLocal \}\)/,
    );
    expect(CODE).not.toMatch(/calendarHrefForDashboardDay\([^)]*sp\.day/);
  });

  it("ONE authority builds the URL — no hand-rolled second copy", () => {
    expect(CODE).not.toMatch(/`\/calendar\?day=\$\{/);
  });
});

describe("the heading prints each fact exactly once", () => {
  it("the sub-line is CONDITIONAL, not unconditional", () => {
    expect(CODE).toMatch(/\{daySubLabel\(selectedDayLocal, todayLocal\) && \(/);
    expect(CODE).not.toMatch(
      /<p className="text-sm text-neutral-600 dark:text-neutral-400">\s*\{formatSelectedDayLabel\(selectedDayLocal\)\}/,
    );
  });

  it("the page no longer imports the raw label formatter for the sub-line", () => {
    expect(CODE).toMatch(/daySubLabel/);
  });
});

describe("the day control is one group, stable across days", () => {
  it("all three segments render on EVERY day", () => {
    expect(CODE).not.toMatch(/\{!viewingToday && \(\s*<Link/);
    expect(CODE).toMatch(/\{viewingToday \? \(/);
    expect(CODE).toMatch(/aria-current="page"[\s\S]{0,120}data-testid="dashboard-today"/);
  });

  it("the segments share ONE bordered boundary", () => {
    expect(CODE).toMatch(/<nav aria-label="Change day" className=\{DAY_NAV_GROUP\}>/);
  });
});

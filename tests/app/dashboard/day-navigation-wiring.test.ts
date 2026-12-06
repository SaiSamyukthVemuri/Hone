import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPOSED_DASHBOARD } from "./helpers/composed-dashboard";

// The day-navigation ARITHMETIC is proved in tests/lib/dashboard. This file
// proves the PAGE is wired to it — and, more importantly, that off Today the
// page asks no history question at all.
//
// Source pins, because the Dashboard is an async server component with a dozen
// awaited loaders and the repo has no harness that renders it. Same idiom as
// operational-hierarchy.test.ts.

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
// PERF-01C: the secondary stack (To do, Birthdays, snapshot, setup cards) now
// renders from app/(app)/dashboard/secondary-stack.tsx behind a Suspense
// boundary, so the day's roster no longer waits on studio paperwork. These
// assertions are about what RENDERS and in what order, so they read the
// COMPOSED source (page with the child spliced in where it renders) rather
// than half the page. See tests/app/dashboard/helpers/composed-dashboard.ts.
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
    // No second reader of the raw param. A second, unvalidated read is how a
    // `2026-02-31` reaches the date helpers.
    expect((CODE.match(/sp\.day/g) ?? []).length).toBe(1);
  });

  it("actual-today is still its own value and is NOT redefined from the URL", () => {
    // The single most dangerous edit in this feature. `todayLocal` also drives
    // birthdays, the sterile-supply expiry horizon, the To-do supply labels and
    // the birthday "Today" badge — none of which may follow a day the
    // practitioner is merely LOOKING at.
    expect(CODE).toMatch(/const todayLocal = todayInTz\(studio\.timezone\)/);
    expect((CODE.match(/const todayLocal =/g) ?? []).length).toBe(1);
    expect(CODE).not.toMatch(/todayLocal = selectedDay/);
  });

  it("the surfaces anchored to ACTUAL today still read todayLocal", () => {
    expect(CODE).toMatch(/getClientBirthdaysForMonth\([^)]*todayLocal/s);
    expect(CODE).toMatch(/getExpiringSterileItems\(studio\.id, todayLocal\)/);
    expect(CODE).toMatch(/todayLocal,\s*\}\)/); // buildDashboardTodo
  });

  it("the 'am I on today' test compares against that ONE value", () => {
    // Not a fresh clock read: a render straddling local midnight would then
    // have the roster window and the history gate disagree.
    expect(CODE).toMatch(
      /const viewingToday = isViewingTodayFn\(selectedDayLocal, todayLocal\)/,
    );
    expect((CODE.match(/todayInTz\(/g) ?? []).length).toBe(1);
  });
});

describe("the roster window is the SELECTED day, and it is DST-correct", () => {
  it("both bounds come from local midnight — never start-plus-24h", () => {
    // A Toronto day is 23 or 25 hours twice a year. `start + 86_400_000` drops
    // a real appointment on the fall-back day.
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
    // This is the retired model: its only output channel is a boolean, so a
    // failed or truncated read is forced to render as an affirmative "New
    // client". It must never run off Today.
    //
    // PERF-01B moved the START of this read off the roster's critical path, so
    // the gate now sits on the CALL rather than on an inline `await`. That is
    // the same rule and a stricter reading of it: what matters was never where
    // the result is awaited, it is whether the query RUNS. Pinned two ways —
    // the gate itself, and the fact that there is exactly ONE call site for it
    // to gate, so no second ungated caller can appear elsewhere in the file.
    expect(CODE).toMatch(/viewingToday\s*\?\s*getBeforeTodayPreviews\(/);
    expect(CODE.match(/getBeforeTodayPreviews\(/g) ?? []).toHaveLength(1);
  });

  it("the APPOINTMENT-PREP loader now runs for the selected day", () => {
    // The opposite call from the Before-Today model, and for a structural
    // reason: this loader has no clock, is bounded by each appointment's own
    // `starts_at`, and reports a failed or truncated read as `unavailable`
    // rather than as an absence. That is what makes it safe on any day — and
    // it is what gives a practitioner something to prepare with.
    expect(CODE).not.toMatch(/const prepLoads = !viewingToday/);
    // PERF-01B: started before the linked-session chain, awaited where read.
    // The claim is that it runs UNGATED on any day, so it is pinned as the
    // absence of a day gate on its single call site rather than as an inline
    // `await` spelling.
    expect(CODE).toMatch(/loadLastChartedTreatmentsForClients\(\{/);
    expect(CODE.match(/loadLastChartedTreatmentsForClients\(/g) ?? []).toHaveLength(1);
    expect(CODE).not.toMatch(/viewingToday\s*\?\s*loadLastChartedTreatmentsForClients\(/);
    // Still one request PER APPOINTMENT, carrying its own boundary.
    expect(CODE).toMatch(/requestKey: a\.id/);
    expect(CODE).toMatch(/before: a\.starts_at/);
    expect(CODE).toMatch(/excludeAppointmentId: a\.id/);
  });

  it("the workflow INPUTS are empty off today, so no row can carry a history claim", () => {
    // `hasHistory` is a required field. The only way to build an item off
    // Today would be to invent one, so no item is built: every non-Today row
    // gets `workflow === null` and the preparation block — already guarded on
    // it — goes quiet on its own.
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
    // Clinical preparation evidence and relationship status are different
    // facts from different loaders. Tying the first to the second is what
    // emptied the future-day roster.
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
    // The reminder component renders the text once as a JSX child; its title only repeats it for accessibility.
    expect(readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8").match(/\{note\}<\/p>/g) ?? []).toHaveLength(1);
    expect(CODE).not.toMatch(/\{workflow\.remember\}/);
  });

  it("the page states NOTHING about history in the unasked direction either", () => {
    // Not "New client", and equally not "History unavailable": V1 did not ask,
    // and an unavailability notice would answer a question nobody posed.
    // Comment-stripped: the page documents this very rule in prose, so a raw
    // grep would be satisfied by the explanation rather than the code.
    expect(CODE).not.toMatch(/History unavailable/);
    expect(CODE).not.toMatch(/Returning client/);
  });

  it("the primary action is never handed a fabricated absence", () => {
    // The trap this replaces: a bare `hasHistory: workflow?.hasHistory ?? false`
    // handed straight to the resolver manufactures a "no history" answer off
    // Today and sends a ten-year client to the brand-new-client affordance.
    //
    // The page no longer calls the resolver at all — the wrapper is the
    // authority, and `hasHistory` survives ONLY inside the `asked: true` arm,
    // where an answer genuinely exists.
    expect(CODE).not.toMatch(/resolveNextAction\(\{/);
    expect(CODE).toMatch(/resolveDayNextAction\(\{/);
    // THE TWO-AUTHORITY MATRIX. Today carries two independent evidence
    // sources — the Before-Today workflow and the appointment-prep loader —
    // and they can disagree. The action must not contradict either:
    //
    //   workflow true                     -> history present
    //   workflow false + prep treatment   -> history present (the prep loader
    //                                        PROVED it; a boolean must not
    //                                        override proof)
    //   workflow false + prep unavailable -> NOT ASKED, neutral action
    //   workflow false + prep proved none -> history absent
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
    // Gated by CONSTRUCTION — the empty set is built when the briefing is not
    // on today, so no downstream reader can reintroduce the highlight.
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
    // HON-48 B1: and the Mine / Everyone choice, after the period.
    for (const u of uses) expect(u[0]).toMatch(/\bperiod,\s*who: whoParam,?\s*\}/);
    expect(CODE).not.toMatch(/href="\/dashboard\?day=/);
  });

  it("period links carry the DAY — they are not hardcoded back to /dashboard", () => {
    expect(SNAPSHOT_CODE).not.toMatch(/`\/dashboard\?period=\$\{/);
    expect(SNAPSHOT_CODE).toMatch(
      /href=\{dashboardDayHref\(\{ day: selectedDay, todayLocal, period: p\.key, who \}\)\}/,
    );
    expect(CODE).toMatch(
      /<PracticeSnapshot[\s\S]{0,300}?selectedDay=\{selectedDayLocal\}[\s\S]{0,120}?todayLocal=\{todayLocal\}/,
    );
  });

  it("the period pills decline Next's default scroll-to-top", () => {
    // DASH-SNAPSHOT-SCROLL-01. The Practice snapshot is the LAST section on the
    // Dashboard, so its reader is always scrolled down — and Next's App Router
    // resets `documentElement.scrollTop` on every forward <Link> navigation
    // unless the link declines it. The period changed correctly and threw the
    // practitioner to the top of the page, away from the numbers they had just
    // asked to re-cut.
    //
    // That the VIEWPORT actually stays put is proved in the browser
    // (e2e/dashboard-day-navigation.spec.ts, "the period filter updates IN
    // PLACE"). This pin is what stops the opt-out being dropped in an edit that
    // never runs a browser lane.
    // UI-01H-A: the period control is now a <PendingLink> so the tap is
    // acknowledged, but it is STILL one control and still a Link underneath —
    // PendingLink spreads `...rest` onto next/link, so `scroll={false}` reaches
    // the same place it always did. The opt-out is what this test guards, not
    // the element's name.
    expect((SNAPSHOT_CODE.match(/<PendingLink\b/g) ?? []).length).toBe(1);
    expect((SNAPSHOT_CODE.match(/<Link\b/g) ?? []).length).toBe(0);
    const periodLink = SNAPSHOT_CODE.slice(SNAPSHOT_CODE.indexOf("<PendingLink"));
    expect(periodLink).toMatch(/scroll=\{false\}/);
    // Still server-driven query navigation, and the href/aria contract is
    // unchanged: the same Link carries both.
    expect(periodLink).toMatch(/href=\{dashboardDayHref\(/);
    expect(periodLink).toMatch(/aria-current=\{metrics\.period === p\.key/);
  });

  it("the fix is the Link's own behaviour — not a client-side scroll shim", () => {
    // The tempting repairs all trade a server-rendered section for a client
    // one, and each of them hides the symptom somewhere the next reader cannot
    // see it: a manual scroll restore races the paint, a stored offset outlives
    // the navigation that justified it, and router.replace() drops the history
    // entry that makes Back work.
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
    // The indicator is role-gated; the consultation link goes directly to the client's treatment tab.
    expect(row).toMatch(/\{isOwner && <CardOnFilePill status=\{cardOnFile\} \/>\}/);
    expect(row).toContain("href: `/clients/${appt.client_id}?tab=treatment`");
    expect(readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8")).toMatch(/<PendingLink href=\{consultation\.href\} data-testid="today-consultation-notes"/);
    const historyStart = row.indexOf("{workflow && !workflow.unavailable && !workflow.hasHistory");
    const historyEnd = row.indexOf("</p>", historyStart);
    expect(row.indexOf("<CardOnFilePill")).toBeLessThan(historyStart);
    // practitioner feedback (26 Nov): it now sits in the ONE action row, which comes before the details block (and so the history line).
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
    // Two of them: the section header's "Book appointment" and the empty
    // state's "View calendar".
    expect(CODE).not.toMatch(/href="\/calendar"/);
    expect((CODE.match(/calendarHrefForDashboardDay\(/g) ?? []).length).toBe(2);
  });

  it("both build the href from the RESOLVED day, never the raw param", () => {
    expect(CODE).toMatch(
      /calendarHrefForDashboardDay\(\{\s*selectedDay: selectedDayLocal,\s*todayLocal,\s*\}\)/,
    );
    // The empty state receives the same two values as props.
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
    // The shipped defect: `dayHeading` falls through to the same function the
    // sub-line prints, so from two days out the page rendered
    // "Sunday, August 23" stacked over "Sunday, August 23".
    expect(CODE).toMatch(/\{daySubLabel\(selectedDayLocal, todayLocal\) && \(/);
    // The old unconditional call is gone.
    expect(CODE).not.toMatch(
      /<p className="text-sm text-neutral-600 dark:text-neutral-400">\s*\{formatSelectedDayLabel\(selectedDayLocal\)\}/,
    );
  });

  it("the page no longer imports the raw label formatter for the sub-line", () => {
    // One authority for "what goes under the heading": `daySubLabel`, which
    // returns null rather than repeating the heading.
    expect(CODE).toMatch(/daySubLabel/);
  });
});

describe("the day control is one group, stable across days", () => {
  it("all three segments render on EVERY day", () => {
    // The middle segment used to be omitted on today, which changed the
    // group's width and moved "Next →" out from under a repeating thumb.
    expect(CODE).not.toMatch(/\{!viewingToday && \(\s*<Link/);
    expect(CODE).toMatch(/\{viewingToday \? \(/);
    // Present-but-inert on today, and it says so to assistive tech.
    expect(CODE).toMatch(/aria-current="page"[\s\S]{0,120}data-testid="dashboard-today"/);
  });

  it("the segments share ONE bordered boundary", () => {
    expect(CODE).toMatch(/<nav aria-label="Change day" className=\{DAY_NAV_GROUP\}>/);
  });
});

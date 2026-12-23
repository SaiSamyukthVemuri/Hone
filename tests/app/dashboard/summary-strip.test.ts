import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DASHBOARD_WITH_ROWS, ROW_SRC } from "./helpers/dashboard-source";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never),
}));

const { SummaryStrip } = await import("@/app/(app)/dashboard/summary-strip");
const { computeTimeInsights, formatInsightHours, insightPeriod } = await import("@/lib/calendar/time-insights");

const ALL = { mode: "all" as const, ids: new Set<string>() };
const day = insightPeriod(new Date("2026-11-02T05:00:00Z"), new Date("2026-11-03T05:00:00Z"));

describe("summary strip (fidelity A)", () => {
  it("booked time is the calendar definition: cancelled excluded, only minutes inside the day", () => {
    const m = computeTimeInsights({
      appointments: [
        { id: "a", status: "scheduled", starts_at: "2026-11-02T15:00:00Z", ends_at: "2026-11-02T16:30:00Z", practitioner_id: null },
        { id: "b", status: "cancelled", starts_at: "2026-11-02T17:00:00Z", ends_at: "2026-11-02T19:00:00Z", practitioner_id: null },
        { id: "c", status: "completed", starts_at: "2026-11-02T20:00:00Z", ends_at: "2026-11-02T21:00:00Z", practitioner_id: null },
      ],
      period: day,
      selection: ALL,
    });
    expect(m).toEqual({ minutes: 150, count: 2 });
    expect(formatInsightHours(m.minutes)).toBe("2 h 30 min");
  });
});

describe("narrow phones (Codex P2 on #1308: 320px horizontal scroll)", () => {
  const strip = readFileSync("app/(app)/dashboard/summary-strip.tsx", "utf8");
  it("a long value can break and cells can shrink, so 'Unavailable' never widens the card", () => {
    expect(strip).toMatch(/const VALUE =[\s\S]*?min-w-0[\s\S]*?\[overflow-wrap:anywhere\]/);
    expect(strip).toMatch(/const CELL =[\s\S]*?min-w-0/);
  });
  it("renders the Unavailable value through the same wrapping value class", () => {
    const out = renderToStaticMarkup(
      createElement(SummaryStrip, { appointmentCount: 1, clientCount: 1, bookedTime: "Unavailable" }),
    );
    // two values and, since the 320px label fix, the two labels
    expect(out.match(/\[overflow-wrap:anywhere\]/g)).toHaveLength(4);
  });

});

describe("long client names never widen the row (T-1: 22px horizontal scroll at 390)", () => {
  const shell = readFileSync("app/(app)/dashboard/today-row.tsx", "utf8");
  it("the row, its closed part and the name can shrink and are capped at their parent, and the name wraps", () => {
    expect(shell).toMatch(/group\/visit [^"]*min-w-0 max-w-full/);
    expect(ROW_SRC).toMatch(/data-testid="today-row-summary" className="flex min-w-0 flex-wrap items-start gap-x-3/);
    expect(ROW_SRC).toMatch(/data-testid="today-row-body" className=\{cx\("relative isolate flex min-h-11 min-w-0 flex-wrap/);
    expect(ROW_SRC).toMatch(/min-w-11 max-w-full[^"]*", QUIET_ONCE_FINISHED\)\}\s*data-testid="today-row-client-name"\s*>\s*<span className="block \[overflow-wrap:anywhere\]">/);
  });
});

describe("an unbroken long name wraps inside Needs attention and the visit details (Photos re-measure at e254f146d)", () => {
  const panel = readFileSync("app/(app)/dashboard/needs-attention-panel.tsx", "utf8");
  it("the client-name link can shrink and breaks an unbroken name anywhere", () => {
    // break-words alone does not lower a flex item's min-content width (it did not at 320/390).
    expect(panel).toMatch(
      /className=\{cx\("min-w-0 max-w-full break-words font-medium[^"]*\[overflow-wrap:anywhere\]/,
    );
    expect(panel).toMatch(/data-attention-client=\{card\.clientId\}\s*data-attention-tier=\{card\.tier\}\s*className="min-w-0 /);
  });
});

describe("the overview's count of Needs attention comes from the model the panel shows", () => {
  const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
  it("the count and the panel share ONE computation of the visible model, and the heading carries no count", () => {
    expect(stack).toMatch(/const visibleMemo = new WeakMap/);
    expect(stack.match(/resolveVisibleNeeds\(/g)?.length).toBe(3);
    expect(stack).toMatch(/headingCount\(v\.shown\)/);
  });
  const resolved = (intakes: unknown) => ({
    attentionSources: Promise.resolve([intakes, 1, null, []]) as never,
    staffManaged: Promise.resolve(false),
    procedureActions: Promise.resolve({ detailGaps: [], recordsMissingDetails: 0, reviewedSessions: 0 }) as never,
    upcomingVisitClients: Promise.resolve(new Set<string>()) as never,
    followUpAssistant: Promise.resolve({ items: [], totalFound: 0 }) as never,
    expiringSupplies: Promise.resolve([]) as never,
    disinfectantNotices: Promise.resolve({ status: "ok" as const, alerts: [] }),
    isOwner: false,
    todayLocal: "2026-11-02",
    studioId: "studio-1",
    studioTimezone: "America/Toronto",
    unpaidAll: false,
    unpaidHrefs: { all: "?unpaid=all", recent: "?" },
    practitionerId: null,
  });
  it("an unavailable intake-review check is not known, never 0 (Codex P2)", async () => {
    const { loadAttentionCount } = await import("@/app/(app)/dashboard/secondary-stack");
    expect(await loadAttentionCount(resolved("unavailable"))).toBeNull();
    expect(await loadAttentionCount(resolved([]))).toEqual({ clients: 0, items: 0 });
  });
});

describe("booked time counts a midnight-crossing visit (Codex P2)", () => {
  const page = DASHBOARD_WITH_ROWS;
  const day = { startUtc: new Date("2026-11-02T00:00:00Z"), endUtc: new Date("2026-11-03T00:00:00Z") };
  const appt = (id: string, status: string, starts_at: string, ends_at: string) => ({ id, status, starts_at, ends_at, practitioner_id: null });
  it("a 23:30-00:30 visit from the day before adds its 30 minutes inside the day; it is clipped, not counted whole", () => {
    const inDay = appt("a", "confirmed", "2026-11-02T10:00:00Z", "2026-11-02T11:00:00Z");
    const crosser = appt("b", "confirmed", "2026-11-01T23:30:00Z", "2026-11-02T00:30:00Z");
    const run = (rows: ReturnType<typeof appt>[]) =>
      computeTimeInsights({ appointments: rows, period: insightPeriod(day.startUtc, day.endUtc), selection: { mode: "all", ids: new Set() } }).minutes;
    expect(run([inDay])).toBe(60);
    expect(run([inDay, crosser])).toBe(90);
  });
  it("the dashboard reads the boundary rows through the calendar's own function, for booked time only", () => {
    expect(page).toMatch(/getBoundaryCrossingAppointments\(studio\.id, startUtc\)/);
    // HON-48 B1: the roster rows carry their practitioner so the scope's selection applies to both sets.
    expect(page).toMatch(/\.\.\.visibleAppointments\.map\(\(a\) => \(\{ \.\.\.a, practitioner_id: a\.practitioner\?\.id \?\? null \}\)\),\s*\.\.\.boundaryCrossers,\s*\]\.map/);
    // the roster, the appointment count and the client count never see them
    expect(page).toMatch(/appointmentCount=\{visibleAppointments\.length\}/);
    expect(page).toMatch(/new Set\(visibleAppointments\.map\(\(a\) => a\.client_id\)\)/);
    expect((page.match(/boundaryCrossers/g) ?? []).length).toBe(3);
  });
  it("belongs to the overview and to another day, so today and a closed overview never read for it", () => {
    expect(page).toMatch(/daySummary=\{!viewingToday && \(\s*<OverviewPart part="day">\s*<SummaryStrip\b/);
    expect(page.match(/<SummaryStrip\b/g)).toHaveLength(1);
    expect(page).toMatch(/const boundaryRowsPromise = viewingToday \|\| !overviewOpen\s*\? null\s*: timed\("dashboard\.boundary"/);
  });
  it("a failed boundary read says Unavailable, never an undercount", () => {
    expect(page).toMatch(/boundaryCrossers === null\s*\?\s*"Unavailable"/);
    expect(page).toMatch(/getBoundaryCrossingAppointments\(studio\.id, startUtc\)\)?\.catch\(\s*\(\) => null/);
  });
});

describe("panel headers share one top edge (fidelity B)", () => {
  const page = DASHBOARD_WITH_ROWS;
  const heading = readFileSync("app/(app)/dashboard/today-controls.tsx", "utf8");
  const today = readFileSync("app/(app)/dashboard/today-section.tsx", "utf8");
  it("both column header rows have the same minimum height; the Needs attention header is its title alone", () => {
    expect(page).toMatch(/<div className="flex min-h-\[44px\] flex-none[^"]*panel:border-b panel:border-line panel:py-2">\s*<h2 id="needs-attention-heading"/);
    expect(heading).toMatch(/data-testid="today-heading" className="[^"]*panel:min-h-\[44px\] panel:flex-none[^"]*panel:border-b panel:border-line[^"]*panel:py-2"/);
    expect(page).toMatch(/<h2 id="needs-attention-heading"[\s\S]{0,200}<\/h2>\s*<\/div>\s*<PanelScroller/);
  });
  it("the day buttons stand after a title that takes all the room left, so they stay under the pointer from day to day", () => {
    expect(heading).toMatch(/className="grid min-w-0 flex-1 basis-20 items-center">\s*<div className="[^"]*">\s*\{title\}\s*[\s\S]*?<\/div>\s*\{dayNavigation\}/);
  });
  it("both panels take their height from one rule and scroll their own list under the header", () => {
    expect(page).toMatch(/<section id="needs-attention"[^>]*PANEL_HEIGHT/);
    expect(today).toMatch(/<section id="appointments"[^>]*PANEL_HEIGHT/);
    expect(page).toMatch(/<\/div>\s*<PanelScroller testId="needs-attention-scroll"/);
    expect(heading).toMatch(/<PanelScroller testId=\{TODAY_LIST_ID\}/);
    const rule = readFileSync("app/(app)/dashboard/panel-height.ts", "utf8");
    expect(rule).toContain('"panel:max-h-[clamp(550px,calc(100dvh-12rem),700px)]"');
  });
});

describe("Practice snapshot is one integrated card (fidelity E)", () => {
  const snap = readFileSync("app/(app)/dashboard/practice-snapshot.tsx", "utf8");
  const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
  it("header with the segmented period control top-right, the appointments card full width, capacity row inside", () => {
    expect(snap).toMatch(/justify-between[\s\S]{0,200}<h2 className="text-lg font-medium">Practice snapshot<\/h2>[\s\S]{0,200}role="group"/);
    expect(snap).not.toMatch(/lg:grid-cols-3/);
    expect(snap).toMatch(/\{children\}/);
    expect(stack).toMatch(/<PracticeSnapshot[\s\S]{0,400}\{capacityLink\}[\s\S]{0,40}<\/PracticeSnapshot>/);
  });
  it("stays owner-only and keeps the existing metric definitions (no new read or card)", () => {
    expect(DASHBOARD_WITH_ROWS).toMatch(/<OverviewPart part="more"[^>]*>\s*\{!isOwner \? birthdaysCard : /);
    expect(stack).toMatch(/\{practiceMetrics && \(\s*<PracticeSnapshot/);
    expect(stack).toMatch(/\{!practiceMetrics && capacityLink\}/);
  });
});

describe("Under the panels: Practice snapshot first, then birthdays (owner, 22 Dec 2026)", () => {
  const page = DASHBOARD_WITH_ROWS;
  const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
  it("the header spans both columns, the work of the day comes first, and birthdays follow the snapshot", () => {
    expect(page).toMatch(/lg:order-first lg:col-span-2/);
    const below = stack.slice(stack.indexOf("export async function SecondaryStack("));
    expect(below.indexOf("<PracticeSnapshot")).toBeGreaterThan(-1);
    expect(below.indexOf("<PracticeSnapshot")).toBeLessThan(below.indexOf("{birthdays}"));
    expect(below.indexOf("{birthdays}")).toBeLessThan(below.indexOf('data-testid="dashboard-lower-row"'));
    const grid = page.indexOf("lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]");
    expect(grid).toBeGreaterThan(-1);
    const greeting = page.indexOf("<DashboardGreeting");
    const appts = page.indexOf("<TodaySection");
    const needs = page.indexOf('id="needs-attention-heading"');
    const birthdays = page.indexOf("birthdays={birthdaysCard}");
    expect(grid).toBeLessThan(greeting);
    expect(greeting).toBeLessThan(appts);
    expect(appts).toBeLessThan(needs);
    expect(needs).toBeLessThan(birthdays);
  });
  it("onboarding still precedes Today and spans both columns", () => {
    expect(page).toMatch(/lg:col-span-2[\s\S]{0,80}<OnboardingSurface/);
  });
});

describe("compact appointment rows (fidelity C)", () => {
  const page = DASHBOARD_WITH_ROWS;
  const row = page.slice(page.indexOf("function AppointmentRow("), page.indexOf("function AppointmentStatusPill("));
  const body = row.slice(row.indexOf('data-testid="today-row-body"'), row.indexOf("</PendingContainerLink>"));
  const details = row.slice(row.indexOf('<RowDisclosure controlled testId="today-row-details"'));

  // Read-only safety lines are inside the compact row. Editable pins use the same list outside it.
  const safety = readFileSync("app/(app)/dashboard/row-safety-lines.tsx", "utf8");
  it("the collapsed row keeps time+end, name, service, practitioner, status, pinned note and allergy flag", () => {
    for (const marker of ["today-row-end-time", "clientLabel", "serviceName", "performerName", "AppointmentStatusPill", "allergies={appt.client?.allergies ?? null}", "<RowSafetyLines"]) {
      expect(body).toContain(marker);
    }
    expect(safety).toContain("Pinned");
    expect(details.length).toBeGreaterThan(100);
  });
  it("Insurance D-1: the closed row also shows the caution line (full, wrapped) and the intake pill; the next-visit note is readable", () => {
    // Whatever is missing stays on the closed row. "Intake reviewed" needs nothing, so it is said in the opened row.
    expect(body).toContain('{intakeStatus !== "reviewed" && <IntakePill');
    expect(details).toContain('{intakeStatus === "reviewed" && <IntakePill');
    expect(row.match(/<IntakePill/g)).toHaveLength(2);
    expect(body).toContain("{prepSummary.remember && <NoteForTodayMark />}");
    expect(safety).toMatch(/data-testid="today-row-caution"[\s\S]{0,200}whitespace-pre-wrap break-words/);
    expect(safety).toContain("Caution: {caution}");
    expect(details).not.toContain("Caution:");
    expect(details.match(/<NextSessionReminder/g)).toHaveLength(1);
    for (const m of ["{prepSummary.remember && <NextSessionReminder", "missing-record-chip", "<DashboardTreatmentMemory"]) expect(details).toContain(m);
  });
  it("Insurance E-1: a failed Before-Today read says so ON the compact row, never as a silently absent caution", () => {
    // Either failed read is enough: a second read that worked must not hide the first one's failure.
    expect(page).toMatch(/const recordsUnavailable = \(\{ workflow, prepSummary \}: AppointmentRowProps\) => \(workflow\?\.unavailable \?\? false\) \|\| prepSummary\.unavailable;/);
    expect(safety).toMatch(/\{unavailable && \(\s*<span data-testid="today-row-unavailable"[\s\S]{0,160}\{CLINICAL_UNAVAILABLE_HEADLINE\}/);
    // the marker sits before the caution line and is not gated on history or caution
    expect(safety.indexOf("today-row-unavailable")).toBeLessThan(safety.indexOf("today-row-caution"));
    expect(body).toContain("unavailable={recordsUnavailable(row)}");
    expect(details).not.toContain("today-row-unavailable");
    // the caution line itself still refuses to render off a failed read
    expect(page).toMatch(/const readableHistory = \(\{ workflow \}: AppointmentRowProps\) => \(workflow && !workflow\.unavailable && workflow\.hasHistory \? workflow : null\);/);
    expect(row).toContain("const history = readableHistory(row);");
    expect(body).toContain("caution={history?.caution ?? null}");
    expect(body).toContain("moreCautions={history?.cautions.slice(1)}");
  });
  it("memory and each secondary action are accessible outside the profile link", () => {
    for (const marker of ["<DashboardTreatmentMemory", "<TodayPortalLinkButton", "<NextSessionReminder"]) {
      expect(details, marker).toContain(marker);
      expect(body, marker).not.toContain(marker);
    }
    // Owner, 22 Dec 2026: the closed row offers Chart and the step that is due, the opened row every other link. All of them are
    // outside the profile link.
    const due = row.slice(row.indexOf("<VisitActionRow"), row.indexOf('testId="today-row-details"'));
    for (const marker of ["checkout={checkout && <OnceStarted otherwise={checkoutWaits}>", "chartHref={chartsInRow ? chartHref : null}", "finishVisit=", "<RowToggle"]) {
      expect(due, marker).toContain(marker);
      expect(body, marker).not.toContain(marker);
      expect(details, marker).not.toContain(marker);
    }
    for (const marker of ["<VisitLinks", "chartHref={chartsInRow ? null : chartHref}", "rebookHref=", "clientHref=", "nextAction=", "consultation=", "intake="]) {
      expect(details, marker).toContain(marker);
      expect(due, marker).not.toContain(marker);
      expect(body, marker).not.toContain(marker);
    }
    expect(row.match(/<AppointmentCheckoutCell/g)).toHaveLength(1);
    const parts = readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8") + readFileSync("app/(app)/dashboard/today-row.tsx", "utf8");
    for (const id of ["today-rebook", "today-chart", "today-next-action", "today-consultation-notes", "today-review-intake"]) expect(parts, id).toContain(id);
  });
  it("the details are a sibling of the row-body link: nothing interactive or folded away inside the anchor", () => {
    expect(row.indexOf("</PendingContainerLink>")).toBeLessThan(row.indexOf('testId="today-row-details"'));
    expect(body).not.toMatch(/<details|<summary|<RowDisclosure|<RowToggle/);
    const link = body.slice(body.indexOf("<PendingContainerLink"));
    expect(link).not.toMatch(/<button|onClick|<PendingLink/);
  });
});

describe("lower row: Charting and the booking card, moved not duplicated (fidelity F)", () => {
  const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
  const snap = readFileSync("app/(app)/dashboard/practice-snapshot.tsx", "utf8");
  const row = stack.slice(stack.indexOf('data-testid="dashboard-lower-row"'));
  it("the lower row of the overview holds the owner's Charted within 24h card; the booking cards stay outside it", () => {
    expect(row).toMatch(/<ChartedWithin24hCard metrics=\{practiceMetrics\}/);
    expect(row).not.toMatch(/<SetupStateNotice|<BookingSetupCard/);
  });
  it("each appears exactly once on the page (no duplicate)", () => {
    expect(stack.match(/<ChartedWithin24hCard/g)).toHaveLength(1);
    for (const marker of ["<SetupStateNotice", "<BookingSetupCard"]) expect(stack.split(marker), marker).toHaveLength(2);
    expect(snap).not.toMatch(/<Card title="Charted within 24h">[\s\S]*<Card title="Charted within 24h">/);
    // the snapshot grid no longer renders it; only the exported card does
    expect((snap.match(/title="Charted within 24h"/g) ?? []).length).toBe(1);
    expect(snap.indexOf('title="Charted within 24h"')).toBeGreaterThan(snap.indexOf("export function ChartedWithin24hCard"));
  });
  it("the studio-wide charting card is for owners only", () => {
    expect(row).toMatch(/\{practiceMetrics && <ChartedWithin24hCard/);
    expect(DASHBOARD_WITH_ROWS.match(/<SecondaryStack\s/g)).toHaveLength(1);
    expect(DASHBOARD_WITH_ROWS).toMatch(/\{!isOwner \? birthdaysCard : [\s\S]{0,260}<SecondaryStack\s/);
  });
  it("a practitioner's own charting figure is shown once, in the tiles, and is read only for them", () => {
    const page = DASHBOARD_WITH_ROWS;
    expect(page).toMatch(/isOwner \|\| !overviewOpen\s*\?\s*null\s*:\s*(timed\("dashboard\.personal-charting", \(\) => )?getPersonalChartedWithin24h\(/);
    expect(page.match(/personalChartingPromise/g)).toHaveLength(2);
    expect(page).toMatch(/<PractitionerTiles [^\n]*charting=\{personalChartingPromise\}/);
    expect(stack).not.toMatch(/personalCharting|Your charting/);
  });
  it("everything below the tiles, Today, Needs attention and birthdays is the owner's, so a practitioner waits for no empty placeholder", () => {
    const page = DASHBOARD_WITH_ROWS;
    expect(page).toMatch(/\{!isOwner \? birthdaysCard : !overviewOpen \? <SecondaryStackSkeleton \/> : \(\s*<Suspense[^>]*fallback=\{<SecondaryStackSkeleton \/>\}\s*>\s*<SecondaryStack\s[\s\S]*?<\/Suspense>\s*\)\}/);
  });
});

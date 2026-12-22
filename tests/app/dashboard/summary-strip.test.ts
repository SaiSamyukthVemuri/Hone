import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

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
  const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
  it("the row, the row-body link and the name can shrink and are capped at their parent", () => {
    expect(page).toMatch(/min-w-0 max-w-full flex flex-wrap items-start gap-x-3/);
    // The li is a block in the list and the link already carries min-w-0 as a flex item of the row.
    expect(page).toMatch(/flex min-w-0 basis-full gap-3"/);
    expect(page).toMatch(/min-w-11 max-w-full truncate/);
  });
});

describe("an unbroken long name wraps inside Needs attention and the visit details (Photos re-measure at e254f146d)", () => {
  const panel = readFileSync("app/(app)/dashboard/needs-attention-panel.tsx", "utf8");
  it("the client-name link can shrink and breaks an unbroken name anywhere", () => {
    // break-words alone does not lower a flex item's min-content width (it did not at 320/390).
    expect(panel).toMatch(
      /className="min-w-0 max-w-full break-words font-medium[^"]*\[overflow-wrap:anywhere\]/,
    );
    expect(panel).toMatch(/data-attention-client=\{card\.clientId\}\s*data-attention-tier=\{card\.tier\}\s*className="flex min-w-0 flex-col/);
  });
});

describe("Needs attention shows ONE count, in its heading, from the model the owner sees", () => {
  const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
  it("the heading count and the panel share ONE computation of the visible model", () => {
    expect(stack).toMatch(/const visibleMemo = new WeakMap/);
    expect(stack.match(/resolveVisibleNeeds\(/g)?.length).toBeGreaterThanOrEqual(3);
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
  const render = async (el: { props: unknown }) => {
    const child = (el.props as { children: { type: (p: unknown) => Promise<unknown>; props: unknown } }).children;
    return renderToStaticMarkup((await child.type(child.props)) as never);
  };
  it("an unavailable intake-review check is Unavailable, never 0 (Codex P2)", async () => {
    const { NeedsAttentionHeadingCount } = await import("@/app/(app)/dashboard/secondary-stack");
    const out = await render(NeedsAttentionHeadingCount(resolved("unavailable")) as never);
    expect(out).toContain("Unavailable");
    expect(out).not.toContain("0 clients");
  });
});

describe("booked time counts a midnight-crossing visit (Codex P2)", () => {
  const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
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
  it("shows only when another day is selected, because the tiles already say today's figures, and today never reads for it", () => {
    expect(page).toMatch(/\{!viewingToday && <SummaryStrip\b/);
    expect(page.match(/<SummaryStrip\b/g)).toHaveLength(1);
    expect(page).toMatch(/const boundaryRowsPromise = viewingToday\s*\? null\s*: timed\("dashboard\.boundary"/);
  });
  it("a failed boundary read says Unavailable, never an undercount", () => {
    expect(page).toMatch(/boundaryCrossers === null\s*\?\s*"Unavailable"/);
    expect(page).toMatch(/getBoundaryCrossingAppointments\(studio\.id, startUtc\)\)?\.catch\(\s*\(\) => null/);
  });
});

describe("panel headers share one top edge (fidelity B)", () => {
  const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
  it("both column header rows have the same minimum height; the Needs attention header carries the one count", () => {
    expect((page.match(/<div className="flex min-h-\[44px\]/g) ?? []).length).toBe(2);
    expect(page).toMatch(/<h2 id="needs-attention-heading"[\s\S]{0,200}<\/h2>\s*<NeedsAttentionHeadingCount/);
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
    expect(stack).toMatch(/\{isOwner && practiceMetrics && \(\s*<PracticeSnapshot/);
    expect(stack).toMatch(/\{isOwner && !practiceMetrics && capacityLink\}/);
  });
});

describe("Birthdays: full-width desktop strip (fidelity G)", () => {
  const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
  const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
  it("the desktop strip follows the header and spans both columns; phones keep operational work first", () => {
    expect(page).toMatch(/lg:order-first lg:col-span-2/);
    expect(stack).toMatch(/lg:-order-1 lg:col-span-2/);
    const grid = page.indexOf("lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]");
    expect(grid).toBeGreaterThan(-1);
    const greeting = page.indexOf("<DashboardGreeting");
    const appts = page.indexOf('aria-label="Appointments"');
    const needs = page.indexOf('id="needs-attention-heading"');
    const birthdays = page.indexOf("<DashboardBirthdays");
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
  const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
  const row = page.slice(page.indexOf("function AppointmentRow("), page.indexOf("function AppointmentStatusPill("));
  const body = row.slice(row.indexOf('data-testid="today-row-body"'), row.indexOf("</PendingContainerLink>"));
  const details = row.slice(row.indexOf('<div data-testid="today-row-details"'));

  // Read-only safety lines are inside the compact row. Editable pins use the same list outside it.
  const safety = readFileSync("app/(app)/dashboard/row-safety-lines.tsx", "utf8");
  it("the collapsed row keeps time+end, name, service, practitioner, status, pinned note and allergy flag", () => {
    for (const marker of ["today-row-end-time", "clientLabel", "serviceName", "performerName", "AppointmentStatusPill", "Allergies", "<RowSafetyLines"]) {
      expect(body).toContain(marker);
    }
    expect(safety).toContain("Pinned");
    expect(details.length).toBeGreaterThan(100);
  });
  it("Insurance D-1: the closed row also shows the caution line (full, wrapped) and the intake pill; the next-visit note is readable", () => {
    expect(body).toContain("<IntakePill");
    expect(details).not.toContain("<IntakePill");
    expect(safety).toMatch(/data-testid="today-row-caution"[\s\S]{0,200}whitespace-pre-wrap break-words/);
    expect(safety).toContain("Caution: {caution}");
    expect(details).not.toContain("Caution:");
    expect(details.match(/<NextSessionReminder/g)).toHaveLength(1);
    for (const m of ["{prepSummary.remember && <NextSessionReminder", "missing-record-chip", "<DashboardTreatmentMemory"]) expect(details).toContain(m);
  });
  it("Insurance E-1: a failed Before-Today read says so ON the compact row, never as a silently absent caution", () => {
    expect(body).toMatch(/unavailable=\{workflow \? workflow\.unavailable : prepSummary\.unavailable\}/);
    expect(safety).toMatch(/\{unavailable && \(\s*<span data-testid="today-row-unavailable"[\s\S]{0,160}\{CLINICAL_UNAVAILABLE_HEADLINE\}/);
    // the marker sits before the caution line and is not gated on history or caution
    expect(safety.indexOf("today-row-unavailable")).toBeLessThan(safety.indexOf("today-row-caution"));
    expect(body).toContain("unavailable={workflow ? workflow.unavailable : prepSummary.unavailable}");
    expect(details).not.toContain("today-row-unavailable");
    // the caution line itself still refuses to render off a failed read
    expect(body).toMatch(/caution=\{workflow && !workflow\.unavailable && workflow\.hasHistory \? workflow\.caution : null\}/);
  });
  it("memory and each secondary action are accessible outside the profile link", () => {
    for (const marker of ["<DashboardTreatmentMemory", "<TodayPortalLinkButton", "<NextSessionReminder"]) {
      expect(details, marker).toContain(marker);
      expect(body, marker).not.toContain(marker);
    }
    // practitioner feedback (26 Nov): every action lives in the ONE action row, which is also outside the profile link.
    const actions = row.slice(row.indexOf("<VisitActionRow"), row.indexOf('data-testid="today-row-details"'));
    for (const marker of ["<AppointmentCheckoutCell", "rebookHref=", "chartHref=", "nextAction=", "consultation=", "intake="]) {
      expect(actions, marker).toContain(marker);
      expect(body, marker).not.toContain(marker);
      expect(details, marker).not.toContain(marker);
    }
    const parts = readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8");
    for (const id of ["today-rebook", "today-chart", "today-next-action", "today-consultation-notes", "today-review-intake"]) expect(parts, id).toContain(id);
  });
  it("the details are a sibling of the row-body link (nothing interactive inside the anchor) and no native details element", () => {
    expect(row.indexOf("</PendingContainerLink>")).toBeLessThan(row.indexOf('data-testid="today-row-details"'));
    expect(row).not.toMatch(/<details\b/);
    // the `open` ATTRIBUTE, not the open: class variant that places an expanded disclosure below the row
    expect(row).not.toMatch(/<details(?:\s[^>]*)?\sopen(?:[\s=>])/);
    expect(body).not.toMatch(/<details|<summary/);
  });
});

describe("lower row: Charting and the booking card, moved not duplicated (fidelity F)", () => {
  const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
  const snap = readFileSync("app/(app)/dashboard/practice-snapshot.tsx", "utf8");
  const row = stack.slice(stack.indexOf('data-testid="dashboard-lower-row"'));
  it("one lower row holds the owner's Charted within 24h card and the booking cards", () => {
    expect(row).toMatch(/<ChartedWithin24hCard metrics=\{practiceMetrics\}/);
    expect(row).toMatch(/<SetupStateNotice state=\{setupCard\}/);
    expect(row).toMatch(/<BookingSetupCard readiness=\{readiness\}/);
  });
  it("each appears exactly once on the page (no duplicate)", () => {
    for (const marker of ["<ChartedWithin24hCard", "<SetupStateNotice", "<BookingSetupCard"]) {
      expect((stack.match(new RegExp(marker, "g")) ?? []).length, marker).toBe(1);
    }
    expect(snap).not.toMatch(/<Card title="Charted within 24h">[\s\S]*<Card title="Charted within 24h">/);
    // the snapshot grid no longer renders it; only the exported card does
    expect((snap.match(/title="Charted within 24h"/g) ?? []).length).toBe(1);
    expect(snap.indexOf('title="Charted within 24h"')).toBeGreaterThan(snap.indexOf("export function ChartedWithin24hCard"));
  });
  it("the studio-wide charting card is for owners only", () => {
    expect(row).toMatch(/\{isOwner && practiceMetrics && <ChartedWithin24hCard/);
  });
  it("a practitioner's own charting figure is shown once, in the tiles, and is read only for them", () => {
    const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
    expect(page).toMatch(/isOwner\s*\?\s*Promise\.resolve\(null\)\s*:\s*(timed\("dashboard\.personal-charting", \(\) => )?getPersonalChartedWithin24h\(/);
    expect(page.match(/personalChartingPromise/g)).toHaveLength(2);
    expect(page).toMatch(/<PractitionerTiles [^\n]*charting=\{personalChartingPromise\}/);
    expect(stack).not.toMatch(/personalCharting|Your charting/);
  });
  it("everything below the tiles, Today, Needs attention and birthdays is the owner's, so a practitioner waits for no empty placeholder", () => {
    const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
    expect(page).toMatch(/\{isOwner && \(\s*<Suspense[^>]*fallback=\{<SecondaryStackSkeleton \/>\}\s*>\s*<SecondaryStack\b/);
  });
});

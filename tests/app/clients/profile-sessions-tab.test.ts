import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildLastSessionSummary } from "@/lib/sessions/clinical-summary";
import type { ClientAppointmentTimelineRow, SessionWithEntries } from "@/lib/supabase/queries";

vi.mock("server-only", () => ({}));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", { href: rest.href, className: rest.className }, children as never),
}));

const { SessionsTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/SessionsTab");
const { planSessionTimeline, timelineCoveredByRecent } = await import("@/app/(app)/clients/[id]/_profile/tabs/session-timeline-data");
type Props = Parameters<typeof SessionsTab>[0];

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const iso = (offsetDays: number) => new Date(now + offsetDays * DAY).toISOString();
const paymentId = "10000000-0000-4000-8000-000000000001";
const chartId = "10000000-0000-4000-8000-000000000002";
const row = (id: string, offsetDays: number, extra: Partial<ClientAppointmentTimelineRow> = {}) => ({
  id, starts_at: iso(offsetDays), ends_at: new Date(Date.parse(iso(offsetDays)) + 30 * 60_000).toISOString(),
  status: "confirmed", service_name: "Maintenance visit", service_modality: "electrolysis",
  linked_session: null, cancelled_at: null, cancellation_reason: null, postcare_email_sent_at: null,
  postcare_email_send_attempts: 0, service_id: null, ...extra,
}) as ClientAppointmentTimelineRow;
const session = (id: string, offsetDays: number, extra: Partial<SessionWithEntries> = {}) => ({
  id, started_at: iso(offsetDays), ended_at: null, modality: "electrolysis", price_paid_cents: null,
  appointment_id: null, record_origin: "native", record_status: "finalized", practitioner_id: "recorder",
  performed_by_practitioner_id: "performer", electrolysis_entries: [], laser_entries: [], ...extra,
}) as SessionWithEntries;
const chart = session(chartId, -2, { appointment_id: "a-charted" });
const legacy = session("w1", -1, {
  record_origin: "legacy", legacy_classification: "ambiguous", price_paid_cents: 9500,
  laser_entries: [{ id: "test", zone: "Chin", equipment_params: { fluence: "7 J/cm²" }, observation_notes: "Skin calm" }] as never,
  modality: "laser",
});
const draft = session("w2", -0.5, { record_status: "draft" });
const appointments = [
  row("a-up", 3),
  row("a-needs", -3),
  row("a-cx", -10, { status: "cancelled", cancellation_reason: "Synthetic reason" }),
  row("a-charted", -2, { service_name: "Charted treatment", linked_session: { id: chart.id, started_at: chart.started_at, modality: chart.modality } }),
];
const base: Props = {
  clientId: "c1", timeZone: "UTC", timeFormat: "24h", isOwner: true,
  formatPrice: (cents) => `$${(cents / 100).toFixed(2)}`,
  treatmentTime: {
    clientId: "c1", totals: { totalMinutes: 99, sessionCount: 15, lastSessionAt: iso(0) },
    breakdown: [{ area: "Chin", minutes: 70, percentage: 71 }, { area: "Upper lip", minutes: 29, percentage: 29 }],
    goal: null, upsertGoalAction: async () => ({ ok: true as const }),
  } as never,
  clinicalHistoryUnavailable: false,
  preClientWatchPlan: null,
  timeline: planSessionTimeline([chart, draft, legacy], appointments, now, undefined),
  blocksBySession: new Map([[chartId, [{
    id: "block-1", sort_order: 0, block_name: "Jawline", primary_area: null, side: null,
    custom_area_detail: null, mode: null, apilus_modality: null, energy_level: null, minutes_performed: 25,
    probe_label: "Probe 3", tolerance_rating: null, reaction_type: null, reaction_notes: "Mild redness",
    caution_for_next_session: false, caution_note: null,
  }]]]),
  machineSetups: new Map([["block-1", { machine: "Apilus xCell Pur", readings: [{ label: "EL", value: "30" }] }]]),
  attributionRoster: [
    { id: "performer", display_name: "Synthetic Performer", email: "performer@example.test" },
    { id: "recorder", display_name: "Synthetic Recorder", email: "recorder@example.test" },
  ] as never,
  attachments: { photos: new Map([[chartId, 2]]), payments: {
    cards: new Map([[chartId, [{ id: paymentId, receiptId: paymentId, label: "Original card payment", amount: { cents: 10000, currency: "usd" } }]]]),
    visits: new Map([["a-charted", [{ id: "cash", receiptId: null, label: "Studio-recorded cash", amount: { cents: 2500, currency: "usd" } }]]]),
  } },
};
const html = (over: Partial<Props> = {}) => renderToStaticMarkup(createElement(SessionsTab, { ...base, ...over }));

describe("client treatment timeline", () => {
  it("uses the full width and preserves treatment time, chronological charts and appointment audit access", () => {
    const markup = html();
    const root = markup.match(/data-testid="profile-sessions-tab" class="([^"]+)"/)?.[1];
    expect(root).toContain("w-full");
    expect(root).not.toMatch(/max-w-|mx-auto/);
    expect(markup).not.toContain("<aside");
    const markers = ["treatment-time-card", "sessions-treatment-timeline", "client-appointment-timeline"];
    const positions = markers.map((id) => markup.indexOf(`data-testid="${id}"`));
    expect(positions[0]).toBeGreaterThan(-1);
    expect(positions[1]).toBeGreaterThan(positions[0]!);
    expect(positions[2]).toBeGreaterThan(positions[1]!);
    expect(markup).toContain("Reason: Synthetic reason");
    expect(markup).toContain('data-testid="appointment-group-upcoming"');
    expect(markup.match(/data-testid="session-timeline-row"/g)).toHaveLength(4);
    expect(markup.indexOf("Resume chart")).toBeLessThan(markup.indexOf("Charted treatment"));
    expect(markup.indexOf("Charted treatment")).toBeLessThan(markup.indexOf("Needs charting"));
    expect(markup).toContain('/clients/c1/sessions/new?appointment_id=a-needs');
    expect(markup.match(/Charted treatment/g)).toHaveLength(1);
  });

  it("keeps treatment time totals and unbroken per-area durations", () => {
    const markup = html();
    expect(markup).toMatch(/text-\[25px\][^>]*>1h 39m</);
    expect(markup).toContain("Across 15");
    const times = [...markup.matchAll(/<span class="([^"]*tabular-nums text-fg)">(\d+h )?\d+m<\/span>/g)].map((match) => match[1]!);
    expect(times).toHaveLength(2);
    for (const cls of times) expect(cls.split(" ")).toContain("whitespace-nowrap");
  });

  it("keeps the timeline links compact for a fine pointer and tappable on touch", () => {
    const links = [...html().matchAll(/<a [^>]*class="([^"]*)"[^>]*>(Open appointment|Open chart|Resume chart|Chart session|View receipt|2 photos)<\/a>/g)];
    expect(new Set(links.map((link) => link[2]))).toEqual(new Set(["Open appointment", "Open chart", "Resume chart", "Chart session", "View receipt", "2 photos"]));
    for (const [, classes, label] of links) {
      expect(classes?.split(" "), label).toEqual(expect.arrayContaining(["min-h-[44px]", "pointer-fine:min-h-8", "focus-visible:ring-2"]));
    }
  });

  it("renders stored clinical facts and keeps historical entry drill-down available", () => {
    const markup = html();
    for (const value of [
      "Treatment areas", "Jawline", "Apilus xCell Pur", "EL 30", "Mild redness", "25m", "Synthetic Performer",
      "Recorded by Synthetic Recorder", "Finalized", "Legacy record · Completion unverified", "Fluence 7 J/cm²", "Skin calm", "Recorded entries (1)",
    ]) expect(markup).toContain(value);
    expect(markup).toContain(`href="/clients/c1/sessions/${chartId}"`);
    expect(markup).toContain(`href="/clients/c1?tab=photos&amp;photo_session=${chartId}"`);
    expect(markup).toContain("2 photos");
  });

  it("keeps payment amounts, evidence and links owner-only, even with owner data accidentally supplied", () => {
    const ownerMarkup = html();
    expect(ownerMarkup).toContain("Original card payment");
    expect(ownerMarkup).toContain("$100.00 USD");
    expect(ownerMarkup).toContain("$25.00 USD");
    expect(ownerMarkup).toContain("Recorded session price");
    expect(ownerMarkup).toContain(`href="/clients/c1/receipts/${paymentId}?session=${chartId}"`);
    const staffMarkup = html({ isOwner: false });
    for (const value of ["Original card payment", "Studio-recorded cash", "Recorded session price", "$100.00", "$25.00", "$95.00", "/receipts/"]) {
      expect(staffMarkup).not.toContain(value);
    }
    expect(staffMarkup).toContain("Apilus xCell Pur");
  });

  it("preserves the next-visit plan when there are no recorded treatments", () => {
    const plan = buildLastSessionSummary({ blocks: [], nextSessionNote: "Synthetic plan" });
    const markup = html({ timeline: planSessionTimeline([], [], now, undefined), preClientWatchPlan: plan });
    expect(markup).toContain("No treatments recorded yet");
    expect(markup).toContain("From last visit, for today");
    expect(markup).toContain("Synthetic plan");
  });

  it("distinguishes an unavailable clinical, photo or payment read from an empty history", () => {
    const markup = html({ clinicalHistoryUnavailable: true, timeline: planSessionTimeline([], [], now, undefined) });
    expect(markup).toContain('data-testid="sessions-treatment-timeline-unavailable"');
    expect(markup).not.toContain("No treatments recorded yet");
    const additional = html({ attachments: { photos: null, payments: { cards: null, visits: null } } });
    expect(additional).toContain("Photo count unavailable");
    expect(additional).not.toContain("No photos");
    expect(additional).toContain("Some payment details are unavailable.");
  });

  it("waits for visible IDs only when an older chart can land on the page", () => {
    expect(timelineCoveredByRecent(undefined, 25, 31)).toBe(true);
    expect(timelineCoveredByRecent("1", 25, 31)).toBe(true);
    expect(timelineCoveredByRecent("2", 16, 16)).toBe(true);
    expect(timelineCoveredByRecent("2", 25, 31)).toBe(false);
    expect(timelineCoveredByRecent("99", 25, 31)).toBe(false);
    expect(timelineCoveredByRecent("1", 10, 31)).toBe(false);
  });

  it("paginates without losing historical charts or duplicating visit-level financial records", () => {
    const sessions = Array.from({ length: 31 }, (_, i) => session(`s${i}`, -i, { appointment_id: "a-charted" }));
    sessions[0] = { ...sessions[0]!, record_status: "void" };
    const first = planSessionTimeline(sessions, [], now, "1");
    const last = planSessionTimeline(sessions, [], now, "99");
    expect(first.rows.map((item) => item.id)).toEqual(sessions.slice(0, 15).map((item) => item.id));
    expect(first.rows.filter((item) => item.showVisitPayments).map((item) => item.id)).toEqual(["s1"]);
    expect(last.rows.map((item) => item.id)).toEqual(["s30"]);
    expect(last.rows[0]?.showVisitPayments).toBe(false);
    expect(html({ timeline: first })).toContain("Earlier visits");
    expect(html({ timeline: last })).toContain("Newer visits");
    expect(html({ timeline: first })).toContain("Voided");
  });
});

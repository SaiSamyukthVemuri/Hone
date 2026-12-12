import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildLastSessionSummary } from "@/lib/sessions/clinical-summary";

vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", { href: rest.href, className: rest.className }, children as never),
}));
vi.mock("@/components/session-timeline", () => ({
  SessionTimeline: ({ sessions }: { sessions: unknown[] }) =>
    createElement("div", { "data-testid": "session-timeline-stub" }, `${sessions.length} walk-ins`),
}));

const { SessionsTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/SessionsTab");
type Props = Parameters<typeof SessionsTab>[0];

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();
const row = (id: string, offsetDays: number, extra: Record<string, unknown> = {}) => ({
  id,
  starts_at: iso(offsetDays),
  ends_at: null,
  status: "confirmed",
  service_name: "Maintenance visit",
  service_modality: "electrolysis",
  linked_session: null,
  cancelled_at: null,
  cancellation_reason: null,
  postcare_email_sent_at: null,
  postcare_email_send_attempts: 0,
  ...extra,
});

const base: Props = {
  clientId: "c1",
  timeZone: "UTC",
  email: null,
  isOwner: true,
  formatPrice: (cents) => `$${(cents / 100).toFixed(2)}`,
  treatmentTime: {
    clientId: "c1",
    totals: { totalMinutes: 99, sessionCount: 15, lastSessionAt: iso(0) },
    breakdown: [
      { area: "Chin", minutes: 60, percentage: 61 },
      { area: "Upper lip", minutes: 39, percentage: 39 },
    ],
    goal: null,
    upsertGoalAction: async () => ({ ok: true as const }),
  } as never,
  clinicalHistoryUnavailable: false,
  lastTreatment: {
    id: "s1",
    started_at: iso(-1),
    modality: "electrolysis",
    price_paid_cents: 9500,
    electrolysis_entries: [],
    laser_entries: [],
  },
  lastTreatmentPerformer: "Synthetic Practitioner",
  lastTreatmentSummary: null,
  newestSessionId: "s1",
  preClientWatchPlan: null,
  appointmentTimeline: [
    row("a-up", 3),
    row("a-needs", -3),
    row("a-cx", -10, { status: "cancelled", cancellation_reason: "Synthetic reason" }),
  ] as never,
  walkIns: [{ id: "w1" }, { id: "w2" }] as never,
  attributionRoster: [] as never,
};
const html = (over: Partial<Props> = {}) => renderToStaticMarkup(createElement(SessionsTab, { ...base, ...over }));
const after = (out: string, id: string) => out.split(`data-testid="${id}"`)[1] ?? "";

describe("the Sessions tab matches the reference layout", () => {
  it("is a centred 980px layout with a 218px contact column that stacks below 761px", () => {
    const out = html();
    const root = out.match(/data-testid="profile-sessions-tab" class="([^"]+)"/)![1]!;
    expect(root).toContain("max-w-[980px]");
    expect(root).toContain("mx-auto");
    expect(root).toContain("flex-col");
    expect(root).toContain("min-[761px]:grid-cols-[218px_minmax(0,1fr)]");
  });

  it("puts Contact in the aside, then treatment time, last charted treatment, appointments and walk-ins in order", () => {
    const out = html();
    const aside = out.indexOf('<aside aria-label="Contact"');
    const ids = ["sessions-contact", "treatment-time-card", "sessions-last-treatment", "client-appointment-timeline", "sessions-without-appointment"];
    const at = ids.map((id) => out.indexOf(`data-testid="${id}"`));
    expect(aside).toBeGreaterThan(-1);
    expect(at.every((i) => i > aside)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("contact shows the email or Not recorded, with Edit contact to the editor", () => {
    expect(after(html(), "sessions-contact")).toContain("Not recorded");
    expect(after(html({ email: "a@example.test" }), "sessions-contact")).toContain("a@example.test");
    expect(after(html(), "sessions-contact")).toMatch(/href="\/clients\/c1\/edit"[^>]*>Edit contact</);
  });

  it("treatment time shows the 25px total, session count and one bar per area", () => {
    const card = after(html(), "treatment-time-card");
    expect(card).toMatch(/text-\[25px\][^>]*>1h 39m</);
    expect(card).toContain("Across 15");
    expect(after(card, "treatment-time-bars").match(/h-\[5px\]/g)).toHaveLength(2);
  });
});

describe("last charted treatment keeps its behaviour", () => {
  it("shows the session price to the owner only", () => {
    expect(after(html(), "sessions-last-treatment")).toContain(" · Session price $95.00");
    expect(after(html({ isOwner: false }), "sessions-last-treatment")).not.toContain("Session price");
  });

  it("calls out a newer uncharted session", () => {
    expect(after(html(), "sessions-last-treatment")).not.toContain("A newer session has no");
    expect(after(html({ newestSessionId: "s2" }), "sessions-last-treatment")).toContain("A newer session has no");
  });

  it("links Open session to the record", () => {
    expect(after(html(), "sessions-last-treatment")).toMatch(/href="\/clients\/c1\/sessions\/s1"[^>]*>Open session/);
  });

  it("renders the From last visit band attached, and for a plan-only history says nothing is charted", () => {
    const plan = buildLastSessionSummary({ blocks: [], nextSessionNote: "Synthetic plan" });
    const out = after(html({ lastTreatment: null, preClientWatchPlan: plan }), "sessions-last-treatment");
    expect(out).toContain("No charted treatments yet.");
    expect(out).toContain("From last visit, for today");
    expect(out).toContain("Synthetic plan");
    expect(out.indexOf("No charted treatments yet.")).toBeLessThan(out.indexOf("From last visit, for today"));
  });

  it("never says nothing is charted when the clinical read failed", () => {
    const out = after(html({ clinicalHistoryUnavailable: true }), "sessions-last-treatment");
    expect(out).toContain('data-testid="sessions-last-treatment-unavailable"');
    expect(out).not.toContain("No charted treatments yet.");
  });
});

describe("appointments and walk-ins", () => {
  it("groups appointments: Needs charting open first, then Upcoming, then cancelled collapsed", () => {
    const out = after(html(), "client-appointment-timeline");
    const needs = out.indexOf('data-testid="appointment-group-needsCharting"');
    const up = out.indexOf('data-testid="appointment-group-upcoming"');
    const cx = out.indexOf('data-testid="appointment-group-cancelled"');
    expect(needs).toBeGreaterThan(-1);
    expect(up).toBeGreaterThan(needs);
    expect(cx).toBeGreaterThan(up);
    expect(out).toMatch(/<details open=""[^>]*data-testid="appointment-group-needsCharting"/);
    expect(out).not.toMatch(/<details open=""[^>]*data-testid="appointment-group-cancelled"/);
    expect(out).toContain("Needs charting<span");
    expect(out).toMatch(/href="\/clients\/c1\/sessions\/new\?appointment_id=a-needs"/);
    expect(out).toContain("Reason: Synthetic reason");
  });

  it("wraps walk-in sessions in a collapsed group with the count, and hides it when there are none", () => {
    const out = after(html(), "sessions-without-appointment");
    expect(out).toContain("Sessions without an appointment (2)");
    expect(out).toContain("2 walk-ins");
    expect(html({ walkIns: [] as never })).not.toContain("sessions-without-appointment");
  });
});

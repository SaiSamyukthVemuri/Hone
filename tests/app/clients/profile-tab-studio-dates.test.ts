import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", { href: rest.href, className: rest.className }, children as never),
}));
vi.mock("@/components/signed-consent-viewer", () => ({ SignedConsentViewer: () => null }));
vi.mock("@/app/(app)/clients/[id]/intake/StartAssistedIntakeButton", () => ({
  StartAssistedIntakeButton: () => null,
}));

const { SessionTimeline } = await import("@/components/session-timeline");
const { SessionsTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/SessionsTab");
const { HealthTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/HealthTab");

const TZ = "America/Toronto";
const AT = "2026-01-01T03:00:00Z";
const STUDIO_DAY = "Dec 31, 2025";
const UTC_DAY = "Jan 1, 2026";
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const studioDay = (name: string, out: string, times = 1) => {
  expect(out.split(STUDIO_DAY).length - 1, `${name}: ${out.slice(0, 400)}`).toBeGreaterThanOrEqual(times);
  expect(out, name).not.toContain(UTC_DAY);
};

const session = {
  id: "w1", started_at: AT, modality: "electrolysis", price_paid_cents: null,
  electrolysis_entries: [], laser_entries: [], performed_by_practitioner_id: null, created_by_practitioner_id: null,
};

describe("the Sessions and Health tabs show dates in the studio time zone", () => {
  it("Sessions: scheduled and walk-in chart rows both read Dec 31 for a Toronto studio", () => {
    const walkIns = text(createElement(SessionTimeline, { clientId: "c1", sessions: [session] as never, practitioners: [], timeZone: TZ }));
    studioDay("walk-in timeline", walkIns);
    const tab = text(createElement(SessionsTab, {
      clientId: "c1", isOwner: false, formatPrice: () => "", timeZone: TZ, timeFormat: "24h",
      treatmentTime: { clientId: "c1", totals: { totalMinutes: 0, sessionCount: 0, lastSessionAt: null }, breakdown: [], goal: null, upsertGoalAction: async () => ({ ok: true as const }) } as never,
      clinicalHistoryUnavailable: false,
      preClientWatchPlan: null,
      timeline: {
        rows: [
          { id: "w1", started_at: AT, appointment: null, session, showVisitPayments: false },
          { id: "s1", started_at: AT, appointment: { id: "a1", service_name: "Booked treatment" }, session: { ...session, id: "s1" }, showVisitPayments: true },
        ] as never,
        otherAppointments: [], page: 1, pages: 1,
      },
      attachments: null, blocksBySession: new Map(), machineSetups: new Map(), attributionRoster: [],
    }));
    studioDay("sessions tab", tab, 2);
    expect(tab).toContain("22:00");
  });

  it("Health: intake started, submitted and reviewed, the link-sent line and consent signed dates read Dec 31", () => {
    const base = {
      clientId: "c1", clientName: "Alma", clientHasEmail: true, timeZone: TZ, cautions: null,
      fitzpatrickConfirmed: "Not set", fitzpatrickSelfReported: "Not completed",
      clinicalNotes: { consultation: { latest: null, total: 0 }, skin_hair_analysis: { latest: null, total: 0 } },
      consentUnavailable: false, nowMs: Date.parse("2026-01-02T15:00:00Z"),
    };
    const started = text(createElement(HealthTab, {
      ...base,
      intake: { id: "i1", status: "in_progress", started_at: AT, submitted_at: null, reviewed_at: null, intake_link_last_sent_at: AT, intake_link_expires_at: "2026-01-08T03:00:00Z", intake_link_send_count: 1 } as never,
      submittedIntake: null, consentTemplates: [], latestSignatures: [],
    } as never));
    studioDay("intake started + link sent", started, 2);
    const reviewed = text(createElement(HealthTab, {
      ...base,
      intake: { id: "i1", status: "reviewed", started_at: AT, submitted_at: AT, reviewed_at: AT } as never,
      submittedIntake: { id: "i1", status: "reviewed", submitted_at: AT, reviewed_at: AT },
      consentTemplates: [{ id: "t1", title: "Electrolysis consent", form_type: "electrolysis", version: 1 }],
      latestSignatures: [{ id: "sig1", template_id: "t1", signed_at: AT, signature_name: "Alma", template_version: 1 }] as never,
    } as never));
    studioDay("intake reviewed + history + consent", reviewed, 3);
  });
});

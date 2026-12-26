import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { SessionsTab } from "@/app/(app)/clients/[id]/_profile/tabs/SessionsTab";
import NoNextBookingPage from "@/app/(app)/dashboard/no-next-visit/page";
import UnfinishedVisitsPage from "@/app/(app)/dashboard/unfinished/page";
import type { ClientAppointmentTimelineRow, SessionWithEntries } from "@/lib/supabase/queries";
import { signInAs } from "@/tests/helpers/role-session";

const links: [string, boolean | undefined][] = [];
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    links.push([href, prefetch]);
    return createElement("a", { href }, children);
  },
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("next/headers", () => ({ cookies: async () => new Map(), headers: async () => new Headers() }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: (await import("@/tests/helpers/role-session")).serverClient }));
vi.mock("@/lib/dashboard/unfinished-visits", async (original) => {
  const actual = await original<typeof import("@/lib/dashboard/unfinished-visits")>();
  return {
    ...actual,
    loadUnfinishedPage: async () => ({
      page: 1, pageCount: 2, total: 26,
      rows: ["chart", null].map((sessionId, i) => {
        const visit = { appointmentId: `visit-${i}`, clientId: "client", sessionId };
        return { ...visit, href: actual.unfinishedVisitHref(visit), clientName: "Example", endsAt: date };
      }),
    }),
  };
});

const date = "2026-02-01T12:00:00Z";
const searchParams = Promise.resolve({ who: "mine" });

beforeEach(() => {
  links.length = 0;
  signInAs("owner", { answers: {
    practitioners: [{ id: "one" }, { id: "two" }],
    clients: [{ id: "client", name: "Example", seen: [{ starts_at: date }], ahead: [] }],
  } });
});

it("skips prefetch for clients without a next booking and keeps the scope links automatic", async () => {
  renderToStaticMarkup(await NoNextBookingPage({ searchParams }));
  expect(links).toEqual([
    ["/dashboard?who=mine", undefined],
    ["/dashboard/no-next-visit?who=mine", undefined],
    ["/dashboard/no-next-visit", undefined],
    ["/clients/client", false],
  ]);
});

it("skips prefetch for both unfinished visit destinations and keeps Mine on the next page", async () => {
  renderToStaticMarkup(await UnfinishedVisitsPage({ searchParams }));
  expect(links).toEqual([
    ["/dashboard?who=mine", undefined],
    ["/dashboard/unfinished?who=mine", undefined],
    ["/dashboard/unfinished", undefined],
    ["/clients/client/sessions/chart", false],
    ["/calendar/visit-1", false],
    ["/dashboard/unfinished?page=2&who=mine", undefined],
  ]);
});

it("skips chart and appointment prefetch but keeps photo and timeline navigation automatic", () => {
  const appointment: ClientAppointmentTimelineRow = {
    id: "visit", starts_at: date, ends_at: date, status: "confirmed", linked_session: null,
    service_id: null, service_name: null, service_modality: null, cancelled_at: null,
    cancellation_reason: null, postcare_email_sent_at: null, postcare_email_send_attempts: 0,
  };
  const session: SessionWithEntries = {
    id: "chart", client_id: "client", studio_id: "studio", practitioner_id: "one",
    appointment_id: null, performed_by_practitioner_id: null, modality: "electrolysis",
    started_at: date, started_at_original: date, ended_at: null, created_at: date,
    record_status: "draft", record_origin: "native", record_version: 1, legacy_classification: null,
    session_notes: null, next_session_note: null, price_paid_cents: null, treatment_plan_id: null,
    finalized_at: null, finalized_by: null, current_snapshot_id: null,
    deleted_at: null, deleted_by: null, delete_reason: null,
    aftercare_and_risks_explained_at: null, aftercare_and_risks_explained_by: null,
    chart_completed_at: null, chart_completed_by: null, chart_completion_tracked: true,
    electrolysis_entries: [], laser_entries: [],
  };
  renderToStaticMarkup(createElement(SessionsTab, {
    clientId: "client", timeZone: "UTC", timeFormat: "24h", isOwner: true, formatPrice: String,
    clinicalHistoryUnavailable: false, preClientWatchPlan: null, attributionRoster: [],
    blocksBySession: new Map(), machineSetups: new Map(),
    attachments: { photos: new Map([["chart", 2]]), payments: null },
    treatmentTime: {
      clientId: "client", totals: { sessionCount: 0, totalMinutes: 0, lastSessionAt: null },
      breakdown: [], goal: null, upsertGoalAction: async () => ({ ok: true as const }),
    },
    timeline: {
      page: 1, pages: 2, otherAppointments: [],
      rows: [
        { id: session.id, started_at: date, appointment: null, session, showVisitPayments: false },
        { id: appointment.id, started_at: date, appointment, session: null, showVisitPayments: false },
      ],
    },
  }));
  expect(links).toEqual([
    ["/clients/client?tab=photos&photo_session=chart", undefined],
    ["/clients/client/sessions/chart", false],
    ["/calendar/visit", false],
    ["/clients/client/sessions/new?appointment_id=visit", false],
    ["/clients/client?tab=sessions&sessions_page=2#sessions-timeline-heading", undefined],
  ]);
});

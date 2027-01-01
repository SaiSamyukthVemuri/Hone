import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MobileDayTimeline } from "@/app/(app)/calendar/MobileDayTimeline";
import UpcomingPage from "@/app/(app)/calendar/upcoming/page";
import { DirectoryResults } from "@/app/(app)/clients/ClientsDirectory";
import PracticeCapacityPage from "@/app/(app)/dashboard/capacity/page";
import { ClientsView } from "@/app/(app)/financials/statements/clients-view";
import type { AppointmentWithPractitionerColor } from "@/lib/booking/queries";
import { parseDirectoryParams, queryDirectory } from "@/lib/clients/directory-query";
import { projectStaffRow } from "@/lib/clients/directory-rules";

const links: { href: string; prefetch?: boolean }[] = [];
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    links.push({ href, prefetch });
    return createElement("a", { href }, children);
  },
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/app/(app)/clients/[id]/actions", () => ({ unarchiveClientAction: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { timezone: "UTC" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/clients/preferred-name-read", () => ({
  readWithPreferredName: async () => ({ data: [visit], error: null }),
}));
vi.mock("@/lib/dashboard/owner-capacity", () => ({
  getOwnerCapacityBriefing: async () => {
    const count = { known: true, value: 1 };
    return {
      timezone: "UTC",
      clients: { totalRecords: count, activeTreatment: count, activeTreatmentWithoutFutureBooking: count },
      rebookingWorklist: { known: true, value: [{ clientId: "c1", name: "Example" }] },
      depth: { known: false, reason: "Unknown" },
      futureTreatmentMinutes: count,
    };
  },
}));

const visit = {
  id: "v1", starts_at: "2030-02-04T10:00:00Z", ends_at: "2030-02-04T11:00:00Z",
  duration_minutes: 60, status: "confirmed", client: { id: "c1", name: "Example" }, service: null, practitioner: null,
} as AppointmentWithPractitionerColor;

function prefetchFor(href: string) {
  return links.filter((link) => link.href === href).map((link) => link.prefetch);
}

describe("signed-in result lists leave record details for activation", () => {
  beforeEach(() => { links.length = 0; });

  it("keeps directory previews and pagination eligible while skipping profile links", () => {
    const rows = Array.from({ length: 26 }, (_, i) => projectStaffRow({
      id: `c${i}`, name: `Example ${i}`, preferred_name: null, pronouns: null, email: null, phone: null, archived_at: null,
    }));
    const state = { view: "active" as const, ...parseDirectoryParams({}) };
    const data = queryDirectory(rows, { nextAppointments: new Map(), intake: new Map() }, state);
    renderToStaticMarkup(createElement(DirectoryResults, { state, data, selectedId: null, lastVisits: new Map() }));
    expect(prefetchFor("/clients?client=c0")).toEqual([undefined]);
    expect(prefetchFor("/clients?page=2")).toContain(undefined);
    for (const row of data.rows) expect(prefetchFor(`/clients/${row.id}`)).toEqual([false]);
  });

  it("skips rebooking profiles but keeps the Analytics tab eligible", async () => {
    renderToStaticMarkup(await PracticeCapacityPage());
    expect(prefetchFor("/financials/analytics")).toEqual([undefined]);
    expect(prefetchFor("/clients/c1")).toEqual([false]);
  });

  it("skips Upcoming appointments but keeps Week view eligible", async () => {
    renderToStaticMarkup(await UpcomingPage());
    expect(prefetchFor("/calendar")).toEqual([undefined]);
    expect(prefetchFor("/calendar/v1")).toEqual([false]);
  });

  it("keeps the mobile appointment's return week", () => {
    renderToStaticMarkup(createElement(MobileDayTimeline, {
      date: "2030-02-04", appts: [visit], timedBlocks: [], recurringBreaks: [], availability: null,
      closedDay: false, isToday: false, tz: "UTC", timeFormat: "12h",
      returnTo: "?view=week&week=2030-02-04", onBookAt: vi.fn(), onEditBlock: vi.fn(),
    }));
    expect(prefetchFor("/calendar/v1?view=week&week=2030-02-04#appointment-details")).toEqual([false]);
  });

  it("skips both links to the same monthly statement but keeps month navigation eligible", () => {
    const totals = { visitCount: 1, netCollectedCents: 0, awaitingCount: 0 };
    const rows = [{ ...totals, clientId: "c1", name: "Example", unconfirmedFeeCount: 0 }];
    const reconciliation = {
      clientsSpendCents: 0, studioCollectedCents: 0, offDocumentWithMoney: 0, offDocumentCollectedCents: 0, reconciled: true,
    };
    renderToStaticMarkup(createElement(ClientsView, {
      month: "2030-02", monthLabel: "February", maxMonth: "2030-02", timezone: "UTC", notice: null, page: 1,
      format: String, finder: { state: "unavailable" },
      directory: { ok: true, value: { rows, totals: { ...totals, clientCount: 1 }, reconciliation } },
    }));
    expect(prefetchFor("/financials/statements?month=2030-01")).toEqual([undefined]);
    expect(prefetchFor("/financials/statements/c1?month=2030-02")).toEqual([false, false]);
  });
});

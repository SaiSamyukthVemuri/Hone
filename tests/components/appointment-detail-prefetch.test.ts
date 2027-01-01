import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { AppointmentOverlapChooser } from "@/app/(app)/calendar/AppointmentOverlapChooser";
import CheckPractitionerPage from "@/app/(app)/calendar/check-practitioner/page";
import { planSessionTimeline } from "@/app/(app)/clients/[id]/_profile/tabs/session-timeline-data";
import { ClientAppointmentTimeline } from "@/components/client-appointment-timeline";
import type { AppointmentWithPractitionerColor } from "@/lib/booking/queries";
import type { ClientAppointmentTimelineRow } from "@/lib/supabase/queries";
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
vi.mock("next/navigation", async () => ({
  ...(await import("@/tests/helpers/role-session")).navigation,
  useRouter: () => ({}),
}));
vi.mock("@/lib/supabase/server", async () => ({ createClient: (await import("@/tests/helpers/role-session")).serverClient }));

beforeEach(() => {
  links.length = 0;
});

const past = "2020-01-01T10:00:00Z";
const future = "2099-01-01T10:00:00Z";

it("opens upcoming, cancelled and missed appointments on demand and keeps session links automatic", () => {
  const visit: ClientAppointmentTimelineRow = {
    id: "upcoming", starts_at: future, ends_at: "2099-01-01T10:30:00Z", status: "confirmed",
    service_id: null, service_name: null, service_modality: null, cancelled_at: null, cancellation_reason: null,
    postcare_email_sent_at: null, postcare_email_send_attempts: 0, linked_session: null,
  };
  const earlier = { ...visit, starts_at: past, ends_at: "2020-01-01T10:30:00Z" };
  const timeline = planSessionTimeline([], [
    visit,
    { ...earlier, id: "to-chart" },
    { ...earlier, id: "cancelled", status: "cancelled", linked_session: { id: "chart", started_at: past, modality: "laser" } },
    { ...earlier, id: "missed", status: "no_show" },
  ], Date.now(), undefined);
  renderToStaticMarkup(createElement(ClientAppointmentTimeline, { clientId: "person", rows: timeline.otherAppointments }));
  expect(links).toEqual([
    ["/calendar/upcoming", false],
    ["/clients/person/sessions/chart", undefined],
    ["/calendar/cancelled", false],
    ["/calendar/missed", false],
  ]);
});

const appointments: AppointmentWithPractitionerColor[] = ["one", "two"].map((id) => ({
  id, starts_at: future, ends_at: "2099-01-01T10:30:00Z", updated_at: past, status: "confirmed",
  duration_minutes: 30, practitioner_id: null, practitioner: null, service: null, client: { id, name: `Choice ${id}` },
}));
const chooser = { appointments, tz: "UTC", timeFormat: "24h" as const, returnTo: "?view=week&week=2098-12-29", onClose: vi.fn() };

it("keeps the calendar return parameters on each on-demand mobile choice", () => {
  renderToStaticMarkup(createElement(AppointmentOverlapChooser, chooser));
  expect(links).toEqual([
    ["/calendar/one?view=week&week=2098-12-29", false],
    ["/calendar/two?view=week&week=2098-12-29", false],
  ]);
});

it("still renders desktop choices as preview buttons", () => {
  const html = renderToStaticMarkup(createElement(AppointmentOverlapChooser, { ...chooser, onSelect: vi.fn() }));
  expect(links).toEqual([]);
  const buttons = html.match(/<button\b.*?<\/button>/g) ?? [];
  expect(buttons.filter((button) => button.includes("Choice "))).toHaveLength(2);
});

const reviewPage: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactNode> = CheckPractitionerPage;

it("opens appointments on demand in all three owner review groups", async () => {
  signInAs("owner", { answers: { appointments: [
    { id: "upcoming", starts_at: future, practitioner_id: null },
    { id: "past", starts_at: past, practitioner_id: null },
    { id: "recorded", starts_at: past, practitioner_id: null, sessions: [{ started_at: past, deleted_at: null }] },
  ] } });
  renderToStaticMarkup(await reviewPage({ searchParams: Promise.resolve({}) }));
  expect(links).toEqual([
    ["/calendar/upcoming", false],
    ["/calendar/past", false],
    ["/calendar/recorded", false],
  ]);
});

it("refuses assignment review for non-owners", async () => {
  signInAs("practitioner");
  await expect(reviewPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("not found");
});

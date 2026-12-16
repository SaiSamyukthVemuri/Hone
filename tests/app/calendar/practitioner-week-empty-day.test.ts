import { describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, href }: { children: ReactNode; href: string }) => createElement("a", { href }, children),
}));
vi.mock("@/app/(app)/calendar/AppointmentPreviewDrawer", () => ({ AppointmentPreviewDrawer: () => null }));
const { PractitionerWeek } = await import("@/app/(app)/calendar/PractitionerWeek");

const day = {
  date: "2026-12-14", weekdayShort: "Mon", monthDayLabel: "Dec 14", appts: [], timedBlocks: [], recurringBreaks: [],
  availability: null, closedDay: false, blocked: false, blockedReason: null, isToday: false,
};

describe("an empty practitioner day in the week board", () => {
  const html = renderToStaticMarkup(createElement(PractitionerWeek, {
    days: [day], initialDate: day.date, practitioners: [{ id: "p1", name: "Practitioner One", swatchClass: "bg-sky-500" }],
    hours: { p1: [null] }, tz: "America/Toronto", timeFormat: "12h", returnTo: "/calendar",
  }));
  const cell = html.split("<tbody>")[1] ?? "";

  it("shows no placeholder mark, neither a dash nor N/A", () => {
    expect(cell).not.toMatch(/N\/A|—|–/);
  });

  it("still tells a screen reader the day has no appointments", () => {
    expect(cell).toContain('<span class="sr-only">No appointments</span>');
  });
});

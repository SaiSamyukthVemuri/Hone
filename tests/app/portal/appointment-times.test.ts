import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PortalAppointments } from "@/app/portal/PortalOverview";
import type { PortalUpcomingAppointment } from "@/lib/portal/queries";

const visits: PortalUpcomingAppointment[] = [
  {
    id: "first", serviceName: "Consultation", durationMinutes: 30, manageToken: null,
    startsAt: "2026-11-01T05:30:00Z", endsAt: "2026-11-01T06:00:00Z",
  },
  {
    id: "later", serviceName: "Follow-up", durationMinutes: 30, manageToken: "later-link",
    startsAt: "2026-11-01T06:30:00Z", endsAt: "2026-11-01T07:00:00Z",
  },
];

function render(timezone: string, upcoming: PortalUpcomingAppointment[] | null = visits, preview = false) {
  return renderToStaticMarkup(createElement(PortalAppointments, {
    title: "Appointments", studioName: "Sample Studio", timezone, upcoming, preview,
  }));
}

describe("Portal appointment times", () => {
  it("distinguishes the repeated fall hour and uses the next studio's local date on a new render", () => {
    const toronto = render("America/Toronto");
    expect(toronto).toContain('<time dateTime="2026-11-01T05:30:00Z">Sunday, November 1, 2026 · 1:30 AM EDT</time>');
    expect(toronto).toContain('<time dateTime="2026-11-01T06:30:00Z">Sunday, November 1, 2026 · 1:30 AM EST</time>');

    const losAngeles = render("America/Los_Angeles");
    expect(losAngeles).toContain("Saturday, October 31, 2026 · 10:30 PM PDT");
    expect(losAngeles).toContain("Saturday, October 31, 2026 · 11:30 PM PDT");
  });

  it("keeps each download in UTC and only links the visit with a management token", () => {
    const html = render("America/Toronto");
    expect(html.match(/href="\/manage\/[^"]+"/g)).toEqual(['href="/manage/later-link"']);
    const calendars = Array.from(html.matchAll(/data:text\/calendar;charset=utf-8,([^"]+)/g), match => decodeURIComponent(match[1]));
    expect(calendars).toEqual([
      expect.stringContaining("DTSTART:20261101T053000Z"),
      expect.stringContaining("DTSTART:20261101T063000Z"),
    ]);
  });

  it("shows both times without management or calendar links in preview", () => {
    const html = render("America/Toronto", visits, true);
    expect(html).toContain("1:30 AM EDT");
    expect(html).toContain("1:30 AM EST");
    expect(html).not.toMatch(/\/manage\/|appointment\.ics/);
  });

  it("needs a valid zone only for a populated schedule", () => {
    expect(render("Invalid/Zone", [])).toContain("No upcoming appointments");
    expect(render("Invalid/Zone", null)).toContain("We couldn’t load your appointments.");
    expect(() => render("Invalid/Zone")).toThrow(RangeError);
    expect(() => render("UTC", [visits[0], { ...visits[1], startsAt: "invalid" }])).toThrow(RangeError);
  });
});

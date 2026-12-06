import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MobileDayTimeline } from "@/app/(app)/calendar/MobileDayTimeline";
import type { StudioTimedBlock } from "@/lib/types/database";
import { AppointmentOverlapChooser } from "@/app/(app)/calendar/AppointmentOverlapChooser";
import type { AppointmentWithPractitionerColor } from "@/lib/booking/queries";
import { formatTimeForStudio } from "@/lib/booking/tz";
describe("mobile timeline: labels, now-line, timezone + 12h/24h", () => {
  it("the formatter the timeline uses renders AM/PM for 12h and 24h for 24h", () => {
    const d = new Date("2026-07-09T17:30:00Z");
    const tz = "America/New_York";
    expect(formatTimeForStudio(d, tz, "12h")).toMatch(/AM|PM/i);
    expect(formatTimeForStudio(d, tz, "24h")).toMatch(/\d{1,2}:\d{2}/);
    expect(formatTimeForStudio(d, tz, "24h")).not.toMatch(/AM|PM/i);
  });
});
describe("overlap chooser reuses exact authorized calendar identities", () => {
  const appointments = Array.from({ length: 5 }, (_, i) => ({
    id: `appointment-${i}`, starts_at: "2030-03-01T20:00:00Z", ends_at: "2030-03-01T20:30:00Z",
    status: "confirmed", client: { id: `client-${i}`, name: `Synthetic client ${i}` },
    practitioner: { id: `practitioner-${i}`, color: "sky", display_name: `Practitioner ${i}` },
    service: null,
  } as unknown as AppointmentWithPractitionerColor));
  it("renders five real detail links preserving each id and returnTo; never invents a chart link", () => {
    const html = renderToStaticMarkup(createElement(AppointmentOverlapChooser, {
      appointments, tz: "America/Los_Angeles", timeFormat: "12h", returnTo: "?view=week", onClose: () => {},
    }));
    for (const a of appointments) {
      expect(html).toContain(`href="/calendar/${a.id}?view=week"`);
      expect(html).toContain(a.client!.name);
    }
    expect(html.match(/href="\/calendar\//g)).toHaveLength(5);
    expect(html).not.toMatch(/sessions\/new|appointment_id=/);
    expect(html).toContain("min-h-[44px] min-w-[44px]");
    expect(html).toContain('aria-label="Choose an appointment"');
  });
  it("desktop renders appointment choice buttons, not direct links or form submissions", () => {
    const html = renderToStaticMarkup(createElement(AppointmentOverlapChooser, {
      appointments, tz: "America/Los_Angeles", timeFormat: "12h", returnTo: "", onClose: () => {}, onSelect: () => {},
    }));
    expect(html).not.toContain("href=");
    for (const a of appointments) expect(html).toContain(a.client!.name);
    expect(html).not.toContain("<form");
  });
  it("keeps five appointment/practitioner identities even when client and time are identical", () => {
    const sameClient = appointments.map((a) => ({ ...a, client: { id: "same-client", name: "Same client" } }));
    const html = renderToStaticMarkup(createElement(AppointmentOverlapChooser, {
      appointments: sameClient, tz: "America/Los_Angeles", timeFormat: "12h", returnTo: "", onClose: () => {},
    }));
    for (const a of sameClient) {
      expect(html).toContain(`href="/calendar/${a.id}"`);
      expect(html).toContain(a.practitioner!.display_name!);
    }
    expect(html.match(/href="\/calendar\//g)).toHaveLength(5);
  });
});
describe("adjacent appointment and timed-block hit targets", () => {
  const appointment = {
    id: "same-id", starts_at: "2030-03-01T18:00:00Z", ends_at: "2030-03-01T18:15:00Z",
    duration_minutes: 15, status: "confirmed", client: { id: "synthetic-client", name: "Synthetic appointment" },
    service: null, practitioner: { display_name: "Synthetic practitioner" },
  } as unknown as AppointmentWithPractitionerColor;
  const block = {
    id: "same-id", starts_at: "2030-03-01T18:15:00Z", ends_at: "2030-03-01T18:30:00Z",
    category: "break", private_note: "Synthetic block",
  } as StudioTimedBlock;
  it("renders one mixed chooser instead of two overlapping standalone hit targets", () => {
    const html = renderToStaticMarkup(createElement(MobileDayTimeline, {
      date: "2030-03-01", appts: [appointment], timedBlocks: [block], recurringBreaks: [],
      availability: null, closedDay: false, isToday: false, tz: "America/Los_Angeles",
      timeFormat: "12h", returnTo: "?view=day", onBookAt: () => {}, onEditBlock: () => {},
    }));
    expect(html).toContain('aria-label="Choose from 2 calendar items"');
    expect(html).not.toContain('href="/calendar/same-id');
    expect(html).not.toContain('title="Break: Synthetic block"');
    expect(html).toContain("min-h-[44px] min-w-[44px]");
  });
  it("keeps a lone block's original edit control and supports block-only overlapping choices", () => {
    const props = { date: "2030-03-01", appts: [], timedBlocks: [block], recurringBreaks: [],
      availability: null, closedDay: false, isToday: false, tz: "America/Los_Angeles", timeFormat: "12h" as const,
      returnTo: "", onBookAt: () => {}, onEditBlock: () => {} };
    const single = renderToStaticMarkup(createElement(MobileDayTimeline, props));
    expect(single).toContain('title="Break: Synthetic block"');
    expect(single).not.toContain("calendar items");
    expect(single).toContain("min-h-[44px] min-w-[44px]");
    const mixed = renderToStaticMarkup(createElement(MobileDayTimeline, { ...props,
      timedBlocks: [block, { ...block, id: "second-block" }] }));
    expect(mixed).toContain('aria-label="Choose from 2 calendar items"');
    const choices = renderToStaticMarkup(createElement(AppointmentOverlapChooser, {
      appointments: [], timedBlocks: [block], tz: "America/Los_Angeles", timeFormat: "12h",
      returnTo: "", onClose: () => {}, onSelectBlock: () => {},
    }));
    expect(choices).toContain('data-timed-block-id="same-id"');
  });
});

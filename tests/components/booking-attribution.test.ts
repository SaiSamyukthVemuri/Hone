// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BookingAttributionLine, BookingHistory } from "@/components/appointment/booking-attribution";
import type { AppointmentAttribution } from "@/lib/appointments/booking-attribution";

function text(html: string): string {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host.textContent ?? "";
}

const rescheduled: AppointmentAttribution = {
  booked: { actor: { kind: "staff", name: "Sarah Desk", role: "receptionist", former: false }, at: "2026-10-01T15:30:00Z" },
  changes: [
    { verb: "Rescheduled", actor: { kind: "client" }, at: "2026-10-05T16:00:00Z" },
    { verb: "Reassigned", actor: { kind: "you" }, at: "2026-10-06T16:00:00Z" },
  ],
};

describe("BookingAttributionLine", () => {
  it("shows the booker and only the latest change", () => {
    const out = text(renderToStaticMarkup(createElement(BookingAttributionLine, { attribution: rescheduled })));
    expect(out).toBe("Booked by Sarah Desk · Receptionist · Reassigned by you");
  });

  it("renders nothing when attribution could not be read", () => {
    expect(renderToStaticMarkup(createElement(BookingAttributionLine, { attribution: null }))).toBe("");
    expect(renderToStaticMarkup(createElement(BookingAttributionLine, { attribution: undefined }))).toBe("");
  });

  it("says Unknown, never client, when the booker cannot be established", () => {
    const out = text(renderToStaticMarkup(createElement(BookingAttributionLine, { attribution: { booked: { actor: { kind: "unknown" }, at: null }, changes: [] } })));
    expect(out).toBe("Booked by Unknown");
  });
});

describe("BookingHistory", () => {
  it("shows the original booking time in the studio's zone and the change history", () => {
    const out = text(renderToStaticMarkup(createElement(BookingHistory, { attribution: rescheduled, timeZone: "America/Toronto", timeFormat: "12h" })));
    expect(out).toContain("Booked by Sarah Desk · Receptionist · Oct 1, 2026, 11:30");
    expect(out).toContain("Rescheduled by client · Oct 5, 2026");
    expect(out).toContain("Reassigned by you · Oct 6, 2026");
    expect(out).toContain("Names and roles are as they were at the time. Older entries show them as they are now.");
  });

  it("does not claim the names are from the time when the stored names could not be read", () => {
    const out = text(renderToStaticMarkup(
      createElement(BookingHistory, { attribution: { ...rescheduled, storedNamesUnavailable: true }, timeZone: "UTC", timeFormat: "24h" }),
    ));
    expect(out).toContain("Names are shown as they are now.");
    expect(out).not.toContain("as they were at the time");
  });

  it("says when the booking time is unknown", () => {
    const out = text(renderToStaticMarkup(
      createElement(BookingHistory, { attribution: { booked: { actor: { kind: "unknown" }, at: null }, changes: [] }, timeZone: "UTC", timeFormat: "24h" }),
    ));
    expect(out).toContain("Booked by Unknown · Booking time unknown");
  });

  it("keeps the history short", () => {
    const changes = Array.from({ length: 9 }, (_, i) => ({
      verb: "Updated", actor: { kind: "you" } as const, at: `2026-10-${String(i + 10)}T10:00:00Z`,
    }));
    const out = text(renderToStaticMarkup(
      createElement(BookingHistory, { attribution: { booked: { actor: { kind: "client" }, at: null }, changes }, timeZone: "UTC", timeFormat: "24h" }),
    ));
    expect(out).toContain("3 earlier changes");
    expect(out.match(/Updated by you/g)).toHaveLength(6);
  });
});

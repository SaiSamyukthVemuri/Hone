// @vitest-environment jsdom
process.env.TZ = "America/Los_Angeles";
import { afterEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "node:fs";
import { FormattedDateTime } from "@/components/formatted-date-time";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const hosts: HTMLElement[] = [];
afterEach(() => { hosts.splice(0).forEach((h) => h.remove()); });

function shown(props: Parameters<typeof FormattedDateTime>[0]): string {
  const host = document.createElement("div");
  document.body.appendChild(host);
  hosts.push(host);
  act(() => createRoot(host).render(createElement(FormattedDateTime, props)));
  return (host.textContent ?? "").replace(/\s+/g, " ");
}

describe("a visit time on a device in another time zone", () => {
  it("the device in this test really is in another zone", () => {
    expect(new Date("2027-03-10T14:00:00Z").getHours()).toBe(6);
  });

  it("shows the studio's hour and names the zone", () => {
    const text = shown({ iso: "2027-03-10T14:00:00Z", timeZone: "America/Toronto" });
    expect(text).toMatch(/Mar 10, 2027/);
    expect(text).toMatch(/9:00/);
    expect(text).toMatch(/EST|GMT-5/);
  });

  it("keeps the studio's day when the device is still on the day before", () => {
    const text = shown({ iso: "2027-03-10T05:30:00Z", timeZone: "America/Toronto" });
    expect(text).toMatch(/Mar 10, 2027/);
    expect(text).toMatch(/12:30/);
  });

  it("the long form on the manage, cancel and reschedule pages shows the studio's day and hour and names the zone", () => {
    const text = shown({ iso: "2027-03-10T05:30:00Z", format: "visit", timeZone: "America/Toronto" });
    expect(text).toMatch(/Wednesday, March 10/);
    expect(text).toMatch(/12:30/);
    expect(text).toMatch(/EST|GMT-5/);
  });

  it("a date on its own carries no zone name", () => {
    expect(shown({ iso: "2027-03-10T05:30:00Z", format: "date", timeZone: "America/Toronto" })).toBe("Mar 10, 2027");
  });

  it("an unusable zone still shows a time and says which zone it is in", () => {
    const text = shown({ iso: "2027-03-10T14:00:00Z", timeZone: "Not/AZone" });
    expect(text).toMatch(/6:00/);
    expect(text).toMatch(/PST|GMT-8/);
  });

  it("callers that pass no zone keep device time with no zone name", () => {
    const text = shown({ iso: "2027-03-10T14:00:00Z" });
    expect(text).toMatch(/6:00/);
    expect(text).not.toMatch(/PST|GMT/);
  });
});

describe("every page that states a visit time passes the studio zone", () => {
  it.each([
    ["app/manage/[token]/page.tsx", /<FormattedDateTime iso=\{result\.summary\.startsAt\} format="visit"([^>]*)\/>/g, "result.summary.studioTimezone", 1],
    ["app/cancel/[token]/page.tsx", /<FormattedDateTime iso=\{result\.summary\.startsAt\} format="visit"([^>]*)\/>/g, "result.summary.studioTimezone", 1],
    ["app/reschedule/[token]/page.tsx", /<FormattedDateTime iso=\{result\.summary\.startsAt\} format="visit"([^>]*)\/>/g, "result.summary.studioTimezone", 1],
    ["app/portal/page.tsx", /<FormattedDateTime iso=\{(?:nextAppointment|appt)\.startsAt\}([^>]*)\/>/g, "studio.timezone", 2],
    ["app/(app)/calendar/upcoming/page.tsx", /<FormattedDateTime iso=\{a\.starts_at\}([^>]*)\/>/g, "studio.timezone", 1],
  ])("%s", (path, call, zone, count) => {
    const props = [...readFileSync(path, "utf8").matchAll(call)].map((m) => m[1].trim());
    expect(props).toEqual(Array(count).fill(`timeZone={${zone}}`));
  });
});

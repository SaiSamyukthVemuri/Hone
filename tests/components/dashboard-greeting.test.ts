import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardGreeting } from "@/app/(app)/dashboard/DashboardGreeting";

function greeting(timezone: string, stamp: string, displayName: string | null = " Avery ") {
  return renderToStaticMarkup(createElement(DashboardGreeting, { displayName, now: new Date(stamp), timezone }));
}

describe("dashboard greeting at the studio", () => {
  it("renders the studio's time of day on first paint regardless of the device clock", () => {
    const now = "2026-12-30T01:10:00Z";
    expect(greeting("America/Toronto", now)).toContain(">Good evening, Avery<");
    expect(greeting("Europe/London", now)).toContain(">Good morning, Avery<");
    expect(greeting("Australia/Sydney", now)).toContain(">Good afternoon, Avery<");
  });

  it("uses local noon and 5 pm and omits empty names and email addresses", () => {
    expect(greeting("America/Toronto", "2027-06-21T15:59:00Z", " ")).toContain(">Good morning<");
    expect(greeting("America/Toronto", "2027-06-21T16:00:00Z", null)).toContain(">Good afternoon<");
    expect(greeting("America/Toronto", "2027-06-21T20:59:00Z", "test@example.invalid")).toContain(">Good afternoon<");
    expect(greeting("America/Toronto", "2027-06-21T21:00:00Z")).toContain(">Good evening, Avery<");
  });
});

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  appointmentReturn,
  buildCalendarReturnParams,
  calendarReturnHref,
} from "@/app/(app)/calendar/calendar-return";
describe("buildCalendarReturnParams", () => {
  it("preserves the week view + week anchor", () => {
    expect(buildCalendarReturnParams({ view: "week", week: "2026-07-06" })).toBe(
      "?view=week&week=2026-07-06",
    );
  });
  it("preserves the month view + month anchor", () => {
    expect(buildCalendarReturnParams({ view: "month", month: "2026-07-01" })).toBe(
      "?view=month&month=2026-07-01",
    );
  });
  it("returns an empty string when there is no valid context (→ /calendar fallback)", () => {
    expect(buildCalendarReturnParams({})).toBe("");
    expect(buildCalendarReturnParams({ view: undefined, week: undefined })).toBe("");
  });
  it("drops an unknown view and malformed date anchors", () => {
    expect(buildCalendarReturnParams({ view: "evil", week: "not-a-date" })).toBe("");
    expect(
      buildCalendarReturnParams({ view: "week", week: "2026-07-06; DROP" }),
    ).toBe("?view=week");
  });
  it("normalizes array-valued params to the first entry", () => {
    expect(
      buildCalendarReturnParams({ view: ["week"], week: ["2026-07-06"] }),
    ).toBe("?view=week&week=2026-07-06");
  });
});
describe("calendarReturnHref", () => {
  it("builds an internal /calendar href from valid context", () => {
    expect(calendarReturnHref({ view: "week", week: "2026-07-06" })).toBe(
      "/calendar?view=week&week=2026-07-06",
    );
  });
  it("falls back to bare /calendar when context is missing", () => {
    expect(calendarReturnHref({})).toBe("/calendar");
  });
  it("NEVER produces an external/absolute URL, even from hostile input", () => {
    for (const hostile of [
      { view: "https://evil.com" },
      { view: "//evil.com" },
      { week: "https://evil.com" },
      { month: "javascript:alert(1)" },
      { view: ["//evil.com", "week"] },
      { week: "/etc/passwd" },
    ]) {
      const href = calendarReturnHref(hostile);
      expect(href.startsWith("/calendar")).toBe(true);
      expect(href).not.toMatch(/^https?:|^\/\/|evil\.com|javascript:/);
    }
  });
});
describe("calendar return-nav wiring (source pins)", () => {
  const read = (rel: string) =>
    readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
  const PAGE = read("app/(app)/calendar/page.tsx");
  const DAYCOL = read("app/(app)/calendar/DayColumn.tsx");
  const DETAIL = read("app/(app)/calendar/[id]/page.tsx");
  it("the week page computes a return context and passes it to DayColumn", () => {
    expect(PAGE).toMatch(/buildCalendarReturnParams\(\{ view: "week", week: weekStart \}\)/);
    expect(PAGE).toMatch(/returnTo=\{returnTo\}/);
  });
  it("the appointment preview carries the return context on its full-details link", () => {
    expect(DAYCOL).toMatch(/<AppointmentPreviewDrawer[\s\S]*?returnTo=\{returnTo\}/);
    const PREVIEW = read("app/(app)/calendar/AppointmentPreviewDrawer.tsx");
    expect(PREVIEW).toMatch(/href=\{`\/calendar\/\$\{a\.id\}\$\{returnTo\}#appointment-details`\}/);
  });
  it("the full-details link points at the start of the detail page", () => {
    expect(DETAIL).toMatch(/return \(\s*<div id="appointment-details" className="flex scroll-mt-24 flex-col gap-6">\s*<Link\s+href=\{back\.href\}/);
  });
  it("the detail page reads searchParams and uses a safe back href", () => {
    expect(DETAIL).toMatch(/appointmentReturn\(await searchParams\)/);
    expect(DETAIL).toMatch(/href=\{back\.href\}/);
    expect(DETAIL).not.toMatch(/href="\/calendar"/);
  });
});

describe("an appointment opened from the Business overview", () => {
  it("goes back to the same week and the same open day", () => {
    expect(appointmentReturn({ from: "overview", ahead: "after", day: "2027-01-04" })).toEqual({ href: "/financials/overview?ahead=after&day=2027-01-04", label: "Overview" });
    expect(appointmentReturn({ from: "overview", ahead: "https://evil.test", day: "x" })).toEqual({ href: "/financials/overview?ahead=next", label: "Overview" });
  });
  it("from anywhere else goes back to the calendar as before", () => {
    expect(appointmentReturn({ from: "elsewhere", view: "week", week: "2026-07-06" })).toEqual({ href: "/calendar?view=week&week=2026-07-06", label: "Calendar" });
  });
});

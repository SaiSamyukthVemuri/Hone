import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/settings/availability/actions", () => ({ setPractitionerHoursEnabledAction: vi.fn() }));
import { PractitionerHoursSwitch } from "@/app/(app)/settings/availability/PractitionerHoursSwitch";
const HINT = "Practitioners’ saved hours are kept and return when individual hours are turned on.";
describe("PractitionerHoursSwitch", () => {
  it("off with saved hours: shows the kept-hours line", () => {
    const html = renderToStaticMarkup(createElement(PractitionerHoursSwitch, { enabled: false, savedHoursKept: true }));
    expect(html).toContain('data-testid="saved-hours-kept"');
    expect(html).toContain(HINT);
  });
  it("off with nothing saved, or on: no kept-hours line", () => {
    expect(renderToStaticMarkup(createElement(PractitionerHoursSwitch, { enabled: false }))).not.toContain("saved-hours-kept");
    expect(renderToStaticMarkup(createElement(PractitionerHoursSwitch, { enabled: true, savedHoursKept: true }))).not.toContain("saved-hours-kept");
  });
  it("the help text says online booking uses them, No preference included (HON-146)", () => {
    const html = renderToStaticMarkup(createElement(PractitionerHoursSwitch, { enabled: false }));
    expect(html).toContain("The calendar, staff booking, rescheduling and online booking");
    expect(html).toContain("use them. With No preference, a client is offered a time only when");
    expect(html).toContain("someone who offers the service is working, and is booked with them.");
    expect(html).not.toContain("with a chosen practitioner use them");
    expect(html).not.toContain("online booking keeps the studio");
  });
});

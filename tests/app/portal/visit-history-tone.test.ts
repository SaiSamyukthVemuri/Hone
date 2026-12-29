import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { defaultPortalPresentation } from "@/lib/portal/presentation";

vi.mock("@/app/portal/logout/actions", () => ({ portalLogoutAction: vi.fn() }));
const { PortalHomeLayout } = await import("@/app/portal/PortalHomeLayout");

it("marks a completed visit as done, and never gives a cancelled visit the same mark", () => {
  const visit = { serviceName: "Electrolysis", minutes: 30, startsAt: "2026-11-03T15:00:00Z" };
  const html = renderToStaticMarkup(createElement(PortalHomeLayout, {
    presentation: defaultPortalPresentation(), studioName: "Example Studio", firstName: "Sam", timezone: "UTC", upcoming: [], preCare: [], postCare: [],
    initialView: "appointments", expiresAt: "2027-01-01T00:00:00Z",
    recentVisits: [{ ...visit, status: "completed" }, { ...visit, status: "cancelled" }],
  } as never));
  expect(html).toMatch(/data-tone="done"[^>]*>Completed</);
  expect(html).toMatch(/<span class="[^"]*">Cancelled</);
});

it("uses one studio-local date formatter per nonempty history, without reusing another studio's zone", () => {
  const visits = Array.from({ length: 20 }, () => ({
    serviceName: "Consultation", minutes: 30, startsAt: "2026-12-01T02:00:00Z", status: "completed",
  }));
  const render = (timezone: string, recentVisits: typeof visits | null) => renderToStaticMarkup(createElement(PortalHomeLayout, {
    presentation: defaultPortalPresentation(), studioName: "Example", firstName: "Sam", timezone, upcoming: [], preCare: [], postCare: [],
    initialView: "appointments", expiresAt: "2027-01-01T00:00:00Z", recentVisits,
  } as never));
  const DateFormat = Intl.DateTimeFormat;
  const formats = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
    return new DateFormat(...args);
  } as never);
  try {
    expect(render("America/Toronto", visits).match(/November 30, 2026/g)).toHaveLength(20);
    expect(render("Asia/Tokyo", visits).match(/December 1, 2026/g)).toHaveLength(20);
    expect(render("UTC", [])).toContain("No past appointments yet");
    expect(render("UTC", null)).toContain("Reload to try again");
    expect(formats.mock.calls.filter(([, options]) => options?.dateStyle === "long")
      .map(([, options]) => options?.timeZone)).toEqual(["America/Toronto", "Asia/Tokyo"]);
  } finally {
    formats.mockRestore();
  }
});

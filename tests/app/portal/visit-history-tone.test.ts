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

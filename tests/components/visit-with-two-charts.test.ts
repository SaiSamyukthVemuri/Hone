import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }), usePathname: () => "/clients/client", useSearchParams: () => new URLSearchParams() }));
import { ClientAppointmentTimeline } from "@/components/client-appointment-timeline";
import { OtherVisitCharts } from "@/components/other-visit-charts";
import type { ClientAppointmentTimelineRow } from "@/lib/supabase/queries";

const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const laser = { id: "l-chart", modality: "laser" as const, started_at: "2026-12-12T16:00:00.000Z" };

describe("a chart names the visit's other chart", () => {
  const render = (others: Array<typeof laser>, missing: Array<"electrolysis" | "laser">) =>
    renderToStaticMarkup(createElement(OtherVisitCharts, { clientId: "client", appointmentId: "visit", others, missing }));
  it("links to the other chart and says what it is", () => {
    const html = render([laser], []);
    expect(words(html)).toContain("This visit also has a laser chart, started");
    expect(html).toContain('href="/clients/client/sessions/l-chart"');
    expect(words(html)).not.toContain("Start");
  });
  it("offers the missing chart through the visit's start page", () => {
    const html = render([], ["laser"]);
    expect(words(html)).toBe("Start a laser chart for this visit");
    expect(html).toContain('href="/clients/client/sessions/new?appointment_id=visit"');
  });
  it("shows nothing when there is no other chart and none to start", () => {
    expect(render([], [])).toBe("");
  });
});

describe("the client's Sessions list", () => {
  const row = (other_charts?: ClientAppointmentTimelineRow["other_charts"]) => ({
    id: "visit", starts_at: "2026-12-12T15:00:00.000Z", ends_at: "2026-12-12T16:00:00.000Z", status: "completed", cancelled_at: null, cancellation_reason: null,
    service: { name: "Hair removal", modality: "electrolysis" }, practitioner: { display_name: "Practitioner" },
    linked_session: { ...laser, charted: true }, other_charts,
  }) as unknown as ClientAppointmentTimelineRow;
  const render = (r: ClientAppointmentTimelineRow) => renderToStaticMarkup(createElement(ClientAppointmentTimeline, { clientId: "client", rows: [r] }));
  it("opens both charts of one visit", () => {
    const html = render(row([{ id: "e-chart", modality: "electrolysis" }]));
    expect(html).toContain('href="/clients/client/sessions/l-chart"');
    expect(html).toContain('href="/clients/client/sessions/e-chart"');
    expect(words(html)).toContain("View electrolysis chart");
  });
  it("shows one button when the visit has one chart", () => {
    expect(words(render(row()))).not.toMatch(/View (electrolysis|laser) chart/);
  });
});

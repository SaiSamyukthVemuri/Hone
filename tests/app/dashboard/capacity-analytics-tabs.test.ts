import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
const h = vi.hoisted(() => ({ role: "owner" }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "p", role: h.role }, studio: { id: "s", timezone: "America/Toronto" } }),
}));
const unknown = { known: false as const, reason: "Synthetic: not known" };
vi.mock("@/lib/dashboard/owner-capacity", () => ({
  getOwnerCapacityBriefing: async () => ({
    timezone: "America/Toronto", todayLocal: "2026-12-13", generatedAt: "2026-12-13T00:00:00Z",
    clients: { totalRecords: unknown, activeTreatment: unknown, activeTreatmentWithoutFutureBooking: unknown, activeTreatmentBasis: "Synthetic basis." },
    rebookingWorklist: unknown, depth: unknown, futureTreatmentMinutes: unknown,
  }),
}));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ href, children, className }: { href: string; children: unknown; className?: string }) =>
    ({ $$typeof: Symbol.for("react.transitional.element"), type: "a", key: null, ref: null, props: { href, className, children }, _owner: null, _store: {} }),
}));
vi.mock("@/lib/retention/follow-up-read", () => ({ loadFollowUps: async () => ({ access: "refused" }) }));
const { default: Page } = await import("@/app/(app)/dashboard/capacity/page");
const render = async () => renderToStaticMarkup((await Page({})) as ReactElement);

const followUp = async () => (await Page({ searchParams: Promise.resolve({ view: "follow-up" }) })) as ReactElement;

describe("the Follow up view of the Capacity page", () => {
  it("is linked from Capacity and replaces the figures", async () => {
    h.role = "owner";
    expect(await render()).toContain('href="/dashboard/capacity?view=follow-up"');
    const { renderToReadableStream } = await import("react-dom/server.browser");
    const html = await new Response(await renderToReadableStream(await followUp())).text();
    expect(html).toContain("Follow up</h1>");
    expect(html).not.toContain("Future treatment booking depth");
  });
  it("is refused to a practitioner like the rest of the page", async () => {
    h.role = "practitioner";
    expect(renderToStaticMarkup(await followUp())).toContain("Only studio owners can see practice capacity.");
  });
});

describe("the Capacity page carries the Analytics tabs, so there is a way back", () => {
  it("shows the Analytics sections with Capacity as the current one", async () => {
    h.role = "owner";
    const html = await render();
    const tabs = html.match(/<ul[^>]*aria-label="Analytics sections"[\s\S]*?<\/ul>/)?.[0] ?? "";
    expect(tabs).not.toBe("");
    expect(tabs).toMatch(/<span aria-current="page"[^>]*>Capacity<\/span>/);
    expect(tabs).toContain('href="/financials/analytics"');
    expect(tabs).toContain('href="/financials/statement"');
    expect(tabs).not.toContain('href="/dashboard/capacity"');
    expect(html).toContain("Practice capacity");
  });

  it("does not show the owner-only Analytics tabs to a practitioner", async () => {
    h.role = "practitioner";
    const html = await render();
    expect(html).not.toContain("Analytics sections");
    expect(html).toContain("Only studio owners can see practice capacity.");
  });
});

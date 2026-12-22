import { createElement } from "react";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: (p: { href: string; className?: string; children?: unknown }) => createElement("a", { href: p.href, className: p.className }, p.children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/components/checkout-button", () => ({
  CheckoutButton: (p: { appointmentId: string; label: string }) => createElement("button", { "data-checkout": p.appointmentId }, p.label),
}));
const h = vi.hoisted(() => ({ role: "owner", team: 2, load: vi.fn(), gate: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: h.gate,
  getPractitionersForStudio: async () => Array.from({ length: h.team }, (_, i) => ({ id: `p${i}` })),
}));
vi.mock("@/lib/closeout/end-of-day-read", () => ({ loadEndOfDay: h.load }));
import EndOfDayPage from "@/app/(app)/dashboard/end-of-day/page";
import { buildEndOfDay, type DayCheck, type DayVisit, type EndOfDayView } from "@/lib/closeout/end-of-day-model";

const NOW = Date.parse("2026-11-02T22:00:00Z");
const visit = (over: Partial<DayVisit> = {}): DayVisit => ({
  appointmentId: "00000000-0000-4000-8000-000000000001",
  status: "completed",
  startsAt: "2026-11-02T15:00:00Z",
  endsAt: "2026-11-02T15:45:00Z",
  client: { id: "c1", displayName: "Ada Example", email: "a@example.test", archived: false, missingDetails: [] },
  service: { name: "Electrolysis", consultation: false },
  practitioner: { id: "p-me", name: "Robin Example" },
  charts: [{ id: "s1", startedAt: "2026-11-02T15:00:00Z", chartedAreas: 1, blockIdsMissingLot: [], aftercareExplainedAt: "x", chartCompletedAt: "x", chartCompletionTracked: true }],
  postcare: { configured: false, sentAt: null, failedAt: null, claimedAt: null, attempts: 0 },
  intake: null,
  formsToSign: 0,
  payment: null,
  hasNextVisit: true,
  ...over,
});
const view = (visits: DayVisit[], over: Partial<EndOfDayView> = {}): EndOfDayView => ({
  ...buildEndOfDay(visits, { nowMs: NOW, todayLocal: "2026-11-02", viewerPractitionerId: "p-me", viewerIsOwner: h.role === "owner", paymentsUsed: true }),
  unchecked: [] as DayCheck[],
  paymentsUsed: true,
  ...over,
});
async function html(sp: Record<string, string> = {}): Promise<string> {
  const page = await EndOfDayPage({ searchParams: Promise.resolve(sp) });
  const { prelude } = await prerender(page);
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  h.role = "owner";
  h.team = 2;
  h.gate.mockReset().mockImplementation(async () => ({ studio: { id: "studio-1", timezone: "America/Toronto", time_format_preference: "24h" }, practitioner: { id: "p-me", role: h.role } }));
  h.load.mockReset().mockImplementation(async () => view([visit()]));
});

describe("who can open it and what is asked for", () => {
  it("goes through the practitioner gate before anything is read, so a receptionist is turned away", async () => {
    h.gate.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(html()).rejects.toThrow("NEXT_REDIRECT");
    expect(h.load).not.toHaveBeenCalled();
  });
  it("an owner starts with everyone, a practitioner with their own visits, both in their own studio", async () => {
    await html();
    expect(h.load.mock.calls[0]![0]).toMatchObject({ studio: { id: "studio-1" }, viewer: { practitionerId: "p-me", isOwner: true }, practitionerFilter: null, day: "2026-11-02" });
    h.role = "practitioner";
    await html({ day: "2026-11-01" });
    expect(h.load.mock.calls[1]![0]).toMatchObject({ viewer: { isOwner: false }, practitionerFilter: "p-me", day: "2026-11-01" });
  });
  it("a studio or a role in the address changes nothing", async () => {
    h.role = "practitioner";
    await html({ studio: "studio-2", role: "owner", isOwner: "true" });
    expect(h.load.mock.calls[0]![0]).toMatchObject({ studio: { id: "studio-1" }, viewer: { isOwner: false } });
  });
});

describe("what the day shows", () => {
  it("groups what is left under its visit, with a link to the exact place", async () => {
    h.load.mockResolvedValue(view([visit({ charts: [{ ...visit().charts[0]!, chartCompletedAt: null, blockIdsMissingLot: ["b7"] }], payment: { state: "chargeable", billed: false, transferPending: false } })]));
    const out = await html();
    expect(out.match(/data-testid="closeout-visit"/g)).toHaveLength(1);
    expect(out).toContain('href="/clients/c1/sessions/s1#finish-appointment"');
    expect(out).toContain('href="/clients/c1/sessions/s1?chart=b7"');
    expect(out).toContain('data-checkout="00000000-0000-4000-8000-000000000001"');
    expect(out).toContain("3 things to do");
    expect(out).toContain("10:00");
    expect(out).not.toContain("Everything is done");
  });
  it("says everything is done only when every check answered", async () => {
    expect(await html()).toContain("Everything is done");
    h.load.mockResolvedValue(view([visit()], { unchecked: ["payments", "intake"] }));
    const out = await html();
    expect(out).toContain("Could not check payments and intake forms");
    expect(out).not.toContain("Everything is done");
  });
  it("does not call a day with a failed check finished anywhere on the page", async () => {
    h.load.mockResolvedValue(view([visit()], { unchecked: ["payments"] }));
    const out = await html();
    expect(out).toContain("Not fully checked");
    expect(out).toContain("Nothing else found");
    expect(out).not.toMatch(/Nothing to do|Nothing left/);
  });
  it.each<[string, Partial<DayVisit>]>([
    ["an unsigned form", { formsToSign: 1 }],
    ["a balance recorded as owing", { payment: { state: "settled_owing", billed: false, transferPending: false } }],
    ["a part payment", { payment: { state: "settled_cash_part", billed: false, transferPending: false } }],
  ])("%s keeps its visit out of the done count", async (_, over) => {
    h.load.mockResolvedValue(view([visit(over)]));
    const out = await html();
    expect(out).toContain("0 of 1 visit done");
    expect(out).toContain('aria-valuenow="0"');
    expect(out).toContain("1 waiting");
    expect(out).toContain("Nothing left to finish. 1 visit is still waiting.");
    expect(out).not.toMatch(/Everything is done|Nothing to do|waiting on someone else/);
  });
  it("counts what is waiting beside what is left to do", async () => {
    h.load.mockResolvedValue(view([visit({ charts: [] }), visit({ appointmentId: "a2", formsToSign: 1 }), visit({ appointmentId: "a3" })]));
    const out = await html();
    expect(out).toContain("1 of 3 visits done");
    expect(out).toContain("1 thing to do, 1 waiting");
    expect(out).not.toContain("Nothing left to finish");
  });
  it("tells an owner that payment was not checked for a visit with no booking, and does not call it all done", async () => {
    const walkIn = visit({ appointmentId: null, status: null, endsAt: null, service: null, practitioner: null });
    h.load.mockImplementation(async () => view([walkIn]));
    const out = await html();
    expect(out).toContain("Payment is not tracked for a visit with no booking.");
    expect(out).toContain("Payment was not checked for 1 visit with no booking.");
    expect(out).toContain("1 payment not checked");
    expect(out).not.toMatch(/Everything is done|Nothing to do|Nothing left</);
    h.role = "practitioner";
    const own = await html();
    expect(own).not.toContain("no booking.");
    expect(own).toContain("Everything is done");
  });
  it("says so far while visits are still to come", async () => {
    h.load.mockResolvedValue(view([visit(), visit({ appointmentId: "a2", status: "confirmed", startsAt: "2026-11-02T22:30:00Z", endsAt: "2026-11-02T23:00:00Z" })]));
    const out = await html();
    expect(out).toContain("Everything is done so far");
    expect(out).toContain("1 visit still to come today");
  });
  it("a day that cannot be loaded is an error, not an empty day", async () => {
    h.load.mockRejectedValue(new Error("x"));
    const out = await html({ day: "2026-11-01" });
    expect(out).toContain("Could not load this day");
    expect(out).toContain("/dashboard/end-of-day?day=2026-11-01");
    expect(out).not.toMatch(/No visits|Everything is done/);
  });
  it("an empty day says so", async () => {
    h.load.mockResolvedValue(view([]));
    expect(await html()).toContain("No visits on this day");
  });
  it("tells a practitioner that the owner checks payments", async () => {
    expect(await html()).not.toContain("The studio owner checks those");
    h.role = "practitioner";
    expect(await html()).toContain("The studio owner checks those");
  });
  it("tells an owner why unpaid visits are not listed", async () => {
    h.load.mockResolvedValue(view([visit()], { paymentsUsed: false }));
    expect(await html()).toContain("has not recorded a payment in Hone");
  });
});

describe("moving around", () => {
  it("keeps the scope between days and stops at today", async () => {
    const past = await html({ day: "2026-11-01", who: "mine" });
    expect(past).toContain('href="/dashboard/end-of-day?day=2026-10-31&amp;who=mine"');
    expect(past).toContain('href="/dashboard/end-of-day?who=mine"');
    expect(past).toContain('href="/dashboard/unfinished?who=mine"');
    expect(await html()).not.toContain("Next day");
  });
  it("says what the list across days holds, and what it does not", async () => {
    const out = await html();
    expect(out).toContain("See charted visits not marked completed, from every day");
    expect(out).toContain("Anything else left is listed only on its own day.");
    expect(out).not.toContain("See visits not finished from every day");
  });
  it("a studio of one has no Mine or Everyone switch", async () => {
    h.team = 1;
    expect(await html()).not.toContain('data-testid="roster-scope"');
  });
});

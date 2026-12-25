// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ load: vi.fn(), soFar: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, className, "aria-current": current }: Record<string, never>) => createElement("a", { href, className, "aria-current": current }, children), useLinkStatus: () => ({ pending: false }) };
});
vi.mock("@/lib/finance/booked-ahead", () => ({ loadBookedAhead: h.load, loadWeekSoFar: h.soFar }));
const { BookedAhead, ThisWeekSoFar } = await import("@/app/(app)/financials/booked-ahead");
const { buildAhead } = await import("@/lib/finance/booked-ahead-model");
const { aheadDays } = await import("@/lib/booking/reporting-period");

const studio = { id: "studio", timezone: "America/Toronto" };
const visit = (id: string, startsAt: string, cents: number | null, practitionerId = "p1") => ({ id, startsAt, clientName: "Client " + id, serviceName: "Laser", practitionerId, price: cents === null ? { known: false as const, why: "none" as const } : { known: true as const, cents } });
const days = aheadDays("2026-12-25", "next");
const loaded = { ok: true, currency: "cad", practitioners: new Map([["p1", "Ana"], ["p2", "Bo"]]), ahead: buildAhead("next", days, [visit("a", "2026-12-28T15:00:00Z", 123456), visit("b", "2026-12-28T14:00:00Z", null, "p2"), visit("c", "2027-01-01T15:00:00Z", null)], studio.timezone) };
const section = async (over = {}) => BookedAhead({ studio, viewerIsOwner: true, week: "next", period: "today", ...over });
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

let host: HTMLElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", "/financials");
  h.load.mockReset().mockResolvedValue(loaded);
  h.soFar.mockReset().mockResolvedValue({ completed: { cents: 30000, withoutPrice: 0 }, collected: { cents: 25000, toCheck: 1 } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("Booked ahead on Financials", () => {
  it("shows the total, seven days and what is left out", async () => {
    const text = words(renderToStaticMarkup((await section())!));
    for (const part of ["Projected service revenue", "Sun, Dec 27, 2026 to Sat, Jan 2, 2027", "$1,234.56 CAD", "3 appointments booked", "2 without a price, not in the amount", "Mon, Dec 28 2 appointments, 1 without a price $1,234.56 CAD", "Tue, Dec 29 No bookings", "Fri, Jan 1 1 appointment, 1 without a price No price"]) expect(text, part).toContain(part);
    expect(text).not.toContain("$0.00");
  });
  it("offers this week and the week after next, and keeps the chosen period below", async () => {
    const html = renderToStaticMarkup((await section({ period: "month" }))!);
    expect(html.match(/href="\/financials[^"]*"/g)).toEqual(['href="/financials?ahead=this&amp;period=month"', 'href="/financials?ahead=next&amp;period=month"', 'href="/financials?ahead=after&amp;period=month"']);
  });
  it("an unreadable read shows no amount", async () => {
    h.load.mockResolvedValue({ ok: false, days });
    const text = words(renderToStaticMarkup((await section())!));
    expect(text).toContain("unavailable, not zero");
    expect(text).not.toMatch(/\$\d/);
  });
  it("shows nothing and reads nothing for anybody but the owner", async () => {
    expect(await section({ viewerIsOwner: false })).toBeNull();
    expect(h.load).not.toHaveBeenCalled();
  });
  it("keeps completed services and money received apart", async () => {
    expect(words(renderToStaticMarkup(await ThisWeekSoFar({ studio, currency: "cad" })))).toBe("This week so far Completed $300.00 CAD Collected for this week's visits $250.00 CAD 1 payment to check, not in the amount");
    h.soFar.mockResolvedValue({ completed: null, collected: null });
    expect(words(renderToStaticMarkup(await ThisWeekSoFar({ studio, currency: null })))).not.toContain("$");
  });
});

describe("a day", () => {
  it("keeps the opened day in the address", async () => {
    const tree = (await section())!;
    await act(async () => root.render(tree));
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent!.includes("Dec 28"))!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await act(async () => button.click());
    expect(window.location.search).toBe("?day=2026-12-28");
  });
  it("is open when the address names it, as after Back or a refresh", async () => {
    window.history.replaceState(null, "", "/financials?ahead=next&day=2026-12-28");
    const html = renderToStaticMarkup((await section())!);
    expect([...html.matchAll(/href="(\/calendar[^"]*)"/g)].map((m) => m[1])).toEqual(["/calendar/b?from=financials&amp;ahead=next&amp;day=2026-12-28", "/calendar/a?from=financials&amp;ahead=next&amp;day=2026-12-28"]);
    expect(words(html)).toContain("9:00 AM Client b Laser, Bo No price");
    expect(words(html)).toContain("10:00 AM Client a Laser, Ana $1,234.56 CAD");
  });
});

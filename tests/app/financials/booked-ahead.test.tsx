// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ load: vi.fn(), soFar: vi.fn(), open: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, className, "aria-current": current }: Record<string, never>) => createElement("a", { href, className, "aria-current": current }, children), useLinkStatus: () => ({ pending: false }) };
});
vi.mock("@/lib/finance/booked-ahead", () => ({ loadBookedAhead: h.load, loadWeekSoFar: h.soFar }));
vi.mock("@/lib/dashboard/open-time", () => ({ loadOpenTime: h.open }));
const { BookedAhead, ThisWeekSoFar } = await import("@/app/(app)/financials/booked-ahead");
const { buildAhead } = await import("@/lib/finance/booked-ahead-model");
const { aheadDays } = await import("@/lib/booking/reporting-period");

const studio = { id: "studio", timezone: "America/Toronto", buffer_minutes: 0, practitioner_capacity_enabled: false, practitioner_capacity_booking_enabled: false } as Parameters<typeof BookedAhead>[0]["studio"];
const visit = (id: string, startsAt: string, cents: number | null, practitionerId = "p1") => ({ id, startsAt, clientName: "Client " + id, serviceName: "Laser", practitionerId, minutes: 90, price: cents === null ? { known: false as const, why: "none" as const } : { known: true as const, cents } });
const days = aheadDays("2026-12-25", "next");
const loaded = { ok: true, currency: "cad", practitioners: new Map([["p1", "Ana"], ["p2", "Bo"]]), ahead: buildAhead("next", days, [visit("a", "2026-12-28T15:00:00Z", 123456), visit("b", "2026-12-28T14:00:00Z", null, "p2"), visit("c", "2027-01-01T15:00:00Z", null)], studio.timezone) };
const section = async (over = {}) => BookedAhead({ studio, viewer: { id: "p1", role: "owner" }, week: "next", period: "today", ...over });
const openWeek = (minutes: number, works = (date: string) => date !== "2026-12-29") => ({ known: true, minutes, firstStart: null, worksThisWeek: days.some(works), days: days.map((date) => ({ date, label: date, minutes: 0, works: works(date) })) });
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

let host: HTMLElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", "/financials");
  h.load.mockReset().mockResolvedValue(loaded);
  h.open.mockReset().mockResolvedValue(openWeek(90));
  h.soFar.mockReset().mockResolvedValue({ completed: { cents: 30000, withoutPrice: 0 }, collected: { cents: 25000, toCheck: 1 } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("Booked ahead on Financials", () => {
  it("shows the total, seven days and what is left out", async () => {
    const text = words(renderToStaticMarkup((await section())!));
    for (const part of ["Projected service revenue", "Sun, Dec 27, 2026 to Sat, Jan 2, 2027", "$1,234.56 CAD", "3 appointments booked", "Uses clients' own prices", "2 without a price, not in the amount", "Mon, Dec 28 2 appointments, 1 without a price $1,234.56 CAD", "Tue, Dec 29 Closed", "Wed, Dec 30 No bookings", "4 h 30 min booked 1 h 30 min open 75% booked", "Fri, Jan 1 1 appointment, 1 without a price No price"]) expect(text, part).toContain(part);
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
  it("hours that cannot be known never hold back the amount", async () => {
    for (const answer of [() => Promise.reject(new Error("no")), async () => ({ known: false, reason: "paused" })]) {
      h.open.mockImplementation(answer);
      const text = words(renderToStaticMarkup((await section())!));
      expect(text).toContain("$1,234.56 CAD");
      expect(text).toContain("Hours not available");
      expect(text).not.toContain("%");
      expect(text).toContain("Tue, Dec 29 No bookings");
    }
  });
  it("own hours on one shared calendar are not available, never the studio's hours", async () => {
    const text = words(renderToStaticMarkup((await section({ studio: { ...studio, practitioner_hours_enabled: true } }))!));
    for (const part of ["$1,234.56 CAD", "Hours not available", "Tue, Dec 29 No bookings"]) expect(text, part).toContain(part);
    expect(text).not.toMatch(/Closed|%/);
    expect(h.open).not.toHaveBeenCalled();
    const ownCalendars = { ...studio, practitioner_hours_enabled: true, practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true };
    expect(words(renderToStaticMarkup((await section({ studio: ownCalendars }))!))).toContain("75% booked");
  });
  it("a week off is closed and has no share", async () => {
    h.load.mockResolvedValue({ ...loaded, ahead: buildAhead("next", days, [], studio.timezone) });
    h.open.mockResolvedValue(openWeek(0, () => false));
    const html = renderToStaticMarkup((await section())!);
    expect(html).not.toContain("booked-hours");
    expect(words(html)).toContain("Sun, Dec 27 Closed");
  });
  it("asks the booking engine for the days on the page, for everyone", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-25T19:00:00Z") });
    try { await section(); } finally { vi.useRealTimers(); }
    expect(h.open).toHaveBeenCalledWith({ id: "p1", role: "owner" }, studio, "everyone", new Date("2026-12-25T19:00:00Z"), days);
  });
  it("shows nothing and reads nothing for anybody but the owner", async () => {
    expect(await section({ viewer: { id: "p2", role: "practitioner" } })).toBeNull();
    expect(h.load).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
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
    expect(words(html)).toContain("9:00 AM Client b Laser, 1 h 30 min, Bo No price");
    expect(words(html)).toContain("10:00 AM Client a Laser, 1 h 30 min, Ana $1,234.56 CAD");
  });
});

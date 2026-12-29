// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ count: vi.fn(), load: vi.fn(), soFar: vi.fn(), open: vi.fn(), role: "owner" }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, className, "aria-current": current }: Record<string, never>) => createElement("a", { href, className, "aria-current": current }, children), useLinkStatus: () => ({ pending: false }) };
});
vi.mock("@/lib/finance/booked-ahead", () => ({ loadNextWeekCount: h.count, loadBookedAhead: h.load, loadWeekSoFar: h.soFar }));
vi.mock("@/lib/dashboard/open-time", () => ({ loadOpenTime: h.open }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: h.role }, studio }) }));
const { BookedAhead, ThisWeekSoFar } = await import("@/app/(app)/financials/overview/booked-ahead");
const { ProjectedRevenueRow } = await import("@/app/(app)/dashboard/projected-revenue-row");
const { showProjectedRevenueAction } = await import("@/app/(app)/dashboard/projected-revenue-action");
const { buildAhead } = await import("@/lib/finance/booked-ahead-model");
const { aheadDays } = await import("@/lib/booking/reporting-period");

const studio = { id: "studio", timezone: "America/Toronto", buffer_minutes: 0, practitioner_capacity_enabled: false, practitioner_capacity_booking_enabled: false } as Parameters<typeof BookedAhead>[0]["studio"];
const visit = (id: string, startsAt: string, cents: number | null, practitionerId = "p1") => ({ id, startsAt, clientName: "Client " + id, serviceName: "Laser", practitionerId, minutes: 90, price: cents === null ? { known: false as const, why: "none" as const } : { known: true as const, cents } });
const days = aheadDays("2026-12-25", "next");
const loaded = { ok: true, currency: "cad", practitioners: new Map([["p1", "Ana"], ["p2", "Bo"]]), ahead: buildAhead("next", days, [visit("a", "2026-12-28T15:00:00Z", 123456), visit("b", "2026-12-28T14:00:00Z", null, "p2"), visit("c", "2027-01-01T15:00:00Z", null)], studio.timezone) };
const section = async (over = {}) => BookedAhead({ studio, viewer: { id: "p1", role: "owner" }, week: "next", ...over });
const openWeek = (minutes: number, works = (date: string) => date !== "2026-12-29") => ({ known: true, minutes, firstStart: null, worksThisWeek: days.some(works), days: days.map((date) => ({ date, label: date, minutes: 0, works: works(date) })) });
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

let host: HTMLElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.role = "owner";
  window.history.replaceState(null, "", "/financials/overview");
  h.count.mockReset().mockResolvedValue({ visits: loaded.ahead.visits, minutes: loaded.ahead.minutes });
  h.load.mockReset().mockResolvedValue(loaded);
  h.open.mockReset().mockResolvedValue(openWeek(90));
  h.soFar.mockReset().mockResolvedValue({ completed: { cents: 30000, withoutPrice: 0 }, collected: { cents: 25000, toCheck: 1 } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const labels = (html: string) => [...html.matchAll(/<(button|div)[^>]*aria-label="([^"]*, \w+ \d+: [^"]*)"/g)].map((m) => `${m[1]} ${m[2]!.replace(/&#x27;/g, "'")}`);

describe("projected revenue on the Business overview", () => {
  it("one card: amount, appointments, share, hours and seven columns, of which only booked days can be pressed", async () => {
    const html = renderToStaticMarkup((await section())!);
    const text = words(html);
    for (const part of ["Projected revenue", "Dec 27 to Jan 2", "$1,234.56 CAD", "3 appointments , 2 no price", "75% booked", "4 h 30 booked, 1 h 30 open", "Rest of this week", "Next week", "Week after"]) expect(text, part).toContain(part);
    expect(labels(html)).toEqual([
      "div Sunday, December 27: No bookings",
      "button Monday, December 28: 2 appointments, 1 without a price, $1,234.56 CAD",
      "div Tuesday, December 29: Closed",
      "div Wednesday, December 30: No bookings",
      "div Thursday, December 31: No bookings",
      "button Friday, January 1: 1 appointment, 1 without a price, No price",
      "div Saturday, January 2: No bookings",
    ]);
    expect(text).not.toContain("Client a");
    expect(text).not.toContain("$0");
  });
  it("offers the three weeks as addresses", async () => {
    const html = renderToStaticMarkup((await section())!);
    expect(html.match(/href="\/financials[^"]*"/g)).toEqual(["this", "next", "after"].map((w) => `href="/financials/overview?ahead=${w}"`));
  });
  it("no appointments is one line with the open hours, without columns", async () => {
    h.load.mockResolvedValue({ ...loaded, ahead: buildAhead("next", days, [], studio.timezone) });
    h.open.mockResolvedValue(openWeek(2400));
    const html = renderToStaticMarkup((await section())!);
    expect(words(html)).toContain("No appointments booked for these days. 40 h open.");
    expect(html).not.toContain("<li");
    expect(words(html)).not.toMatch(/\$|%/);
    h.open.mockResolvedValue(openWeek(0, () => false));
    expect(words(renderToStaticMarkup((await section())!))).toContain("for these days. Closed.");
    h.open.mockResolvedValue({ known: false, reason: "paused" });
    expect(words(renderToStaticMarkup((await section())!))).toMatch(/for these days\.$/);
  });
  it("this week keeps seven columns: the days gone by are named Past and hold nothing", async () => {
    const left = aheadDays("2026-12-25", "this");
    h.load.mockResolvedValue({ ...loaded, ahead: buildAhead("this", left, [visit("d", "2026-12-26T15:00:00Z", 8000)], studio.timezone) });
    const html = renderToStaticMarkup((await section({ week: "this" }))!);
    expect(labels(html).map((l) => l.split(": ")[1])).toEqual(["Past", "Past", "Past", "Past", "Past", "No bookings", "1 appointment, $80.00 CAD"]);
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
      const html = renderToStaticMarkup((await section())!);
      expect(words(html)).toContain("$1,234.56 CAD");
      expect(words(html)).toContain("Hours not available");
      expect(words(html)).not.toContain("%");
      expect(labels(html)).toContain("div Tuesday, December 29: No bookings");
    }
  });
  it("own hours on one shared calendar are not available, never the studio's hours", async () => {
    const text = words(renderToStaticMarkup((await section({ studio: { ...studio, practitioner_hours_enabled: true } }))!));
    for (const part of ["$1,234.56 CAD", "Hours not available"]) expect(text, part).toContain(part);
    expect(text).not.toMatch(/Closed|%/);
    expect(h.open).not.toHaveBeenCalled();
    const ownCalendars = { ...studio, practitioner_hours_enabled: true, practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true };
    expect(words(renderToStaticMarkup((await section({ studio: ownCalendars }))!))).toContain("Hours not available");
    expect(h.open).not.toHaveBeenCalled();
    const studioCalendars = { ...ownCalendars, practitioner_hours_enabled: false };
    expect(words(renderToStaticMarkup((await section({ studio: studioCalendars }))!))).toContain("75% booked");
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
    expect(words(renderToStaticMarkup(await ThisWeekSoFar({ studio, currency: "cad" })))).toBe("Completed so far $300.00 CAD Collected for this week's visits $250.00 CAD , 1 payment to check, not in the amount");
    h.soFar.mockResolvedValue({ completed: null, collected: { cents: 1000, refunds: { paid: 1750, returned: 750 }, toCheck: 0 } });
    const text = words(renderToStaticMarkup(await ThisWeekSoFar({ studio, currency: "usd" })));
    expect(text).toContain("Gross collected $17.50 USD Refunded $7.50 USD Net collected for this week's visits $10.00 USD");
    h.soFar.mockResolvedValue({ completed: null, collected: null });
    expect(words(renderToStaticMarkup(await ThisWeekSoFar({ studio, currency: null })))).not.toContain("$");
  });
});

describe("a day", () => {
  const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent!).startsWith(label))!.click());
  it("opens on a press, keeps itself in the address, and closes on the next press", async () => {
    const tree = (await section())!;
    await act(async () => root.render(tree));
    await press("Monday");
    expect(window.location.search).toBe("?day=2026-12-28");
    window.history.replaceState(null, "", "/financials/overview?day=2026-12-28");
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(tree));
    expect(host.querySelector('[aria-expanded="true"]')!.getAttribute("aria-label")).toContain("Monday");
    await press("Monday");
    expect(window.location.search).toBe("");
  });
  it("is open when the address names it, as after Back or a refresh", async () => {
    window.history.replaceState(null, "", "/financials/overview?ahead=next&day=2026-12-28");
    const html = renderToStaticMarkup((await section())!);
    expect([...html.matchAll(/href="(\/calendar[^"]*)"/g)].map((m) => m[1])).toEqual(["/calendar/b?from=overview&amp;ahead=next&amp;day=2026-12-28", "/calendar/a?from=overview&amp;ahead=next&amp;day=2026-12-28"]);
    expect(words(html)).toContain("9:00 AM Client b Laser, 1 h 30 min, Bo No price");
    expect(words(html)).toContain("10:00 AM Client a Laser, 1 h 30 min, Ana $1,234.56 CAD");
  });

  describe("on the dashboard, which clients can see", () => {
    const row = async () => (await ProjectedRevenueRow({ studio, viewer: { id: "p1", role: h.role } }))!;
    it("starts covered: no amount in the page or in what the server hands to the browser", async () => {
      const element = await row();
      expect(h.load).not.toHaveBeenCalled();
      expect(h.count).toHaveBeenCalledOnce();
      for (const sent of [JSON.stringify(element.props), renderToStaticMarkup(element)]) {
        expect(sent).toContain("3 appointments");
        expect(sent).not.toMatch(/1,234|1234|123456|CAD|cents|Client a/i);
      }
      expect(words(renderToStaticMarkup(element))).toContain("Amounts are covered, because clients can see this screen.");
    });
    it("Show brings the amount and the bars, without names or pressable days, and Hide takes them away", async () => {
      const element = await row();
      await act(async () => root.render(element));
      await press("Show");
      expect(host.textContent).toContain("$1,234.56 CAD");
      expect(host.querySelectorAll("li")).toHaveLength(7);
      expect(host.textContent).toContain("2 without a price");
      expect(host.querySelectorAll("li button")).toHaveLength(0);
      expect(host.innerHTML).not.toContain("Client a");
      await press("Hide");
      expect(host.innerHTML).not.toMatch(/1,234|CAD/);
    });
    it("covers the amount again when the page is left, so the browser's Back never brings it back", async () => {
      const element = await row();
      await act(async () => root.render(element));
      await press("Show");
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(host.innerHTML).not.toMatch(/1,234|CAD/);
      expect(window.location.search).toBe("");
    });
    it("a failed read keeps it covered and says so", async () => {
      const element = await row();
      await act(async () => root.render(element));
      h.load.mockResolvedValue({ ok: false, days });
      await press("Show");
      expect(host.textContent).toContain("Could not load the amount just now. Try again.");
    });
    it("the server answers owners only, and sends no client", async () => {
      expect(JSON.stringify(await showProjectedRevenueAction("studio"))).not.toContain("Client a");
      h.load.mockClear();
      expect(h.count).not.toHaveBeenCalled();
      expect(await showProjectedRevenueAction("another")).toBeNull();
      h.role = "practitioner";
      expect(await showProjectedRevenueAction("studio")).toBeNull();
      expect(await ProjectedRevenueRow({ studio, viewer: { id: "p1", role: "practitioner" } })).toBeNull();
      expect(h.load).not.toHaveBeenCalled();
    });
  });
});

import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "owner", money: vi.fn(), unpaid: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({ default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never), useLinkStatus: () => ({ pending: false }) }));
vi.mock("@/app/(app)/financials/booked-ahead", () => ({ BookedAhead: () => null, BookedAheadPending: () => null }));
vi.mock("@/lib/finance/practice-money", () => ({ loadPracticeMoneyFigures: h.money }));
vi.mock("@/lib/dashboard/unpaid-attention", () => ({ loadUnpaidAttention: h.unpaid, UNPAID_DEFAULT_WINDOW_DAYS: 90 }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: vi.fn(async () => ({ practitioner: { role: h.role }, studio: { id: "studio-1", timezone: "America/Toronto" } })),
}));
vi.mock("@/lib/supabase/server", () => {
  const query: Record<string, unknown> = {};
  for (const op of ["select", "eq", "gte", "lt", "order"]) query[op] = () => query;
  query.range = async () => ({ data: [], error: null, count: 0 });
  return { createClient: vi.fn(async () => ({ from: () => query })) };
});

const FinancialsPage = (await import("@/app/(app)/financials/page")).default;
const { PracticeFigures } = await import("@/app/(app)/financials/practice-figures");

async function resolve(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (el.type === PracticeFigures) return resolve(await PracticeFigures(el.props as never));
  if (el.props.children === undefined) return el;
  const children = await resolve(el.props.children);
  return createElement(el.type as never, { ...el.props, key: el.key } as never, ...(Array.isArray(children) ? children : [children]) as never[]);
}
const screen = async (searchParams: Record<string, string> = {}) =>
  renderToStaticMarkup((await resolve(await FinancialsPage({ searchParams: Promise.resolve(searchParams) }))) as ReactElement);
const figure = (html: string, label: string) => new RegExp(`>${label}</span><span[^>]*>([^<]*)<`).exec(html)?.[1];

const MONEY = { period: "today", periodLabel: "today", livemode: true, bookedValueCents: 30000, completedValueCents: 18000, bookedWithoutPrice: 0, completedWithoutPrice: 0, charged: 2, refunds: 3 };
const visit = (id: string, clientName: string, balance: unknown) => ({ appointmentId: id, clientId: `c-${id}`, clientName, endsAt: "2026-11-01T15:00:00Z", balance });
const OWED = {
  ok: true, windowDays: 90, notReturned: 0, unlisted: 0,
  items: [
    visit("a1", "Bo Client", { kind: "owed", outstandingCents: 14450, currency: "cad" }),
    visit("a2", "Cy Client", { kind: "unavailable" }),
  ],
};

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
  h.role = "owner";
  h.money.mockReset().mockResolvedValue(MONEY);
  h.unpaid.mockReset().mockResolvedValue(OWED);
});

describe("every figure taken off the dashboard has a home on the owner's Financials page", () => {
  it("says Part paid with the total, the confirmed amount paid and the balance, and nothing extra on an unpaid visit", async () => {
    const partPaid = { totalCents: 11300, paidCents: 5000, owedCents: 6300, waivedCents: 0, returnedCents: 0, unconfirmedCents: 0 };
    const owed = (id: string, outstandingCents: number, part: unknown) => ({ ...visit(id, "Bo Client", { kind: "owed", outstandingCents, currency: "cad" }), partPaid: part });
    h.unpaid.mockResolvedValue({ ...OWED, items: [owed("a1", 6300, partPaid)] });
    expect(await screen()).toContain("Part paid · Total $113.00 CAD · Paid $50.00 CAD · Remaining balance $63.00 CAD");
    h.unpaid.mockResolvedValue({ ...OWED, items: [owed("a1", 11300, null)] });
    expect(await screen()).not.toContain("Part paid");
  });

  it("shows booked and completed service value, and the charged and refund counts, under their old names", async () => {
    const html = await screen();
    expect(figure(html, "Booked service value")).toBe("$300.00");
    expect(figure(html, "Completed service value")).toBe("$180.00");
    expect(figure(html, "Payments charged")).toBe("2");
    expect(figure(html, "Refunds")).toBe("3");
    expect(html).toContain("Values are based on booked service prices, not collected live payments.");
    expect(html).toContain('href="/financials/books#service-value"');
  });

  it.each([["today"], ["week"], ["month"]])("reads the %s figures for the signed-in owner's studio", async (period) => {
    await screen({ period });
    expect(h.money).toHaveBeenCalledWith("studio-1", "America/Toronto", period, { viewerIsOwner: true });
  });

  it("names test payments as test payments", async () => {
    h.money.mockResolvedValue({ ...MONEY, livemode: false });
    const html = await screen();
    expect(figure(html, "Live payments")).toBe("Off");
    expect(figure(html, "Test payments")).toBe("Available");
    expect(figure(html, "Collected revenue")).toBe("Not enabled yet");
    expect(figure(html, "Test payments charged")).toBe("2");
    expect(figure(html, "Test refunds")).toBe("3");
    expect(html).not.toContain(">Payments charged<");
  });

  it("lists what is still owed per client and visit, with the way to open the visit", async () => {
    const html = await screen({ period: "week" });
    expect(html).toMatch(/<h2[^>]*>Outstanding payments<\/h2>/);
    expect(html).toContain("Bo Client");
    expect(html).toContain("2026-11-01");
    expect(html).toContain("$144.50 CAD");
    expect(html).toContain('href="/calendar/a1"');
    expect(html).toContain("Amount unavailable");
    expect(html).toContain("Visits finished in the last 90 days");
    expect(html).toContain('href="/financials?period=week&amp;unpaid=all"');
    expect(h.unpaid).toHaveBeenCalledWith(expect.objectContaining({ studioId: "studio-1", viewerIsOwner: true, windowDays: 90 }));
  });

  it("can list every finished visit with a balance, and says when the list is cut", async () => {
    h.unpaid.mockResolvedValue({ ...OWED, windowDays: null, notReturned: 4, unlisted: 2 });
    const html = await screen({ period: "week", unpaid: "all" });
    expect(h.unpaid).toHaveBeenCalledWith(expect.objectContaining({ windowDays: null }));
    expect(html).toContain("All finished visits with a balance");
    expect(html).toContain("2 finished visits have no price or payment detail Hone can verify, so they are not listed.");
    expect(html).toContain("this may not be everything");
    expect(html).toContain('href="/financials?period=week"');
  });

  it("follows the same switch the dashboard's unpaid list follows", async () => {
    vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "false");
    const html = await screen();
    expect(html).not.toContain("practice-still-owed");
    expect(h.unpaid).not.toHaveBeenCalled();
    expect(figure(html, "Booked service value")).toBe("$300.00");
  });
});

describe("a figure that could not be read is never shown as zero", () => {
  it("says how many visits have no price, beside the value that leaves them out", async () => {
    h.money.mockResolvedValue({ ...MONEY, bookedWithoutPrice: 2, completedWithoutPrice: 1 });
    const html = await screen();
    expect(figure(html, "Booked service value")).toBe("$300.00");
    expect(html).toContain("2 visits have no price and are left out.");
    expect(html).toContain("1 visit has no price and is left out.");
    h.money.mockResolvedValue(MONEY);
    expect(await screen()).not.toContain("no price");
  });

  it("shows no amount when no visit has a price", async () => {
    h.money.mockResolvedValue({ ...MONEY, bookedValueCents: null, completedValueCents: null, bookedWithoutPrice: 1, completedWithoutPrice: 1 });
    const html = await screen();
    expect(figure(html, "Booked service value")).toBe("Not available");
    expect(figure(html, "Completed service value")).toBe("Not available");
  });

  it("says so, and the rest of the page still shows", async () => {
    h.money.mockRejectedValue(new Error("Failed to load practice money figures"));
    h.unpaid.mockRejectedValue(new Error("42501"));
    const html = await screen();
    expect(html.match(/These figures are unavailable, not zero\./g)).toHaveLength(3);
    expect(html).not.toMatch(/\$\d/);
    expect(html).toContain("The calendar");
  });
});

describe("owner only", () => {
  it("a team member sees none of it and no money is read", async () => {
    h.role = "practitioner";
    const html = await screen();
    expect(html).toContain("Only the studio owner can see studio financials.");
    expect(html).not.toMatch(/service value|\$\d/i);
    expect(renderToStaticMarkup((await PracticeFigures({ studio: { id: "s", timezone: "UTC" }, viewerIsOwner: false, period: "today", owedAll: false })) as never)).toBe("");
    expect(h.money).not.toHaveBeenCalled();
    expect(h.unpaid).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";
import type { Book, MoneyEntry } from "@/lib/admin/business/definitions";
import type { RawParams } from "@/lib/admin/business/period";

const H = vi.hoisted(() => ({ order: [] as string[], refuse: false, book: null as unknown, sample: null as unknown, audit: [] as Record<string, unknown>[], rpc: [] as [string, unknown][], inserted: [] as [string, unknown][], reviews: null as unknown, fail: false, answers: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/revenue", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: () => undefined }), redirect: (to: string) => { throw new Error("REDIRECT " + to); } }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => { H.order.push("admin"); if (H.refuse) throw new Error("NEXT_NOT_FOUND"); return { id: "operator", email: "op@example.test" }; } }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (row: Record<string, unknown>) => { H.audit.push(row); } }));
vi.mock("@/lib/admin/business/book-reads", () => ({
  pageClock: async () => { H.order.push("clock"); return new Date("2026-12-24T21:00:00.000Z"); },
  loadBook: async () => { H.order.push("book"); return { book: H.book, sample: H.sample, sampleGap: null }; },
}));
vi.mock("@/lib/admin/business/tax-review-reads", () => ({ loadTaxReviews: async () => { H.order.push("reviews"); return H.reviews; } }));
vi.mock("@/lib/admin/platform-fee", () => ({ loadExemptStudios: async () => { H.order.push("exempt"); return null; } }));
vi.mock("@/app/admin/revenue/exempt-studios", () => ({ ExemptStudios: () => "EXEMPT" }));
vi.mock("@/app/admin/taxes/collection", () => ({ TaxCollection: () => "COLLECTION" }));
vi.mock("@/lib/admin/console-reads", () => ({ readHeldPurchases: async () => { H.order.push("held"); return H.fail ? null : []; }, readSubscriptions: async () => [] }));
vi.mock("@/lib/admin/held", () => ({ readUnfinishedHeld: async () => [], studiosToLink: async () => [] }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc: async (name: string, args: unknown) => { H.rpc.push([name, args]); return H.fail ? { data: null, error: { code: "57014" } } : { data: H.answers[name] ?? true, error: null }; },
  from: (table: string) => ({ insert: async (row: unknown) => { H.inserted.push([table, row]); return { error: H.fail ? { code: "57014" } : null }; } }),
}) }));

const { sampleReviews } = await import("@/lib/admin/business/tax-reviews");
const pages = {
  revenue: (await import("@/app/admin/revenue/page")).default, subscriptions: (await import("@/app/admin/subscriptions/page")).default,
  taxes: (await import("@/app/admin/taxes/page")).default, users: (await import("@/app/admin/users/page")).default,
};
const { GET: revenueCsv } = await import("@/app/admin/revenue/export.csv/route");
const { GET: taxCsv } = await import("@/app/admin/taxes/export.csv/route");
const { reviewInvoiceAction, reviewRegistrationAction } = await import("@/app/admin/taxes/review-actions");

const sample = buildSample();
const live = (over: Partial<Book> = {}): Book => ({ ...sample.book, mode: "live", ...over });
const entry = (over: Partial<MoneyEntry> = {}): MoneyEntry => ({ id: "e", kind: "payment", source: "subscription", studioId: sample.book.studios[0]!.id, at: "2026-12-10T15:00:00Z", currency: "USD", totalCents: 5537, taxCents: 637, taxes: [{ place: "CA-BC", tax: "PST", cents: 637 }], taxOff: false, record: "in_unit", settled: true, ...over });
beforeEach(() => {
  Object.assign(H, { order: [], refuse: false, book: sample.book, sample, audit: [], rpc: [], inserted: [], reviews: { ...sampleReviews(sample.book, sample), sample: true }, fail: false, answers: {} });
});
async function show(name: keyof typeof pages, params: RawParams = {}): Promise<{ doc: Document; text: string }> {
  const element = await pages[name]({ searchParams: Promise.resolve(params) }) as ReactNode;
  const doc = new DOMParser().parseFromString(renderToStaticMarkup(createElement("main", null, element)), "text/html");
  return { doc, text: doc.body.textContent! };
}
const has = (text: string, parts: string[]) => { for (const part of parts) expect(text, part).toContain(part); };

describe.each(Object.keys(pages) as (keyof typeof pages)[])("%s", (name) => {
  it("checks the operator before it reads anything", async () => {
    await show(name);
    expect(H.order[0]).toBe("admin");
    Object.assign(H, { order: [], refuse: true });
    await expect(show(name)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(H.order).toEqual(["admin"]);
  });
  it("never shows zero for what could not be read", async () => {
    Object.assign(H, { book: live({ unread: ["money", "subscriptions", "people"], entries: [], changes: [], people: null }), sample: null, reviews: { invoices: null, registrations: null, sample: false } });
    const { doc, text } = await show(name);
    expect(doc.querySelector('[role="alert"]')!.textContent).toContain("Could not read");
    expect([...doc.querySelectorAll("dl")][0]!.textContent).toContain("Unknown");
    expect([...doc.querySelectorAll("dl")][0]!.textContent).not.toMatch(/\$0(?![.\d])/);
    expect(text).not.toContain("NaN");
  });
});

describe.each(["never", "failed"] as const)("sample off, comparison with Stripe: %s, and nothing recorded", (state) => {
  const said: Record<Exclude<keyof typeof pages, "users">, string[]> = {
    revenue: ["No transactions in this period", "No net collections", "0 paying on", "$0"], subscriptions: ["0 paying", "No paying studios", "None", "No studio paid at the start", "No studios under", "0 joined", "0 studios"],
    taxes: ["No tax was collected", "None open", "has been reviewed", "$0"],
  };
  const empty = (compared: Book["compared"]) => Object.assign(H, { book: live({ entries: [], changes: [], costs: [], studios: [], compared }), sample: null, reviews: { invoices: [], registrations: [], sample: false }, answers: { hone_studio_card_volume: [{ currency: "USD", payments: 1, cents: 100, studios: 1 }] } });
  it("Studio users needs no comparison: people and studios are Hone's own record", async () => {
    Object.assign(H, { book: live({ changes: [], compared: { state, at: null, coversFrom: null } }), sample: null });
    const { text } = await show("users");
    has(text, ["89 studios", "248", "200 active in 30 days"]);
    expect(text).toContain("No payment on record");
  });
  it.each(Object.keys(said) as (keyof typeof said)[])("%s says unknown, never zero and never done", async (name) => {
    empty({ state, at: null, coversFrom: null });
    const { text } = await show(name);
    expect(text).toContain("Not confirmed with Stripe yet");
    for (const part of said[name]) expect(text, part).not.toContain(part);
    empty({ state: "ok", at: "2026-12-24T12:00:00.000Z", coversFrom: null });
    const after = await show(name);
    expect(after.text).not.toContain("Not confirmed with Stripe yet");
    expect(said[name].some((part) => after.text.includes(part))).toBe(true);
  });
});

it("the list of invoices without tax is empty for sure only after a comparison", async () => {
  const { InvoicesView } = await import("@/app/admin/taxes/invoices/invoices-view");
  const list = (known: boolean) => renderToStaticMarkup(createElement(InvoicesView, { invoices: [], sample: false, known, live: true }));
  expect(list(true)).toContain("Nothing to review.");
  expect(list(false)).toContain("Unknown. Not confirmed with Stripe yet.");
  expect(list(false)).not.toContain("Nothing to review.");
});

describe("Revenue", () => {
  it("shows the approved figures and says what is left out", async () => {
    has((await show("revenue")).text, ["$5,080", "$4,320", "85% of net collections", "$760", "15% of net collections", "$100", "Already deducted", "$1,550", "Last six days", "+13.1%", "−$80", "−$20", "The payment itself belongs to the studio and is never counted as revenue."]);
  });
  it("shows the card payments of studios apart, in the chosen currency, and never inside Hone revenue", async () => {
    Object.assign(H, { book: live({ entries: [entry()] }), sample: null, answers: { hone_studio_card_volume: [{ currency: "CAD", payments: 9, cents: 1, studios: 1 }, { currency: "USD", payments: 3, cents: "1234500", studios: 2 }] } });
    const { doc, text } = await show("revenue");
    has(text, ["$12,345", "3 card payments at 2 studios", "It is not Hone revenue"]);
    expect(doc.querySelectorAll("dl")[0]!.textContent).not.toContain("12,345");
    expect(H.rpc.at(-1)).toEqual(["hone_studio_card_volume", { p_live: true, p_from: "2026-12-01T05:00:00.000Z", p_to: "2026-12-25T05:00:00.000Z" }]);
    H.fail = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    has((await show("revenue")).text, ["Unknown. It could not be read."]);
  });
  it("finds a studio, a source and returned money, and keeps the period on every link", async () => {
    const { doc, text } = await show("revenue", { period: "30d", way: "back" });
    has(text, ["Refund", "Fee returned"]);
    const links = [...doc.querySelectorAll('nav[aria-label="Filter transactions"] a')].map((a) => a.getAttribute("href")!);
    expect(links.every((href) => href.includes("period=30d"))).toBe(true);
    expect((await show("revenue", { q: "nobody at all" })).text).toContain("Nothing fits this search.");
  });
  it("shows more studios in the one table, sorts all of them, and keeps the other filters", async () => {
    const first = await show("revenue", { period: "30d", source: "subscription" });
    const table = (doc: Document) => doc.querySelectorAll('table[aria-label^="Revenue by studio"]');
    expect(table(first.doc)).toHaveLength(1);
    expect(table(first.doc)[0]!.querySelectorAll("tbody tr")).toHaveLength(10);
    const more = [...first.doc.querySelectorAll("a")].find((a) => a.textContent === "Show 25 more")!.getAttribute("href")!;
    expect(more).toBe("/admin/revenue?period=30d&source=subscription&rows=35");
    const { doc } = await show("revenue", Object.fromEntries(new URL(more, "https://x.test").searchParams));
    expect(table(doc)).toHaveLength(1);
    expect(table(doc)[0]!.querySelectorAll("thead tr")).toHaveLength(1);
    expect(table(doc)[0]!.querySelectorAll("tbody tr")).toHaveLength(35);
    const kept = [...doc.querySelectorAll('form[action="/admin/revenue#by-studio"] input[type="hidden"]')].map((i) => i.getAttribute("name"));
    expect(kept).toEqual(["period", "source"]);
    expect((await show("revenue", { studio: "nobody" })).doc.querySelector('a[href="/admin/studios?q=nobody"]')).not.toBeNull();
  });
  it("a fee whose return was not checked is not a final figure", async () => {
    Object.assign(H, { book: live({ entries: [entry({ source: "platform_fee", settled: false, totalCents: 50, taxCents: 0, taxes: [] })] }), sample: null });
    expect((await show("revenue")).text).toContain("1 record not complete");
  });
  it("never adds CAD to USD", async () => {
    Object.assign(H, { book: live({ entries: [entry(), entry({ id: "cad", currency: "CAD", totalCents: 99_900, taxCents: 0, taxes: [] })] }), sample: null });
    const usd = await show("revenue");
    expect(usd.text.replace("Hone also collected $999 CAD in this period.", "")).not.toContain("$999");
    expect(usd.text).toContain("Hone also collected $999 CAD in this period.");
    expect((await show("revenue", { currency: "CAD" })).text).toContain("$999");
  });
});

describe("Subscriptions", () => {
  it("shows the approved figures, rates and movement", async () => {
    has((await show("subscriptions")).text, ["$4,400", "62 paying studios in USD", "94% of paying studios", "Still active", "Paying studios lost in Dec", "3.3% paid studio churn", "33 × $99", "23 × $49", "6 × $1", "4 joined and 2 left this month.", "84 studios", "Ends Dec 27", "Solo · $1 offer"]);
  });
  it.each([["past_due", 2, "Payment failed"], ["paused", 3, "Paused"], ["free", 17, "Free access"], ["ending", 4, "Ends "], ["renewing", 25, "Renews "], ["left", 2, "Cancelled"], ["trial", 3, "Free until "], ["internal", 1, "Hone's own"]])("the tab %s lists its %i studios", async (group, count, word) => {
    const { doc, text } = await show("subscriptions", { show: group });
    expect(doc.querySelectorAll("#studios tbody tr")).toHaveLength(count);
    expect(text).toContain(word);
  });
  it("payments on hold show only when there are any, and an unread list is said", async () => {
    Object.assign(H, { book: live(), sample: null });
    expect((await show("subscriptions")).text).not.toContain("on hold");
    H.fail = true;
    expect((await show("subscriptions")).text).toContain("The payments on hold could not be read");
  });
});

describe("Taxes", () => {
  it("shows the approved figures, never an amount remitted, and never a registration it was not told", async () => {
    const { text, doc } = await show("taxes");
    has(text, ["$412", "$26", "$386", "—", "No filing data", "Region A", "51%", "$197", "5 open", "Review 5 invoices", "Registration unverified"]);
    expect(doc.querySelector<HTMLButtonElement>("button[disabled]")!.textContent).toBe("Confirm registration to continue");
    expect(text).not.toContain("COLLECTION");
  });
  it("one place shows the tax of that place only", async () => {
    Object.assign(H, { book: live({ entries: [entry(), entry({ id: "tx", totalCents: 5300, taxCents: 400, taxes: [{ place: "US-TX", tax: "Sales tax", cents: 400 }] })] }), sample: null, reviews: { invoices: [], registrations: [], sample: false } });
    expect((await show("taxes", { place: "CA" })).doc.querySelector("dl")!.textContent).toContain("$6.37");
    has((await show("taxes")).text, ["$10.37", "British Columbia", "Texas", "COLLECTION", "None open"]);
  });
  it("shows only the end of a registration number", async () => {
    H.reviews = { ...sampleReviews(sample.book, sample), registrations: [{ place: "CA", entity: "Example Entity Inc.", type: "GST/HST", number: "000000000RT0001", effectiveOn: "2027-01-01", confirmedWith: "Accountant", at: SAMPLE_NOW }], sample: true };
    const { text, doc } = await show("taxes");
    has(text, ["Details confirmed Dec 24", "Example Entity Inc.", "•••• 0001"]);
    expect(doc.documentElement.outerHTML).not.toContain("000000000RT0001");
  });
});

describe("Studio users", () => {
  it("counts people by role and studios by use, without a name or an address", async () => {
    const { text, doc } = await show("users");
    has(text, ["248", "200 active in 30 days", "Owners"]);
    const tabs = [...doc.querySelectorAll('#studios nav[aria-label="Studios"] a')].map((a) => a.textContent!);
    expect(tabs).toEqual(["All89", "Paid62", "Complimentary16", "Legacy0", "Inactive6", "None of these5", "Used in 30 days78", "New4"]);
    has(text, ["with no subscription and no accepted agreement", "Studio users counts the people of all 89 studios, also suspended and archived ones. Overview and Subscriptions count the 84 with a subscription or free access"]);
    expect(text).not.toContain("@");
  });
  it("shows what a group means when it is chosen, and says why a studio fits no group", async () => {
    const { text, doc } = await show("users", { show: "other" });
    expect(doc.querySelector('#studios nav a[aria-current="true"]')!.textContent).toBe("None of these5");
    has(text, ["The row says which.", "Billing paused", "Payment more than 7 days late"]);
    has((await show("users", { show: "paid" })).text, ["A studio that pays stays in Paid", "With a failed payment it counts for seven days."]);
  });
});

describe("the exports", () => {
  const get = (path: string) => new Request("https://admin.example.test" + path);
  it("follow the filters, are on the audit log and are never cached", async () => {
    const response = await revenueCsv(get("/admin/revenue/export.csv?way=back"));
    const lines = (await response.text()).trim().split("\n");
    expect([response.headers.get("Cache-Control"), response.headers.get("Content-Disposition")]).toEqual(["no-store", 'attachment; filename="hone-transactions-2026-12-01-to-2026-12-24-USD-sample.csv"']);
    expect(lines).toHaveLength(5);
    expect(lines.slice(1).every((line) => line.endsWith("Sample"))).toBe(true);
    expect(H.audit).toMatchObject([{ action: "hone_business_exported", outcome: "succeeded", metadata: { name: "hone-transactions", currency: "USD" } }]);
  });
  it("the revenue file adds up to the figure on the page", async () => {
    const [head, ...lines] = (await (await revenueCsv(get("/admin/revenue/export.csv"))).text()).trim().split("\n").map((line) => line.split(","));
    const at = head!.indexOf("Hone revenue");
    expect(Math.round(lines.reduce((sum, line) => sum + Number(line[at]) * 100, 0))).toBe(508_000);
  });
  it("the tax summary has one line for each place and a total, and says that filing is not known", async () => {
    const text = await (await taxCsv(get("/admin/taxes/export.csv"))).text();
    expect(text).toContain("Total,,USD,412,26,386,No filing data,Yes,Sample");
    expect(text.match(/Region [ABC]/g)!.length).toBeGreaterThanOrEqual(3);
    const records = await (await taxCsv(get("/admin/taxes/export.csv?records=1&place=Region%20C"))).text();
    expect(records).toContain("Region C");
    expect(records).not.toContain("Region A");
  });
  it("refuse anyone else before a read, and give no file from half a read", async () => {
    H.refuse = true;
    await expect(revenueCsv(get("/admin/revenue/export.csv"))).rejects.toThrow("NEXT_NOT_FOUND");
    expect(H.order).toEqual(["admin"]);
    Object.assign(H, { refuse: false, book: live({ unread: ["money"] }), sample: null });
    expect((await taxCsv(get("/admin/taxes/export.csv"))).status).toBe(503);
    expect(H.audit).toEqual([]);
  });
});

describe("the reviews", () => {
  const form = (values: Record<string, string>) => { const f = new FormData(); for (const [key, value] of Object.entries(values)) f.set(key, value); return f; };
  const invoice = () => (H.reviews as { invoices: { invoice: string }[] }).invoices[0]!.invoice;
  const details = { place: "CA", entity: "Example Entity Inc.", type: "GST/HST", number: "000000000RT0001", confirmedWith: "Accountant", effectiveOn: "2027-01-01", confirmed: "yes" };
  it("a sample review stays in the sample, a real one goes to the real record", async () => {
    expect(await reviewInvoiceAction(null, form({ invoice: invoice(), outcome: "no_correction" }))).toMatchObject({ ok: true });
    expect([H.rpc.map(([name]) => name), H.inserted]).toEqual([["keep_hone_sample_review"], []]);
    H.reviews = { ...(H.reviews as object), sample: false };
    H.rpc = [];
    expect(await reviewInvoiceAction(null, form({ invoice: invoice(), outcome: "needs_correction", note: "Ask about June" }))).toMatchObject({ ok: true });
    expect([H.rpc, H.inserted]).toEqual([[], [["hone_invoice_tax_reviews", { invoice_id: invoice(), outcome: "needs_correction", note: "Ask about June", actor_user_id: "operator" }]]]);
  });
  it("refuses an invoice that is not in the list, an unknown answer and a correction without a note", async () => {
    for (const values of [{ invoice: "in_other", outcome: "corrected" }, { invoice: invoice(), outcome: "paid" }, { invoice: invoice(), outcome: "needs_correction" }]) expect(await reviewInvoiceAction(null, form(values))).toMatchObject({ ok: false });
    expect([H.rpc, H.inserted, H.audit]).toEqual([[], [], []]);
  });
  it("saves confirmed registration details, and keeps the number out of the audit log", async () => {
    await expect(reviewRegistrationAction(null, form(details))).rejects.toThrow("REDIRECT /admin/taxes?registration=CA");
    expect(H.rpc).toMatchObject([["keep_hone_sample_review", { p_kind: "registration_review", p_id: "CA" }]]);
    expect(H.audit).toMatchObject([{ action: "tax_registration_reviewed", outcome: "succeeded", targetId: "CA" }]);
    expect(JSON.stringify(H.audit)).not.toContain("RT0001");
  });
  it.each([["place", ""], ["entity", " "], ["number", ""], ["effectiveOn", "2027-02-31"], ["confirmed", ""]])("asks for %s", async (field, value) => {
    expect(await reviewRegistrationAction(null, form({ ...details, [field]: value }))).toMatchObject({ ok: false, field });
    expect(H.rpc).toEqual([]);
  });
  it("says when nothing was saved", async () => {
    H.fail = true;
    expect(await reviewInvoiceAction(null, form({ invoice: invoice(), outcome: "corrected" }))).toEqual({ ok: false, message: "This could not be saved. Nothing changed. Try again." });
    expect(H.audit).toMatchObject([{ outcome: "failed" }]);
  });
  it("nobody but the operator can save", async () => {
    H.refuse = true;
    await expect(reviewInvoiceAction(null, form({}))).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(reviewRegistrationAction(null, form(details))).rejects.toThrow("NEXT_NOT_FOUND");
    expect(H.order).toEqual(["admin", "admin"]);
  });
});

import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "owner", loads: [] as unknown[][], statementReads: 0 }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({}), usePathname: () => "/financials/statement", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: h.role }, studio: { id: "studio-a", name: "Synthetic Studio", timezone: "America/Toronto" } }) }));
vi.mock("@/lib/billing/deposit-read", () => ({ loadDeposits: async (...a: unknown[]) => { h.loads.push(a); return { access: "refused" }; }, loadDeposit: async (...a: unknown[]) => { h.loads.push(a); return { access: "refused" }; } }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => { h.statementReads += 1; return { ok: false, reason: "missing" }; } }));
vi.mock("@/lib/finance/statement-read", () => ({ loadStatementView: async () => ({ access: "granted", ok: false, reason: "read_failed" }) }));
vi.mock("@/app/(app)/financials/statements/finder-data", () => ({ loadFinderState: async () => ({ state: "unavailable" }) }));

import { DepositView } from "@/app/(app)/financials/statement/deposits/[depositId]/deposit-view";
import DepositPage from "@/app/(app)/financials/statement/deposits/[depositId]/page";
import { DepositsListView } from "@/app/(app)/financials/statement/deposits/deposits-screen";
import StatementPage from "@/app/(app)/financials/statement/page";
import { StatementsTabs } from "@/app/(app)/financials/statements/statements-chrome";
import { checkAgainstHone, depositOwnEntries, explainDeposit, parseDepositEntry, parseDepositHead, type HoneMoneyRecord } from "@/lib/billing/deposit";
import type { DepositRead } from "@/lib/billing/deposit-read";
import { FAKE_DEPOSIT_ENTRIES, FAKE_DEPOSITS } from "@/lib/stripe/e2e-fake-deposits";

const heads = FAKE_DEPOSITS.map((p) => parseDepositHead(p as never)!);
const headOf = (id: string) => heads.find((d) => d.id === id)!;
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const REC = (cents: number, over: Partial<HoneMoneyRecord> = {}): HoneMoneyRecord => ({ sourceId: "", cents, currency: "cad", state: "done", clientId: "c1", ...over });

function explained(id: string, records: Map<string, HoneMoneyRecord> | null, copies = 1): DepositRead {
  const raw = FAKE_DEPOSIT_ENTRIES[id]!.map((e) => parseDepositEntry(e as never)!);
  const read = Array.from({ length: copies }, (_, i) => raw.map((e) => (i === 0 ? e : { ...e, id: `${e.id}_${i}` }))).flat();
  const head = headOf(id);
  const entries = depositOwnEntries(head, read);
  return { access: "granted", ok: true, testMode: false, head, detail: { explanation: explainDeposit(head, read), entries, check: records ? checkAgainstHone(entries, records) : null, clientOf: { ch_synth_e1: { id: "c1", displayName: "Sample Client One" } } } };
}
const view = (read: DepositRead, page = 1) => renderToStaticMarkup(createElement(DepositView, { read, timezone: "America/Toronto", page, month: "2026-10", depositId: "po_synth_everyday" }));
const EVERYDAY = new Map([["ch_synth_e1", REC(11_300)], ["ch_synth_e2", REC(8_000)], ["ch_synth_e3", REC(14_125)], ["re_synth_e4", REC(6_000)]]);

beforeEach(() => {
  h.role = "owner";
  h.loads.length = 0;
  h.statementReads = 0;
  vi.stubEnv("HONE_STRIPE_DEPOSITS_ENABLED", "true");
});

describe("the explanation of one deposit", () => {
  it("shows each line, zero unresolved, the deposit, and that it matches Hone", () => {
    const t = text(view(explained("po_synth_everyday", EVERYDAY)));
    expect(t).toContain("$263.65 CAD Adds up to the cent");
    expect(t).toContain("Client payments (3) $334.25");
    expect(t).toContain("Refunds (1) -$60.00");
    expect(t).toContain("Processing fees -$10.60");
    expect(t).toContain("Adjustments $0.00");
    expect(t).toContain("Unresolved $0.00");
    expect(t).toContain("Deposit $263.65");
    expect(t).toContain("Every payment and refund matches Hone (4).");
    expect(t).toContain("Deposits are not new income.");
  });

  it("shows the unresolved amount with a reason for every part of it", () => {
    const t = text(view(explained("po_synth_open", new Map([["ch_synth_o1", REC(11_300)], ["ch_synth_o2", REC(5_000)]]))));
    expect(t).toContain("$140.00 CAD Unresolved");
    expect(t).toContain("Unresolved -$17.67");
    expect(t).toContain("Stripe added an entry Hone does not recognize (climate order purchase). -$15.00");
    expect(t).toContain("Stripe's entries add up to $142.67, not to the deposit. -$2.67");
    expect(t).not.toContain("Adds up");
  });

  it("lists each payment that differs from Hone, and never calls that settled", () => {
    const t = text(view(explained("po_synth_everyday", new Map([...EVERYDAY, ["ch_synth_e1", REC(11_000)]].filter(([k]) => k !== "ch_synth_e3") as Array<[string, HoneMoneyRecord]>))));
    expect(t).toContain("Adds up, 2 to check");
    expect(t).toContain("2 matched. 2 need a look.");
    expect(t).toContain("Hone recorded $110.00.");
    expect(t).toContain("Hone has no record of this payment, so it is not in your Hone income.");
    expect(t).not.toContain("matches Hone");
  });

  it("a failed comparison is said, not shown as a match", () => {
    const t = text(view(explained("po_synth_everyday", null)));
    expect(t).toContain("Not checked against Hone");
    expect(t).toContain("Hone's own payment records could not be read.");
  });

  it("a failed comparison never calls an unresolved deposit complete", () => {
    const t = text(view(explained("po_synth_open", null)));
    expect(t).toContain("$140.00 CAD Unresolved");
    expect(t).toContain("The amounts above come from Stripe and are not affected.");
    expect(t).not.toContain("complete");
  });

  it("a refund waiting for the owner says so, and never that Hone has no record", () => {
    const t = text(view(explained("po_synth_everyday", new Map([...EVERYDAY, ["re_synth_e4", REC(6_000, { state: "to_confirm" })]]))));
    expect(t).toContain("Adds up, 1 to check");
    expect(t).toContain("Hone knows about this refund. It does not count as done until you confirm it on the visit.");
    expect(t).not.toContain("no record");
  });

  it("a refund that failed after this deposit is explained, not counted as a problem", () => {
    const t = text(view(explained("po_synth_everyday", new Map([...EVERYDAY, ["re_synth_e4", REC(6_000, { state: "failed" })]]))));
    expect(t).toContain("Adds up to the cent");
    expect(t).toContain("Every payment and refund matches Hone (4).");
    expect(t).toContain("This refund later failed. The money comes back in a later deposit.");
    expect(t).not.toMatch(/to check|need(s)? a look/);
  });

  it("one refund of a fully refunded payment is explained without claiming it is missing", () => {
    const t = text(view(explained("po_synth_everyday", new Map([...EVERYDAY, ["re_synth_e4", REC(0, { cents: null, state: "payment_refunded" })]]))));
    expect(t).toContain("Adds up to the cent");
    expect(t).toContain("Hone shows this payment as fully refunded, but has no separate record of this refund.");
  });

  it("a failed refund says what Hone shows instead", () => {
    const failure = (state: HoneMoneyRecord["state"]) => text(view(explained("po_synth_dispute", new Map([["ch_synth_d1", REC(11_300)], ["ch_synth_d2", REC(9_000)], ["re_synth_d4", REC(5_000, { state })]]))));
    expect(failure("done")).toContain("This refund failed, but Hone still shows it as done.");
    expect(failure("done")).not.toContain("does not show this refund as done");
    expect(failure("not_done")).toContain("This refund failed, but Hone has not recorded that yet.");
    expect(failure("payment_refunded")).toContain("This refund failed. Hone shows the payment as fully refunded, so check that the client got the money another way.");
  });

  it("a deposit Stripe does not list, or is still working out, shows no made-up lines", () => {
    const manual = text(view({ access: "granted", ok: true, testMode: false, head: headOf("po_synth_manual"), detail: null }));
    expect(manual).toContain("the full $300.00 CAD is unresolved");
    const waiting = text(view({ access: "granted", ok: true, testMode: false, head: headOf("po_synth_waiting"), detail: null }));
    expect(waiting).toContain("Not ready yet");
    for (const t of [manual, waiting]) expect(t).not.toMatch(/Client payments|\$0\.00/);
  });

  it("a refused deposit says the money is not in the bank", () => {
    expect(text(view(explained("po_synth_failed", new Map([["ch_synth_f1", REC(8_000)]]))))).toContain("Your bank refused this deposit.");
  });

  it("read failures, missing deposits and very large ones show no figure they cannot stand behind", () => {
    expect(text(view({ access: "granted", ok: false, reason: "read_failed" }))).toContain("No figure is shown");
    expect(text(view({ access: "granted", ok: false, reason: "not_found" }))).toContain("Deposit not found.");
    expect(text(view({ access: "granted", ok: false, reason: "too_many_entries", head: headOf("po_synth_everyday") }))).toContain("The full $263.65 CAD is unresolved here.");
    expect(view({ access: "refused" })).toBe("");
  });

  it("long deposits are paged, and a client opens their statement", () => {
    const read = explained("po_synth_everyday", EVERYDAY, 10);
    const first = view(read);
    expect(text(first)).toContain("1 to 25 of 40");
    expect(first).toContain("/financials/statement/deposits/po_synth_everyday?month=2026-10&amp;page=2");
    expect(first).toContain("/financials/statements/c1?month=2026-10&amp;view=history");
    expect(text(view(read, 2))).toContain("26 to 40 of 40");
  });
});

describe("the list of deposits", () => {
  const list = (over: object, after: string | null = null) => renderToStaticMarkup(createElement(DepositsListView, { read: { access: "granted", ok: true, deposits: heads, unreadable: 0, next: null, testMode: false, ...over } as never, month: "2026-10", after }));

  it("each deposit opens its explanation, with its status in words", () => {
    const html = list({ next: "po_synth_failed" });
    for (const d of heads) expect(html).toContain(`href="/financials/statement/deposits/${d.id}?month=2026-10"`);
    const t = text(html);
    expect(t).toContain("Expected Dec 17, 2026 On the way");
    expect(t).toContain("Arrived Dec 14, 2026 Paid $263.65 CAD");
    expect(t).toContain("Refused by the bank");
    expect(html).toContain("view=deposits&amp;month=2026-10&amp;after=po_synth_failed");
    expect(list({}, "po_x")).toContain('href="/financials/statement?view=deposits&amp;month=2026-10"');
  });

  it("empty, unreadable and disconnected each say so", () => {
    expect(text(list({ deposits: [] }))).toContain("No deposits yet.");
    const bad = text(list({ deposits: [], unreadable: 2 }));
    expect(bad).toContain("2 deposits on this page could not be read");
    expect(bad).not.toContain("No deposits yet.");
    const off = renderToStaticMarkup(createElement(DepositsListView, { read: { access: "granted", ok: false, reason: "not_connected" }, month: "2026-10", after: null }));
    expect(off).toContain('href="/settings/payments"');
  });
});

describe("the switch and the owner", () => {
  const tabs = () => renderToStaticMarkup(createElement(StatementsTabs, { active: "studio", month: "2026-12" as never }));
  const statement = (view?: string) => StatementPage({ searchParams: Promise.resolve({ view }) }) as Promise<ReactElement>;
  const page = (depositId: string) => DepositPage({ params: Promise.resolve({ depositId }), searchParams: Promise.resolve({}) }) as Promise<ReactElement>;

  it("off: no tab, the statement stays the statement, and a deposit address is not found", async () => {
    vi.stubEnv("HONE_STRIPE_DEPOSITS_ENABLED", "");
    expect(tabs()).not.toContain("Deposits");
    await statement("deposits");
    expect(h.statementReads).toBe(1);
    await expect(page("po_synth_everyday")).rejects.toThrow("NOT_FOUND");
  });

  it("on: the tab opens the deposits without reading the month's statement", async () => {
    expect(tabs()).toContain('href="/financials/statement?view=deposits&amp;month=2026-12"');
    await statement("deposits");
    expect(h.statementReads).toBe(0);
  });

  it("the month the owner was looking at survives Deposits, one deposit and the way back", async () => {
    const html = renderToStaticMarkup(await (DepositPage({ params: Promise.resolve({ depositId: "po_synth_everyday" }), searchParams: Promise.resolve({ month: "2026-10" }) }) as Promise<ReactElement>));
    for (const href of ["/financials/statement?month=2026-10", "/financials/statements?month=2026-10", "/financials/statement?view=deposits&amp;month=2026-10"]) expect(html).toContain(`href="${href}"`);
    expect(html.match(/view=deposits&amp;month=2026-10/g)).toHaveLength(2);
  });

  it("a practitioner gets the owner-only sentence and nothing is read", async () => {
    h.role = "practitioner";
    expect(text(renderToStaticMarkup(await statement("deposits")))).toContain("Only the studio owner");
    expect(text(renderToStaticMarkup(await page("po_synth_everyday")))).toContain("Only the studio owner");
    expect(h.loads).toEqual([]);
  });

  it("an address that is not a deposit is not found", async () => {
    await expect(page("ch_1")).rejects.toThrow("NOT_FOUND");
  });
});

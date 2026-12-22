// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ identity: vi.fn(), load: vi.fn(), segment: null as string | null }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  useSelectedLayoutSegment: () => h.segment,
}));
vi.mock("next/link", async () => {
  const { createElement: el } = await import("react");
  return { default: ({ href, children, ...rest }: { href: string; children: unknown } & Record<string, unknown>) => el("a", { href, ...rest }, children as never), useLinkStatus: () => ({ pending: false }) };
});
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: h.identity }));
vi.mock("@/lib/finance/reimbursement-receipt-read", () => ({ loadReimbursementReceipt: h.load }));

import ClientStatementLayout from "@/app/(app)/financials/statements/[clientId]/layout";
import ReimbursementReceiptPage from "@/app/(app)/financials/statements/[clientId]/reimbursement/page";
import type { ReimbursementReceipt, ReimbursementVisit } from "@/lib/finance/reimbursement-receipt";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const FLAG = "HONE_REIMBURSEMENT_RECEIPT_ENABLED";
const who = (role: string) => ({ practitioner: { id: "p1", role }, studio: { id: "s1", name: "Studio One", timezone: "America/Toronto" } });
const visit = (id: string, over: Partial<ReimbursementVisit> = {}): ReimbursementVisit => ({
  appointmentId: id, localDate: "2026-03-10", serviceName: "Electrolysis", bookedMinutes: 60, practitioners: [{ id: "p1", name: "Practitioner One" }],
  payments: [{ label: "Cash", cents: 11300 }], refundedCents: 0, earlierRefundCents: 0, waivedCents: 0, paidCents: 11300, taxCents: 1300, taxRegistration: "TX-871", ...over,
});
const receipt = (over: Partial<ReimbursementReceipt> = {}): ReimbursementReceipt => ({
  studio: { name: "Studio One", legalName: "Studio One Inc.", address: "1 Example Street", contactEmail: "owner@example.com" },
  client: { id: "c1", documentName: "Adaline Record", dateOfBirth: "1990-05-04" },
  range: { startLocal: "2026-01-01", endLocalInclusive: "2026-12-22" }, preparedOn: "2026-12-22",
  visits: [visit("a1"), visit("a2", { localDate: "2026-04-10", paidCents: 5000, payments: [{ label: "Card", cents: 7000 }], refundedCents: 2000, taxCents: null, taxRegistration: null })],
  leftOut: [{ appointmentId: "a3", localDate: "2026-05-01", why: "Payment not confirmed" }], ...over,
});
const page = (search: Record<string, string> = {}) => ReimbursementReceiptPage({ params: Promise.resolve({ clientId: "c1" }), searchParams: Promise.resolve(search) });
const layout = async () => renderToStaticMarkup(createElement("div", null, await ClientStatementLayout({ children: "STATEMENT", params: Promise.resolve({ clientId: "c1" }) })));

let cleanup: (() => void) | null = null;
let draw: (node: ReactElement) => void;
const show = async (search: Record<string, string>) => {
  const node = (await page(search)) as ReactElement;
  act(() => draw(node));
};
async function mount(): Promise<HTMLElement> {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  draw = (node) => root.render(node);
  await show({});
  cleanup = () => { act(() => root.unmount()); el.remove(); };
  return el;
}
const paper = (el: HTMLElement) => {
  const copy = el.querySelector("article")!.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[data-print-hide]").forEach((n) => n.remove());
  return copy.textContent ?? "";
};
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const field = (el: HTMLElement, label: string) => [...el.querySelectorAll("label")].find((l) => l.textContent?.includes(label))!.querySelector("input")!;

beforeEach(() => {
  vi.stubEnv(FLAG, "true");
  h.segment = null;
  h.identity.mockResolvedValue(who("owner"));
  h.load.mockResolvedValue({ ok: true, currency: "cad", receipt: receipt() });
});
afterEach(() => { cleanup?.(); cleanup = null; vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("the switch and who may open it", () => {
  it("does not exist unless the switch is exactly true", async () => {
    for (const value of ["", "1", "TRUE", "false"]) {
      vi.stubEnv(FLAG, value);
      await expect(page()).rejects.toThrow("NOT_FOUND");
      expect(await layout()).toBe("<div>STATEMENT</div>");
    }
    expect(h.identity).toHaveBeenCalledTimes(8);
    expect(h.load).not.toHaveBeenCalled();
  });
  it("refuses staff who are not the owner, reads nothing and shows them no link", async () => {
    h.identity.mockResolvedValue(who("practitioner"));
    expect(renderToStaticMarkup(await page())).toContain("Only the studio owner can see statements.");
    expect(h.load).not.toHaveBeenCalled();
    expect(await layout()).toBe("<div>STATEMENT</div>");
  });
  it("links from the client statement, and not from its print or receipt pages", async () => {
    expect(await layout()).toContain('href="/financials/statements/c1/reimbursement"');
    h.segment = "print";
    expect(await layout()).toBe("<div>STATEMENT</div>");
  });
});

describe("the receipt", () => {
  it("prints the studio, the client's document name, each visit and the total", async () => {
    const text = paper(await mount());
    for (const part of ["Studio One", "Studio One Inc.", "1 Example Street", "Adaline Record", "Practitioner One", "Mar 10, 2026", "Electrolysis, 60 min booked", "Cash $113.00", "Includes $13.00 tax", "Refunded $20.00", "Total paid, 2 visits", "$163.00 CAD"]) expect(text).toContain(part);
    expect(text).toContain("This is a receipt, not an insurance claim. The insurer decides what it will pay.");
  });
  it.each([
    ["Electrolysis 60 min", false],
    ["60-minute electrolysis", false],
    ["Electrolysis 45 min", true],
    ["Electrolysis 160 min", true],
  ])("says the booked length once: %s", async (serviceName, said) => {
    h.load.mockResolvedValue({ ok: true, currency: "cad", receipt: receipt({ visits: [visit("a1", { serviceName, bookedMinutes: 60 })] }) });
    const text = paper(await mount());
    expect(text).toContain(serviceName);
    expect(text.includes(", 60 min booked")).toBe(said);
  });
  it("keeps the left-out visits and the date of birth off the paper until asked", async () => {
    const el = await mount();
    expect(el.textContent).toContain("Payment not confirmed");
    expect(paper(el)).not.toMatch(/Payment not confirmed|May 4, 1990/);
    act(() => field(el, "date of birth").click());
    expect(paper(el)).toContain("Date of birth: May 4, 1990");
  });
  it("prints the typed licence and member numbers", async () => {
    const el = await mount();
    type(field(el, "Licence or registration number"), " EL-100 ");
    type(field(el, "member number"), "M-200");
    expect(paper(el)).toContain("Licence or registration number: EL-100");
    expect(paper(el)).toContain("Plan or member number: M-200");
  });
  it("keeps what the owner typed when the dates change, even through dates with nothing to show", async () => {
    const el = await mount();
    type(field(el, "Licence or registration number"), "EL-100");
    type(field(el, "member number"), "M-200");
    act(() => field(el, "date of birth").click());
    const lastYear = { from: "2025-01-01", to: "2025-12-31" };
    for (const result of [{ ok: true, currency: "cad", receipt: receipt({ visits: [], leftOut: [] }) }, { ok: false, refusal: "unavailable" }, { ok: true, currency: "cad", receipt: receipt({ visits: [visit("b1", { localDate: "2025-03-10" })] }) }]) {
      h.load.mockResolvedValue(result);
      await show(lastYear);
      if (!result.ok || result.receipt?.visits.length === 0) expect(el.querySelector("article")).toBeNull();
    }
    for (const part of ["Mar 10, 2025", "Licence or registration number: EL-100", "Plan or member number: M-200", "Date of birth: May 4, 1990"]) expect(paper(el)).toContain(part);
  });
  it("starts blank for another client", async () => {
    const el = await mount();
    type(field(el, "member number"), "M-200");
    const other = (await ReimbursementReceiptPage({ params: Promise.resolve({ clientId: "c2" }), searchParams: Promise.resolve({}) })) as ReactElement;
    act(() => draw(other));
    expect(paper(el)).not.toContain("M-200");
  });
  it("prints the tax registration beside the studio only while a visit with tax is on the receipt", async () => {
    const el = await mount();
    expect(paper(el)).toContain("Tax registration: TX-871");
    act(() => el.querySelector<HTMLInputElement>("tbody input[type=checkbox]")!.click());
    expect(paper(el)).not.toContain("TX-871");
  });
  it("names everyone the charts name, asks the owner to check, and says so when no name is saved", async () => {
    h.load.mockResolvedValue({ ok: true, currency: "cad", receipt: receipt({ visits: [visit("a1", { practitioners: [{ id: "p1", name: "Practitioner One" }, { id: "p2", name: "Practitioner Two" }] }), visit("a2", { practitioners: [] })] }) });
    const el = await mount();
    expect(paper(el)).toContain("Practitioner One, Practitioner Two");
    expect(paper(el)).toContain("Practitioner name not recorded");
    expect(el.textContent).toContain("The charts for this visit name more than one practitioner. Check them before you print.");
    expect(paper(el)).not.toContain("Check them before you print");
    expect(field(el, "Licence or registration number, Practitioner Two")).toBeTruthy();
  });
  it("takes an unticked visit off the paper and out of the total, and cannot print an empty receipt", async () => {
    const el = await mount();
    const boxes = [...el.querySelectorAll<HTMLInputElement>("tbody input[type=checkbox]")];
    act(() => boxes[1].click());
    expect(paper(el)).toContain("Total paid, 1 visit$113.00 CADIncludes $13.00 tax");
    expect(paper(el)).not.toContain("Apr 10, 2026");
    act(() => boxes[0].click());
    const print = [...el.querySelectorAll("button")].find((b) => b.textContent === "Print or save as PDF")!;
    expect(print.disabled).toBe(true);
  });
  it("points to Settings when the studio address is missing", async () => {
    h.load.mockResolvedValue({ ok: true, currency: "cad", receipt: receipt({ studio: { name: "Studio One", legalName: null, address: null, contactEmail: null } }) });
    expect((await mount()).querySelector('a[href="/settings/studio/details"]')).not.toBeNull();
  });
  it("shows an empty state, and a plain message for each refusal, with no receipt", async () => {
    h.load.mockResolvedValue({ ok: true, currency: "cad", receipt: receipt({ visits: [], leftOut: [] }) });
    expect(renderToStaticMarkup(await page())).toContain("No paid visits in these dates");
    for (const refusal of ["not_found", "bad_range", "currency_unknown", "too_many", "unavailable"]) {
      h.load.mockResolvedValue({ ok: false, refusal });
      const out = renderToStaticMarkup(await page());
      expect(out, refusal).toContain('role="alert"');
      expect(out, refusal).not.toContain("<article");
    }
  });
});

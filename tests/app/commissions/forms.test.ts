// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AVA, BEN } from "./fixture";

const h = vi.hoisted(() => ({ save: vi.fn(), finalize: vi.fn(), pay: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, refresh: h.refresh }) }));
vi.mock("@/app/(app)/settings/team/commissions/actions", () => ({ saveAgreementAction: (x: unknown) => h.save(x) }));
vi.mock("@/app/(app)/financials/commissions/actions", () => ({ finalizeStatementAction: (x: unknown) => h.finalize(x), recordPaymentAction: (...x: unknown[]) => h.pay(...x), addAdjustmentAction: vi.fn(), voidPaymentAction: vi.fn() }));
const { AgreementEditor } = await import("@/app/(app)/settings/team/commissions/AgreementEditor");
const { MarkPaid } = await import("@/app/(app)/financials/commissions/forms");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => { for (const f of Object.values(h)) f.mockReset(); h.save.mockResolvedValue({ ok: true }); });
afterEach(async () => { await act(async () => root?.unmount()); document.body.replaceChildren(); });
async function mount(node: ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(node));
}
const all = <T extends HTMLElement>(css: string) => [...document.querySelectorAll<T>(css)];
const press = async (name: string) => { const b = all<HTMLButtonElement>("button").filter((x) => x.textContent === name).at(-1); if (!b) throw new Error(`No button ${name}`); await act(async () => b.click()); };
const field = (label: string) => all<HTMLLabelElement>("label").find((l) => l.textContent!.startsWith(label))!.querySelector<HTMLInputElement>("input, select")!;
const type = (label: string, value: string) => act(async () => {
  const el = field(label);
  Object.getOwnPropertyDescriptor(el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const tick = (label: string) => act(async () => field(label).click());
const alert = () => document.querySelector('[role="alert"]')?.textContent;

const services = [{ id: "s1", name: "Electrolysis 60", active: true }, { id: "s2", name: "Consultation", active: true }];
const base = {
  who: BEN, personName: "Ben Test", people: [{ value: AVA, name: "Ava Test" }, { value: BEN, name: "Ben Test" }], first: false, version: 0, initialRules: null, defaultFrom: "2026-05-01", minFrom: null, countsFrom: "2026-01-01", services, currency: "cad" as const, names: { [BEN]: "Ben Test" },
};
const percent = (bps: number) => ({ type: "percent" as const, bps });

describe("setting a commission", () => {
  it("needs one number, covers every service, and returns to the table", async () => {
    await mount(createElement(AgreementEditor, { ...base, first: true }));
    await type("Commission", "45");
    await press("Save");
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[0][0]).toMatchObject({ who: BEN, version: 0, from: "2026-05-01", to: null, first: true, confirmed: false, rules: [{ id: "all", for: { all: true }, pay: percent(4500) }] });
    expect(h.push).toHaveBeenCalledWith("/financials/commissions");
  });
  it("can cover only the chosen services, and nothing else then earns", async () => {
    await mount(createElement(AgreementEditor, base));
    await type("Commission", "45");
    await tick("All services");
    await press("Save");
    expect(alert()).toBe("Choose at least one service.");
    expect(h.save).not.toHaveBeenCalled();
    await tick("Electrolysis 60");
    await press("Save");
    expect(h.save.mock.calls[0][0].rules).toEqual([{ id: "chosen", for: { services: ["s1"] }, pay: percent(4500) }, { id: "all", for: { all: true }, pay: { type: "none" } }]);
  });
  it("refuses an empty or impossible rate", async () => {
    await mount(createElement(AgreementEditor, base));
    for (const x of ["", "120", "abc"]) {
      await type("Commission", x);
      await press("Save");
      expect(alert()).toBe("Enter a rate between 0% and 100%.");
    }
    expect(h.save).not.toHaveBeenCalled();
  });
  it("opens a rate for chosen services in the short form, and one with steps under more conditions", async () => {
    await mount(createElement(AgreementEditor, { ...base, initialRules: [{ id: "x", for: { services: ["s2"] }, pay: percent(1000) }, { id: "all", for: { all: true }, pay: { type: "none" } }] }));
    expect(field("Commission").value).toBe("10");
    expect(field("Consultation").checked).toBe(true);
    expect(field("Electrolysis 60").checked).toBe(false);
  });
  it("keeps what was typed when the conditions are opened, and saves an end date", async () => {
    await mount(createElement(AgreementEditor, base));
    await type("Commission", "30");
    await press("More conditions");
    expect(field("Rate (%)").value).toBe("30");
    await type("Ends", "2026-06-30");
    expect(all("button").some((b) => b.textContent === "Fewer conditions")).toBe(false);
    await press("Save");
    expect(h.save.mock.calls[0][0]).toMatchObject({ to: "2026-06-30", rules: [{ for: { all: true }, pay: percent(3000) }] });
  });
  it("never hides conditions that are in use", async () => {
    await mount(createElement(AgreementEditor, { ...base, initialRules: [{ id: "all", for: { all: true }, pay: { type: "tiers", tiers: [{ from_cents: 0, bps: 4000 }, { from_cents: 500000, bps: 4500 }] } }] }));
    expect(all("button").map((b) => b.textContent)).not.toContain("Fewer conditions");
    expect(document.body.textContent).toContain("45% above $5,000.00 in a month");
  });
  it("asks before an amount already earned changes, then saves once", async () => {
    h.save.mockResolvedValueOnce({ ok: false, effects: [{ practitioner: BEN, visits: 2, before: 3500, after: 5000, currency: "cad" }] });
    await mount(createElement(AgreementEditor, { ...base, version: 2 }));
    await type("Commission", "50");
    await press("Save");
    expect(document.body.textContent).toContain("Ben Test: 2 visits, from $35.00 to $50.00");
    expect(h.push).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')!.click());
    expect(h.save.mock.calls[1][0]).toMatchObject({ confirmed: true, version: 2, request: h.save.mock.calls[0][0].request });
    expect(h.push).toHaveBeenCalledTimes(1);
  });
  it("switches to another person", async () => {
    await mount(createElement(AgreementEditor, base));
    await type("Practitioner", AVA);
    expect(h.push).toHaveBeenCalledWith(`/settings/team/commissions/${AVA}`);
  });
});

describe("marking as paid", () => {
  const period = { who: AVA, currency: "cad" as const, start: "2026-05-01", end: "2026-05-15", fingerprint: "f", due: 21000, early: true };
  const props = { name: "Ava Test", amount: "$210.00", label: "May 1, 2026 to today", today: "2026-05-15" };
  const confirm = () => act(async () => document.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')!.click());
  it("makes an open period final, then records the payment on that statement", async () => {
    h.finalize.mockResolvedValue({ ok: true, id: "st1" });
    h.pay.mockResolvedValue({ ok: true });
    await mount(createElement(MarkPaid, { ...props, period }));
    await press("Mark $210.00 as paid");
    expect(h.finalize).not.toHaveBeenCalled();
    await confirm();
    expect(h.finalize.mock.calls[0][0]).toMatchObject({ who: AVA, start: "2026-05-01", end: "2026-05-15", due: 21000, fingerprint: "f" });
    expect(h.pay.mock.calls[0].slice(0, 3)).toEqual(["st1", "2026-05-15", "e_transfer"]);
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
  it("checks the payment date before making anything final", async () => {
    await mount(createElement(MarkPaid, { ...props, period }));
    await press("Mark $210.00 as paid");
    for (const day of ["", "2026-05-16"]) {
      await type("Paid on", day);
      await confirm();
      expect(alert()).toContain("Enter the day you paid. It can't be in the future.");
    }
    expect(h.finalize).not.toHaveBeenCalled();
    expect(h.pay).not.toHaveBeenCalled();
  });
  it("records nothing when the amounts changed since the page opened", async () => {
    h.finalize.mockResolvedValue({ ok: false, error: "Something changed since you opened this page." });
    await mount(createElement(MarkPaid, { ...props, period }));
    await press("Mark $210.00 as paid");
    await confirm();
    expect(h.pay).not.toHaveBeenCalled();
    expect(alert()).toContain("Something changed");
  });
  it("after a payment fails, trying again pays the same statement and never makes a second one", async () => {
    h.finalize.mockResolvedValue({ ok: true, id: "st1" });
    h.pay.mockResolvedValueOnce({ ok: false, error: "We couldn't save this. Please try again." }).mockResolvedValueOnce({ ok: true });
    await mount(createElement(MarkPaid, { ...props, period }));
    await press("Mark $210.00 as paid");
    await confirm();
    expect(alert()).toContain("couldn't save");
    await confirm();
    expect(h.finalize).toHaveBeenCalledTimes(1);
    expect(h.pay.mock.calls.map((c) => [c[0], c[3]])).toEqual([["st1", h.pay.mock.calls[0][3]], ["st1", h.pay.mock.calls[0][3]]]);
  });
});

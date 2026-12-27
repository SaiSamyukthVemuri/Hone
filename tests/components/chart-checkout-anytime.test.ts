// @vitest-environment jsdom
import { act, createElement as h, useState } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";

const { complete, finishWaive, record, refresh, push, loadQuote, loadState } = vi.hoisted(() => ({
  complete: vi.fn(), finishWaive: vi.fn(), record: vi.fn(), refresh: vi.fn(), push: vi.fn(), loadQuote: vi.fn(), loadState: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push, replace: push }) }));
vi.mock("@/app/(app)/quick-checkout-actions", () => ({
  getDashboardCheckoutQuoteAction: loadQuote, getDashboardCheckoutStateAction: loadState,
  getQuickCheckoutContextAction: async () => ({ ok: false, reason: "Card checkout", clientId: null, settlement: null, isOwner: true }),
}));
vi.mock("@/app/(app)/visit-payment-actions", () => ({ getSplitStateAction: async () => ({ enabled: false, state: null }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({ finishVisitAndWaiveFeeAction: finishWaive, recordAppointmentSettlementAction: record }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: complete }));
vi.mock("next/dynamic", () => ({
  default: () => ({ appointmentId, onClose }: { appointmentId: string; onClose: () => void }) =>
    h("div", { "data-testid": "quick-checkout-modal", "data-appointment": appointmentId }, h("button", { type: "button", onClick: onClose }, "Close checkout")),
}));
vi.mock("@/components/quick-checkout-modal", () => ({
  QuickCheckoutModal: ({ appointmentId, open, onClose }: { appointmentId: string; open: boolean; onClose: () => void }) =>
    open ? h("div", { "data-testid": "quick-checkout-modal", "data-appointment": appointmentId }, h("button", { type: "button", onClick: onClose }, "Close checkout")) : null,
}));

import { ChartingViewContext } from "@/components/charting-view-context";
import { KEEP_PRESS_SCRIPT } from "@/components/kept-press";
import { ChartActionBar, ChartCheckout, ChartCheckoutButton, ChartFinishCheckout, ChartInsuranceNote } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { chartCheckoutEntry, type ChartCheckoutEntry } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-checkout-entry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const past = new Date(Date.now() - 60_000).toISOString();
const eligibility = (status: string | null, id: string | null = "appt"): SessionPaymentEligibility => ({
  eligible: false,
  blockingReasons: ["blocked"],
  session: { id: "s", modality: "electrolysis", startedAt: past, endedAt: null, pricePaidCents: null },
  appointment: { id, status, startsAt: past },
  client: null, card: null, cardAuthorization: null, existingAttempts: [],
});

describe("chartCheckoutEntry", () => {
  it("offers checkout before, during and after charting for a linked visit that still owes payment", () => {
    for (const owed of ["chargeable", "no_session"] as const) {
      expect(chartCheckoutEntry(eligibility("confirmed"), owed)).toEqual({ kind: "finish_and_checkout", appointmentId: "appt", startsAt: past, paymentState: owed });
    }
    for (const owed of ["chargeable", "no_session", "settled_owing"] as const) {
      expect(chartCheckoutEntry(eligibility("completed"), owed)).toEqual({ kind: "checkout", appointmentId: "appt" });
    }
  });

  it("offers nothing to a viewer without eligibility, a standalone chart, a closed visit or a settled one", () => {
    expect(chartCheckoutEntry(null, "chargeable")).toBeNull();
    expect(chartCheckoutEntry(eligibility(null, null), "chargeable")).toBeNull();
    for (const closed of ["cancelled", "no_show", null]) expect(chartCheckoutEntry(eligibility(closed), "chargeable")).toBeNull();
    const settled: AppointmentPaymentState[] = ["paid", "processing", "settled_cash", "settled_waived", "refunded", "unavailable", "free"];
    for (const state of settled) {
      expect(chartCheckoutEntry(eligibility("completed"), state)).toBeNull();
      expect(chartCheckoutEntry(eligibility("confirmed"), state)).toBeNull();
    }
    expect(chartCheckoutEntry(eligibility("completed"), null)).toBeNull();
  });
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  loadQuote.mockResolvedValue({ referenceCents: 9000, currency: "cad" });
  loadState.mockResolvedValue(null);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function DraftBlock() {
  const [value, setValue] = useState("");
  return h("input", { "data-testid": "draft", value, onChange: (e: { target: HTMLInputElement }) => setValue(e.target.value) });
}

function chart(entry: ChartCheckoutEntry | null, resultAppointmentId: string | null = null) {
  return h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
    h(ChartCheckout, { entry, resultAppointmentId, children: h("div", null,
      h("header", { "data-testid": "top" }, h(ChartCheckoutButton)),
      h(DraftBlock),
      h(ChartFinishCheckout),
      h("footer", { "data-testid": "bottom" }, h(ChartActionBar, { states: { appointment: null, chart: { done: true, label: "Charted · 1 block" }, payment: null }, finish: { sessionId: "s", doneHref: "/x", aftercareExplained: true } })),
    ) }),
  );
}
const renderChart = (entry: ChartCheckoutEntry | null, resultAppointmentId: string | null = null) =>
  act(async () => root.render(chart(entry, resultAppointmentId)));

const buttons = (label: string) => [...host.querySelectorAll("button")].filter(b => b.textContent === label);
const click = async (el: HTMLElement) => {
  if (el.getAttribute("aria-disabled") === "true") await act(async () => { await new Promise(r => setTimeout(r, 750)); });
  await act(async () => { el.click(); });
};
async function typeDraft(value: string) {
  const input = host.querySelector<HTMLInputElement>('[data-testid="draft"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const draft = () => host.querySelector<HTMLInputElement>('[data-testid="draft"]')!.value;

describe("chart checkout for a visit that is not finished yet", () => {
  const entry: ChartCheckoutEntry = { kind: "finish_and_checkout", appointmentId: "appt", startsAt: past, paymentState: "chargeable" };

  it("shows Checkout at the top and the bottom, and both open the same single checkout", async () => {
    await renderChart(entry);
    const top = host.querySelector<HTMLButtonElement>('[data-testid="top"] button')!;
    const bottom = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="bottom"] button')].find(b => b.textContent?.includes("Checkout"))!;
    expect(top.textContent).toContain("Checkout");
    expect(bottom).toBeDefined();
    await click(top);
    await click(bottom);
    expect(host.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
    expect(buttons("E-transfer")).toHaveLength(1);
  });

  it("keeps the finish-and-checkout result mounted until the owner closes it", async () => {
    complete.mockResolvedValue({ ok: true });
    loadState.mockResolvedValue({ paymentState: "chargeable", cardOnFile: "card_on_file", chartOpenable: true });
    await renderChart(entry);
    await click(host.querySelector<HTMLButtonElement>('[data-testid="top"] button')!);
    await click(buttons("Continue to card · $90.00 CAD")[0]);
    const receipt = host.querySelector('[data-testid="quick-checkout-modal"]');
    expect(receipt).not.toBeNull();
    await renderChart({ kind: "checkout", appointmentId: "appt" });
    await renderChart(null, "appt");
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBe(receipt);
    expect(host.querySelector('[data-testid="top"] button')).toBeNull();
    await click(buttons("Close checkout")[0]);
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });

  it("completes the visit and records the payment once on a double submit, keeping an unsaved chart draft", async () => {
    let finish!: (v: { ok: true }) => void;
    complete.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    record.mockResolvedValue({ ok: true, code: "recorded", message: "ok", settlementId: "st" });
    await renderChart(entry);
    await typeDraft("Upper lip, 0.2 mA");
    await click(host.querySelector<HTMLButtonElement>('[data-testid="top"] button')!);
    await click(buttons("E-transfer")[0]);
    const confirm = buttons("Record $90.00 CAD")[0];
    await click(confirm);
    await click(confirm);
    await act(async () => finish({ ok: true }));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0].get("appointment_id")).toBe("appt");
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0].get("method")).toBe("paid_e_transfer");
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    await renderChart(null);
    expect(draft()).toBe("Upper lip, 0.2 mA");
    expect(push).not.toHaveBeenCalled();
  });
});

describe("chart checkout for a finished visit", () => {
  it("opens the unified checkout from either position and keeps an unsaved chart draft when it closes", async () => {
    await renderChart({ kind: "checkout", appointmentId: "appt" });
    await typeDraft("Chin, 3 min");
    const triggers = [...host.querySelectorAll("button")].filter(b => b.textContent?.includes("Checkout"));
    expect(triggers).toHaveLength(2);
    await click(triggers[0]);
    await click(triggers[1]);
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(host.querySelectorAll('[data-testid="quick-checkout-modal"]')).toHaveLength(1);
    await click(buttons("Close checkout")[0]);
    expect(draft()).toBe("Chin, 3 min");
    expect(push).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([null, "another"])("keeps the active result through revalidation but clears it on a scope change to %s", async next => {
    await renderChart({ kind: "checkout", appointmentId: "appt" });
    await click(host.querySelector<HTMLButtonElement>('[data-testid="top"] button')!);
    const dialog = host.querySelector('[data-testid="quick-checkout-modal"]');
    expect(dialog).not.toBeNull();
    await renderChart(null, "appt");
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBe(dialog);
    expect(host.querySelector('[data-testid="top"] button')).toBeNull();
    await renderChart(null, next);
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
    await renderChart(null, "appt");
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
  });

  it("opens the same checkout from the insurance note", async () => {
    const note = h(ChartInsuranceNote, { insurance: { copayCents: 3000 }, currency: "cad" });
    await act(async () => root.render(h(ChartCheckout, { entry: { kind: "checkout", appointmentId: "appt" }, children: note })));
    await click(buttons("Take the client's part")[0]);
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(host.querySelectorAll('[data-testid="quick-checkout-modal"]')).toHaveLength(1);
  });

  it("renders no Checkout when there is nothing to check out", async () => {
    await renderChart(null);
    expect([...host.querySelectorAll("button")].some(b => b.textContent?.includes("Checkout"))).toBe(false);
  });
});

describe("a Checkout press on the chart before the app is loaded", () => {
  const finished: ChartCheckoutEntry = { kind: "checkout", appointmentId: "appt" };
  const confirmed: ChartCheckoutEntry = { kind: "finish_and_checkout", appointmentId: "appt", startsAt: past, paymentState: "chargeable" };
  let listeners: unknown[][] = [];
  beforeEach(() => {
    const added = vi.spyOn(window, "addEventListener");
    window.eval(KEEP_PRESS_SCRIPT);
    listeners = [...added.mock.calls];
    added.mockRestore();
  });
  afterEach(() => {
    for (const [name, on] of listeners) window.removeEventListener(name as string, on as EventListener, { capture: true });
    delete window.keptPress;
  });

  async function pressThenStart(place: "top" | "bottom", pressed: ChartCheckoutEntry, started = pressed) {
    act(() => root.unmount());
    host.innerHTML = renderToString(chart(pressed));
    [...host.querySelectorAll<HTMLButtonElement>(`[data-testid="${place}"] button`)].find(b => b.textContent?.includes("Checkout"))!.click();
    if (started !== pressed) host.innerHTML = renderToString(chart(started));
    await act(async () => { root = hydrateRoot(host, chart(started)); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
  }

  it.each(["top", "bottom"] as const)("opens the checkout of a finished visit once (%s button)", async place => {
    await pressThenStart(place, finished);
    expect(host.querySelectorAll('[data-testid="quick-checkout-modal"]')).toHaveLength(1);
    expect(complete).not.toHaveBeenCalled();
  });

  it.each(["top", "bottom"] as const)("opens the dialog of a confirmed visit once and finishes, waives and records nothing (%s button)", async place => {
    await pressThenStart(place, confirmed);
    expect(host.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
    expect(loadQuote).toHaveBeenCalledTimes(1);
    for (const confirms of [complete, finishWaive, record]) expect(confirms).not.toHaveBeenCalled();
  });

  it("opens nothing on the chart of another visit", async () => {
    await pressThenStart("top", finished, { kind: "checkout", appointmentId: "other" });
    expect(host.querySelector('[data-testid="quick-checkout-modal"]')).toBeNull();
  });
});

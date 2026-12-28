// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ forms: [] as Array<Record<string, string>> }));
const keep = (fd: FormData) => sent.forms.push(Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: async (fd: FormData) => (keep(fd), { ok: true }),
  waiveAppointmentFeeAction: async (fd: FormData) => (keep(fd), { ok: true }),
  supersedeAppointmentSettlementAction: async (fd: FormData) => (keep(fd), { ok: true }),
}));
const { createElement, act } = await import("react");
const { pressGuardRest } = await import("./helpers/press-guard");
const { createRoot } = await import("react-dom/client");
const { AppointmentSettlementControls } = await import("@/components/appointment-settlement-controls");
const { onCheckoutComplete } = await import("@/lib/sounds/checkout");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEN_PERCENT = { kind: "taxed", label: "HST", rateMilliPct: 10000 } as const;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  sent.forms.length = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
});

async function mount(props: Record<string, unknown>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(AppointmentSettlementControls, {
        appointmentId: "appt-1",
        isOwner: true,
        currency: "cad",
        defaultAmountCents: 8000,
        saleTax: TEN_PERCENT,
        ...props,
      } as never),
    );
  });
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
async function open(method: string) {
  await act(async () => byTestId(`settlement-open-${method}`)!.click());
}
async function setInput(id: string, value: string) {
  const input = byTestId(id) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function confirm(method: string) {
  await pressGuardRest();
  await act(async () => byTestId(`settlement-confirm-${method}`)!.click());
}
const amountField = () => byTestId("settlement-amount") as HTMLInputElement;

describe("recording money received for a taxed visit", () => {
  it("an $80 visit at 10% offers, shows and records $88.00", async () => {
    await mount({});
    await open("paid_cash");
    expect(amountField().value).toBe("88.00");
    expect(document.body.textContent).toContain("$80.00 + $8.00 HST = $88.00");
    await confirm("paid_cash");
    expect(sent.forms).toHaveLength(1);
    expect(sent.forms[0]).toMatchObject({ method: "paid_cash", amount_cents: "8800" });
    expect(byTestId("settlement-error")).toBeNull();
  });

  it("an adjusted fee records the amount including tax", async () => {
    await mount({});
    await open("paid_e_transfer");
    await setInput("checkout-final-fee", "70.00");
    await setInput("checkout-fee-reason", "Loyalty discount");
    expect(amountField().value).toBe("77.00");
    await confirm("paid_e_transfer");
    expect(sent.forms[0]).toMatchObject({ amount_cents: "7700", reference_fee_cents: "8000", final_fee_cents: "7000" });
  });

  it("accepts the taxed total and refuses more than it", async () => {
    await mount({});
    await open("paid_cash");
    await setInput("settlement-amount", "88.01");
    await confirm("paid_cash");
    expect(sent.forms).toEqual([]);
    expect(byTestId("settlement-error")?.textContent).toMatch(/up to/);
    await setInput("settlement-amount", "88.00");
    await confirm("paid_cash");
    expect(sent.forms[0]).toMatchObject({ amount_cents: "8800" });
  });

  it("a part payment below the taxed total is still allowed", async () => {
    await mount({});
    await open("paid_cash");
    await setInput("settlement-amount", "50.00");
    await confirm("paid_cash");
    expect(sent.forms[0]).toMatchObject({ amount_cents: "5000" });
  });
});

describe("recording an amount still owed on a taxed visit", () => {
  it("records the taxed total of the booked fee", async () => {
    await mount({});
    await open("still_owes");
    await confirm("still_owes");
    expect(sent.forms[0]).toMatchObject({ method: "still_owes", amount_cents: "8800" });
  });

  it("with an adjusted fee, records the taxed total of that fee", async () => {
    await mount({});
    await open("still_owes");
    await setInput("checkout-final-fee", "70.00");
    await setInput("checkout-fee-reason", "Loyalty discount");
    await confirm("still_owes");
    expect(sent.forms[0]).toMatchObject({ method: "still_owes", amount_cents: "7700", final_fee_cents: "7000" });
  });
});

describe("a staff member without the fee fields", () => {
  it("is offered the taxed total", async () => {
    await mount({ isOwner: false });
    await open("paid_cash");
    expect(amountField().value).toBe("88.00");
  });
});

describe("a visit with no tax", () => {
  it("is unchanged: the price is offered and recorded, and no tax line is shown", async () => {
    await mount({ saleTax: { kind: "off" } });
    await open("paid_cash");
    expect(amountField().value).toBe("80.00");
    expect(document.body.textContent).not.toMatch(/HST|\+ \$/);
    await confirm("paid_cash");
    expect(sent.forms[0]).toMatchObject({ amount_cents: "8000" });
  });

  it("is unchanged when no tax is passed at all", async () => {
    await mount({ saleTax: undefined });
    await open("still_owes");
    await confirm("still_owes");
    expect(sent.forms[0]).toMatchObject({ amount_cents: "8000" });
  });
});

describe("a taxed visit whose tax rate cannot be read", () => {
  const REFUSED = { kind: "refused", message: "Tax could not be worked out for this visit. Try again shortly." } as const;

  it.each(["paid_cash", "still_owes"] as const)("an owner sees the refusal, is not offered the untaxed fee and cannot confirm %s", async method => {
    await mount({ saleTax: REFUSED });
    await open(method);
    expect(document.body.textContent).toContain(REFUSED.message);
    if (method === "paid_cash") expect(amountField().value).not.toBe("80.00");
    expect((byTestId(`settlement-confirm-${method}`) as HTMLButtonElement).disabled).toBe(true);
    await confirm(method);
    expect(sent.forms).toEqual([]);
  });

  it("a staff member is not offered the untaxed fee and cannot confirm", async () => {
    await mount({ isOwner: false, saleTax: REFUSED });
    await open("paid_cash");
    expect(document.body.textContent).toContain(REFUSED.message);
    expect(amountField().value).not.toBe("80.00");
    await setInput("settlement-amount", "80.00");
    await confirm("paid_cash");
    expect(sent.forms).toEqual([]);
  });
});

describe("the checkout sound follows money received, from every way to record it", () => {
  const heard = vi.fn();
  let off = () => {};
  beforeEach(() => { heard.mockClear(); off = onCheckoutComplete(heard); });
  afterEach(() => off());

  it.each([["paid_cash", 1], ["paid_e_transfer", 1], ["still_owes", 0]] as const)("%s announces %i", async (method, times) => {
    await mount({});
    await open(method);
    await confirm(method);
    expect(sent.forms).toHaveLength(1);
    expect(heard).toHaveBeenCalledTimes(times);
  });

  it("a waived fee is silent", async () => {
    await mount({});
    await open("waived");
    await setInput("checkout-fee-reason", "Goodwill");
    await confirm("waived");
    expect(sent.forms).toHaveLength(1);
    expect(heard).not.toHaveBeenCalled();
  });

  it("money received later for an amount owed announces once", async () => {
    await mount({ settledMethod: "still_owes", settledId: "settlement-1", settledAmountCents: 8800 });
    await act(async () => byTestId("settlement-received-open")!.click());
    await act(async () => byTestId("settlement-received-method-paid_cash")!.click());
    await setInput("settlement-received-reason", "Paid at the next visit");
    await pressGuardRest();
    await act(async () => byTestId("settlement-received-confirm")!.click());
    expect(sent.forms).toHaveLength(1);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

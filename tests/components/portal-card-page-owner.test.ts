// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The card form keeps to the client whose page it is, before Stripe and after.
const h = vi.hoisted(() => ({ create: vi.fn(), confirm: vi.fn(), confirmSetup: vi.fn(), refresh: vi.fn() }));
vi.mock("@/app/portal/payment-method-actions", () => ({ createCardSetupIntentAction: h.create, confirmCardPersistedAction: h.confirm }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: async () => null }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: unknown }) => children,
  PaymentElement: () => null,
  useElements: () => ({}),
  useStripe: () => ({ confirmSetup: h.confirmSetup }),
}));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PortalPaymentMethodForm } = await import("@/app/portal/PortalPaymentMethodForm");
const { PORTAL_PAGE_CHANGED } = await import("@/lib/portal/page-changed");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const changed = { ok: false, error: PORTAL_PAGE_CHANGED };
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
const press = (label: string) => act(async () => button(label)!.click());

beforeEach(async () => {
  vi.clearAllMocks();
  h.create.mockResolvedValue({ ok: true, clientSecret: "secret", setupIntentId: "seti_1", stripeAccountId: "acct_test" });
  h.confirm.mockResolvedValue({ ok: true, state: "pending" });
  h.confirmSetup.mockResolvedValue({});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(PortalPaymentMethodForm, { publishableKey: "pk_test", pageOwner: "owner" })));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("asks for a reload when the card form cannot open for this page", async () => {
  h.create.mockResolvedValue(changed);
  await press("Add card on file");
  expect(h.create).toHaveBeenCalledWith("owner");
  expect(host.querySelector('[role="alert"]')!.textContent).toBe(PORTAL_PAGE_CHANGED);
  expect(button("Reload page")).toBeDefined();
  expect(button("Try again")).toBeUndefined();
});

it("sends no card to Stripe when the sign-in changed after the form opened", async () => {
  await press("Add card on file");
  h.confirm.mockResolvedValue(changed);
  await press("Save card on file");
  expect(h.confirm).toHaveBeenCalledWith("seti_1", "owner");
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')!.textContent).toBe(PORTAL_PAGE_CHANGED);
  expect(button("Reload page")).toBeDefined();
});

it("sends no card to Stripe when the sign-in cannot be checked", async () => {
  await press("Add card on file");
  h.confirm.mockRejectedValue(new Error("offline"));
  await press("Save card on file");
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
});

it("stops with a reload when the sign-in changes while the save is confirmed", async () => {
  await press("Add card on file");
  h.confirm.mockResolvedValueOnce({ ok: true, state: "pending" }).mockResolvedValue(changed);
  await press("Save card on file");
  expect(h.confirmSetup).toHaveBeenCalledTimes(1);
  expect(h.confirm).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain(PORTAL_PAGE_CHANGED);
  expect(host.textContent).not.toContain("Card saved.");
});

it("ignores an old sign-in reply after the card form belongs to another page", async () => {
  const request = Promise.withResolvers<object>();
  await press("Add card on file");
  h.confirm.mockReturnValueOnce(request.promise).mockResolvedValue(changed);
  await press("Save card on file");
  expect(h.confirm.mock.calls).toEqual([["seti_1", "owner"]]);
  await act(async () => root.render(createElement(PortalPaymentMethodForm, {
    key: "next", publishableKey: "pk_test", pageOwner: "next",
  })));
  await act(async () => request.resolve({ ok: true, state: "pending" }));
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(h.confirm).toHaveBeenCalledTimes(1);
  expect(h.refresh).not.toHaveBeenCalled();
  expect(button("Add card on file")).toBeDefined();
});

it.each(["saved", "rejected"] as const)("never resubmits a %s setup during the sign-in check", async (state) => {
  await press("Add card on file");
  h.confirm.mockResolvedValue(state === "saved"
    ? { ok: true, state, brand: "visa", last4: "4242" }
    : { ok: true, state });
  await press("Save card on file");
  expect(h.confirm.mock.calls).toEqual([["seti_1", "owner"]]);
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent?.includes("Card saved.")).toBe(state === "saved");
  if (state === "rejected") expect(host.querySelector('[role="alert"]')?.textContent).toContain("contact the studio");
  expect(h.refresh).toHaveBeenCalledTimes(state === "saved" ? 1 : 0);
});

it("requires a pending result and permits another check after an incomplete answer", async () => {
  await press("Add card on file");
  h.confirm.mockResolvedValueOnce({ ok: true }).mockResolvedValue({ ok: true, state: "saved", brand: "visa", last4: "4242" });
  await press("Save card on file");
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not check");
  await press("Save card on file");
  expect(h.confirm.mock.calls).toEqual([["seti_1", "owner"], ["seti_1", "owner"]]);
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(h.refresh).toHaveBeenCalledTimes(1);
});

it("starts just one sign-in check for two submissions of the same form", async () => {
  const request = Promise.withResolvers<object>();
  await press("Add card on file");
  h.confirm.mockReturnValue(request.promise);
  const form = host.querySelector("form")!;
  await act(async () => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await act(async () => request.resolve(changed));
  expect(h.confirm.mock.calls).toEqual([["seti_1", "owner"]]);
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(button("Reload page")).toBeDefined();
});

it("saves the card of the client whose page it is", async () => {
  await press("Add card on file");
  h.confirm.mockResolvedValueOnce({ ok: true, state: "pending" }).mockResolvedValue({ ok: true, state: "saved", brand: "visa", last4: "4242" });
  await press("Save card on file");
  expect(h.confirmSetup).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Card saved.");
});

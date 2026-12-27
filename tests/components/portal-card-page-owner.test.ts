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

it("saves the card of the client whose page it is", async () => {
  await press("Add card on file");
  h.confirm.mockResolvedValueOnce({ ok: true, state: "pending" }).mockResolvedValue({ ok: true, state: "saved", brand: "visa", last4: "4242" });
  await press("Save card on file");
  expect(h.confirmSetup).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Card saved.");
});

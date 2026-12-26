// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
const h = vi.hoisted(() => ({ start: vi.fn(), confirmed: vi.fn(), confirmSetup: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/app/portal/payment-method-actions", () => ({ createCardSetupIntentAction: h.start, confirmCardPersistedAction: h.confirmed }));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: async () => ({}) }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: ReactNode }) => children,
  PaymentElement: () => null,
  useElements: () => ({}),
  useStripe: () => ({ confirmSetup: h.confirmSetup }),
}));

import { PortalCardOnFileCard } from "@/app/portal/PortalCardOnFileCard";
import { PortalPaymentMethodForm } from "@/app/portal/PortalPaymentMethodForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  h.start.mockResolvedValue({ ok: true, clientSecret: "synthetic", setupIntentId: "seti_synthetic", stripeAccountId: "acct_synthetic" });
  h.confirmSetup.mockResolvedValue({});
  h.confirmed.mockResolvedValue({ ok: true, state: "saved", last4: "0000", brand: "visa" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const press = (text: string) => act(async () => ([...host.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement).click());
const replaceCard = (cardId: string) => act(async () => root.render(createElement(PortalCardOnFileCard, { publishableKey: "pk_test_synthetic", cardId })));

it("a replaced card refreshes the page again while it is the old one, and stops once the new card is there", async () => {
  await replaceCard("card-1");
  await press("Replace card");
  await press("Save new card");
  expect(host.textContent).toContain("Card updated.");
  expect(nav.refresh).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(nav.refresh).toHaveBeenCalledTimes(2);
  await replaceCard("card-2");
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(nav.refresh).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Card updated.");
  expect(host.textContent).not.toContain("Reload the page");
});

it("a first card says to reload when the page never updates, and saves only once", async () => {
  await act(async () => root.render(createElement(PortalPaymentMethodForm, { publishableKey: "pk_test_synthetic" })));
  await press("Add card on file");
  await press("Save card on file");
  await act(async () => vi.advanceTimersByTime(30_000));
  expect(host.textContent).toContain("Card saved.Reload the page to see it.");
  expect(host.querySelector("button")).toBeNull();
  expect(h.confirmSetup).toHaveBeenCalledOnce();
});

it("a card that is not confirmed does not refresh the page", async () => {
  h.confirmed.mockResolvedValue({ ok: true, state: "rejected" });
  await replaceCard("card-1");
  await press("Replace card");
  await press("Save new card");
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(nav.refresh).not.toHaveBeenCalled();
});

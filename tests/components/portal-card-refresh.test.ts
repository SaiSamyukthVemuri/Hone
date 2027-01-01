// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ refresh: vi.fn(), start: vi.fn(), confirm: vi.fn(), confirmSetup: vi.fn() }));
const nav = vi.hoisted(() => ({ refresh: h.refresh }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/app/portal/payment-method-actions", () => ({ createCardSetupIntentAction: h.start, confirmCardPersistedAction: h.confirm }));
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

const PAGE = { publishableKey: "pk_test_synthetic", pageOwner: "owner" };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  h.start.mockResolvedValue({ ok: true, clientSecret: "synthetic", setupIntentId: "seti_synthetic", stripeAccountId: "acct_synthetic" });
  h.confirmSetup.mockResolvedValue({});
  h.confirm.mockResolvedValue({ ok: true, state: "saved", last4: "0000", brand: "visa" }).mockResolvedValueOnce({ ok: true, state: "pending" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const press = (text: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!.click());
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const showCard = (cardId: string) => act(async () => root.render(createElement(PortalCardOnFileCard, { ...PAGE, cardId })));

it("asks for the page again while it shows the replaced card, and stops once the new card is there", async () => {
  await showCard("card-1");
  await press("Replace card");
  await press("Save new card");
  expect(host.textContent).toContain("Card updated.");
  expect(h.refresh).toHaveBeenCalledTimes(1);
  await pass(4_000);
  expect(h.refresh).toHaveBeenCalledTimes(2);
  await showCard("card-2");
  await pass(60_000);
  expect(h.refresh).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Card updated.");
  expect(host.textContent).not.toContain("Reload the page");
});

it("says to reload when the page never shows a first card, and saves it only once", async () => {
  await act(async () => root.render(createElement(PortalPaymentMethodForm, PAGE)));
  await press("Add card on file");
  await press("Save card on file");
  await pass(30_000);
  expect(host.querySelector('[role="status"]')!.textContent).toBe("Card saved. Reload the page to see it.");
  expect(host.querySelector("button")).toBeNull();
  expect(h.confirmSetup).toHaveBeenCalledOnce();
});

it("also keeps asking when the card was already saved before this press", async () => {
  h.confirm.mockReset().mockResolvedValue({ ok: true, state: "saved", last4: "0000", brand: "visa" });
  await showCard("card-1");
  await press("Replace card");
  await press("Save new card");
  await pass(4_000);
  expect(h.confirmSetup).not.toHaveBeenCalled();
  expect(h.refresh).toHaveBeenCalledTimes(2);
});

it("does not refresh the page for a card that was not saved", async () => {
  h.confirm.mockReset().mockResolvedValue({ ok: true, state: "rejected" });
  await showCard("card-1");
  await press("Replace card");
  await press("Save new card");
  await pass(10_000);
  expect(h.refresh).not.toHaveBeenCalled();
});

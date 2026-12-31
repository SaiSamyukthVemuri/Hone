// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PortalPaymentMethodForm } from "@/app/portal/PortalPaymentMethodForm";
import { field, leavePage, page, press, send, startAfter } from "@/tests/helpers/slow-page";

const card = vi.hoisted(() => ({ start: vi.fn(), confirm: vi.fn(), status: vi.fn(), refresh: vi.fn() }));
vi.mock("@/app/portal/payment-method-actions", () => ({
  createCardSetupIntentAction: card.start,
  confirmCardPersistedAction: card.status,
}));
vi.mock("@stripe/stripe-js", () => ({ loadStripe: async () => null }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: ReactNode }) => children,
  PaymentElement: () => null,
  useElements: () => ({}),
  useStripe: () => ({ confirmSetup: card.confirm }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: card.refresh }) }));

const stillPending = { ok: true, state: "pending" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  card.start.mockResolvedValue({ ok: true, clientSecret: "fake", setupIntentId: "test-setup", stripeAccountId: "test-studio" });
  card.confirm.mockResolvedValue({});
  // The form reads the status once before Stripe, to check that this browser still belongs to the page's client.
  card.status.mockResolvedValueOnce(stillPending).mockResolvedValue({ ok: true, state: "saved" });
});
afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

const openCard = () => startAfter(createElement(PortalPaymentMethodForm, { publishableKey: "fake", pageOwner: "owner", autoStart: true }));
const statusReadsAfterStripe = () => card.status.mock.calls.slice(1);
const offline = () => new TypeError("Failed to fetch");

it.each([
  "Your portal session has expired. Please sign in again.",
  "Please review and sign the card-on-file authorization before adding a card.",
  "The card-on-file authorization was updated. Please review and sign the new version before adding a card.",
  "A payment on your current card is still processing. You can replace your card once it finishes. Your current card stays on file.",
])("keeps the card action's recovery instruction after a confirmed refusal (%s)", async error => {
  card.start.mockResolvedValueOnce({ ok: false, error });
  await openCard();
  expect(field('[role="alert"]').textContent).toBe(error);
  expect(card.start).toHaveBeenCalledOnce();
  expect(card.confirm).not.toHaveBeenCalled();
  expect(card.status).not.toHaveBeenCalled();
});

it("keeps a failed retry separate from the previous confirmed refusal", async () => {
  const error = "Your portal session has expired. Please sign in again.";
  card.start.mockResolvedValueOnce({ ok: false, error }).mockRejectedValueOnce(offline());
  await openCard();
  expect(field('[role="alert"]').textContent).toBe(error);
  await press("Try again");
  const alert = field('[role="alert"]').textContent;
  expect(alert).toMatch(/could not open/i);
  expect(alert).not.toContain(error);
  expect(alert).not.toContain("Failed to fetch");
  expect(card.start).toHaveBeenCalledTimes(2);
  expect(card.confirm).not.toHaveBeenCalled();
  expect(card.status).not.toHaveBeenCalled();
});

it("can reopen the card form after setup fails before card entry", async () => {
  card.start.mockRejectedValueOnce(offline());
  await openCard();
  expect(field('[role="alert"]').textContent).toMatch(/could not open/i);
  await press("Try again");
  expect(field("button[type=submit]")).toBeTruthy();
  expect(card.start).toHaveBeenCalledTimes(2);
  expect(card.confirm).not.toHaveBeenCalled();
});

it("does not submit the same card twice while waiting", async () => {
  const request = Promise.withResolvers<object>();
  card.confirm.mockReturnValue(request.promise);
  await openCard();
  await send();
  await send();
  await act(async () => request.resolve({}));
  expect(card.confirm).toHaveBeenCalledOnce();
  expect(statusReadsAfterStripe()).toHaveLength(1);
});

it.each(["confirm", "status"] as const)("rechecks the original setup after a lost %s response without resubmitting", async (step) => {
  if (step === "confirm") card.confirm.mockRejectedValueOnce(offline());
  else card.status.mockReset().mockResolvedValueOnce(stillPending).mockRejectedValueOnce(offline()).mockResolvedValue({ ok: true, state: "saved" });
  await openCard();
  await send();
  expect(page().textContent).not.toMatch(/Card saved/i);
  if (step === "confirm") expect(page().textContent).not.toMatch(/was accepted/i);
  expect(page().querySelector("form")).toBeNull();
  expect(card.refresh).not.toHaveBeenCalled();
  await press("Check status again");
  expect(card.status).toHaveBeenLastCalledWith("test-setup", "owner");
  expect(page().textContent).toContain("Card saved.");
  expect(card.refresh).toHaveBeenCalledOnce();
  expect(card.start).toHaveBeenCalledOnce();
  expect(card.confirm).toHaveBeenCalledOnce();
});

it.each([new TypeError("network error"), new Error("An unexpected response was received from the server.")])(
  "reconciles an interrupted response body without a second provider call (%s)", async failure => {
    card.status.mockReset().mockResolvedValueOnce(stillPending).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
      .mockResolvedValue({ ok: true, state: "saved" });
    await openCard();
    await send();
    expect(page().querySelector("form")).toBeNull();
    await press("Check status again");
    expect(card.refresh).not.toHaveBeenCalled();
    await press("Check status again");
    expect(statusReadsAfterStripe()).toEqual(Array(3).fill(["test-setup", "owner"]));
    expect(card.confirm).toHaveBeenCalledOnce();
    expect(card.start).toHaveBeenCalledOnce();
    expect(card.refresh).toHaveBeenCalledOnce();
  },
);

it("submits only once when two events arrive before the first pending render", async () => {
  const request = Promise.withResolvers<object>();
  card.confirm.mockReturnValue(request.promise);
  await openCard();
  const form = field<HTMLFormElement>("form");
  await act(async () => {
    form.requestSubmit();
    form.requestSubmit();
  });
  const calls = card.confirm.mock.calls.length;
  await act(async () => request.resolve({}));
  expect(calls).toBe(1);
  expect(statusReadsAfterStripe()).toHaveLength(1);
  expect(card.refresh).toHaveBeenCalledOnce();
});

it("allows only one status read when two retries arrive before the render", async () => {
  card.confirm.mockRejectedValueOnce(offline());
  const request = Promise.withResolvers<object>();
  card.status.mockReset().mockResolvedValueOnce(stillPending).mockReturnValue(request.promise);
  await openCard();
  await send();
  const retry = [...page().querySelectorAll("button")].find(el => el.textContent === "Check status again")!;
  await act(async () => {
    retry.click();
    retry.click();
  });
  await act(async () => request.resolve({ ok: true, state: "saved" }));
  expect(card.start).toHaveBeenCalledOnce();
  expect(card.confirm).toHaveBeenCalledOnce();
  expect(statusReadsAfterStripe()).toEqual([["test-setup", "owner"]]);
  expect(card.refresh).toHaveBeenCalledOnce();
});

it("treats a provider connection error as uncertain without showing provider details", async () => {
  card.confirm.mockResolvedValueOnce({ error: { type: "api_connection_error", message: "provider detail" } });
  await openCard();
  await send();
  expect(page().textContent).not.toContain("provider detail");
  expect(page().textContent).toContain("Check status again");
  expect(page().querySelector("form")).toBeNull();
  expect(card.refresh).not.toHaveBeenCalled();
});

it("keeps the form editable on validation errors and shows safe guidance", async () => {
  card.confirm.mockResolvedValueOnce({ error: { type: "validation_error", message: "provider detail" } });
  await openCard();
  await send();
  expect(field('[role="alert"]').textContent).toMatch(/check your card details/i);
  expect(page().textContent).not.toContain("provider detail");
  expect(field<HTMLButtonElement>("button[type=submit]").disabled).toBe(false);
  expect(statusReadsAfterStripe()).toHaveLength(0);
  card.status.mockReset().mockResolvedValueOnce(stillPending).mockResolvedValue({ ok: true, state: "saved" });
  await send();
  expect(card.confirm).toHaveBeenCalledTimes(2);
  expect(card.refresh).toHaveBeenCalledOnce();
});

it("keeps the card form and sends nothing to Stripe when the sign-in check itself is lost", async () => {
  card.status.mockReset().mockRejectedValueOnce(offline()).mockResolvedValueOnce(stillPending).mockResolvedValue({ ok: true, state: "saved" });
  await openCard();
  await send();
  expect(card.confirm).not.toHaveBeenCalled();
  expect(field('[role="alert"]').textContent).toMatch(/could not check your sign-in/i);
  await send();
  expect(card.confirm).toHaveBeenCalledOnce();
  expect(page().textContent).toContain("Card saved.");
});

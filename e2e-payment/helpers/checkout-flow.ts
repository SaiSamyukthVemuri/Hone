import { expect, type Locator, type Page } from "@playwright/test";
import { showFinishedVisits } from "../../e2e/helpers/today-row";

// Shared quick-checkout UI steps for the payment browser E2E specs. These drive
// the REAL modal + the REAL prepare/execute server actions; nothing bypasses the
// UI or calls a server action directly.

// THE synchronization boundary for "a payment is prepared".
//
// WHY THIS EXISTS. SessionPaymentPrepareCard renders a transient
// "Session payment prepared." banner gated on `prepareJustSucceeded &&
// !activeAttempt` — it exists only in the brief window between the action
// resolving and router.refresh() landing the persisted row, and it DISAPPEARS
// the moment that row arrives. Waiting on it asks the test to observe a FRAME,
// not a STATE. It passed by timing luck until page timing changed, then failed
// in CI while the payment was perfectly prepared: one `ready` attempt, the
// correct amount, a NULL note, and Run charge on screen.
//
// Durable state is the oracle instead — the persisted ready panel, which is
// what the practitioner actually relies on and which does not evaporate.
export async function expectPreparedDurable(scope: Locator): Promise<void> {
  await expect(scope.getByText(/Prepared .* not yet charged/i)).toBeVisible({
    timeout: 20_000,
  });
  await expect(scope.getByRole("button", { name: /^run charge$/i })).toBeVisible();
  // The form is replaced by the ready panel — proof the persisted row landed.
  await expect(
    scope.getByRole("button", { name: /review card charge/i }),
  ).toHaveCount(0);
}

// The session-detail payment card, by its existing accessible region label.
export function sessionPaymentRegion(page: Page): Locator {
  return page.getByRole("region", { name: "Session payment" });
}

export function modalOf(page: Page): Locator {
  return page.getByTestId("quick-checkout-modal");
}

// Open checkout from the current surface (dashboard or calendar — same testid on
// both) and wait for the modal. On the dashboard a paid or refunded visit can stand behind the "finished" line.
export async function openCheckout(page: Page): Promise<Locator> {
  await showFinishedVisits(page);
  return openCardCheckout(page, page.getByTestId("checkout-button"));
}

// A completed visit opens the one Checkout dialog first; Card hands over to the
// card checkout. A visit with an earlier card attempt opens the card checkout directly.
export async function openCardCheckout(page: Page, opener: Locator): Promise<Locator> {
  await opener.click();
  const modal = modalOf(page);
  const dialog = page.getByTestId("confirm-dialog");
  const card = dialog.getByRole("button", { name: "Card", exact: true });
  await expect(modal.or(card)).toBeVisible({ timeout: 20_000 });
  if (await card.isVisible()) {
    await card.click();
    await dialog.getByRole("button", { name: /^Continue to card/ }).click();
  }
  await expect(modal).toBeVisible({ timeout: 20_000 });
  return modal;
}

export async function closeModal(page: Page): Promise<void> {
  const modal = modalOf(page);
  await modal.getByTestId("quick-checkout-close").click();
  await expect(modal).toHaveCount(0);
}

// Prepare a payment from an OPEN modal: fill the required internal note, submit,
// and wait for the in-modal prepared confirmation. The 'ready' row now exists.
export async function prepareInModal(modal: Locator): Promise<void> {
  await modal
    .getByPlaceholder(/note explaining the session payment/i)
    .fill("E2E concurrency-safety session payment");
  await modal.getByRole("button", { name: /review card charge/i }).click();
  // Durable ready state, never the transient banner (see expectPreparedDurable).
  await expect(modal.getByRole("button", { name: /^run charge$/i })).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    modal.getByRole("button", { name: /review card charge/i }),
  ).toHaveCount(0);
}

// Open checkout (fresh context load), advance through the explicit confirmation,
// and return the modal + the armed "Confirm card charge" control. Used once the
// attempt is already 'ready' (the modal reopens to the Ready panel).
export async function armReady(page: Page): Promise<{ modal: Locator; confirm: Locator }> {
  const modal = await openCheckout(page);
  const runCharge = modal.getByRole("button", { name: /^run charge$/i });
  await expect(runCharge).toBeVisible();
  await runCharge.click(); // arm the two-click confirm
  const confirm = modal.getByRole("button", { name: /^confirm card charge · /i });
  await expect(confirm).toBeVisible();
  return { modal, confirm };
}

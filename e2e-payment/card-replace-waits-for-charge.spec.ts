import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { loginAsOwner } from "../e2e/helpers/flows";
import {
  seedEligiblePaymentWithLogin,
  getSessionPaymentAttemptRows,
  idempotencySelectorForAttempt,
  cleanupPaymentScenario,
  adminQuery,
  closePool,
  type PaymentSeed,
} from "./helpers/payment-fixture";
import {
  resetFakeStripeLedger,
  clearFakeStripeOutcome,
  configureFakeStripeOutcome,
  countEffectsForAccount,
  cleanupFakeStripeLedger,
} from "./helpers/fake-stripe-ledger-e2e";
import { openCheckout, prepareInModal, closeModal, armReady } from "./helpers/checkout-flow";

// Sam's rule (#2301): replacing a saved card never disturbs a charge already on its way. Fake Stripe, synthetic data only.

test.use({ trace: "off", screenshot: "off", video: "off" });

const PORTAL_COOKIE = "hone_portal_session";
const IN_FLIGHT_COPY = /A payment on this card is still processing/;

let seed: PaymentSeed;

test.beforeAll(async () => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedEligiblePaymentWithLogin({
    label: "cardswap",
    appointmentStatus: "confirmed",
    bookedService: { name: "Card Swap Service", priceCents: 22500 },
  });
  await adminQuery(`update public.studios set client_portal_enabled = true where id = $1`, [seed.studioId]);
  const [template] = (await adminQuery(
    `select id from public.consent_form_templates
      where studio_id = $1 and form_type = 'card_authorization' and is_live
      order by version desc limit 1`,
    [seed.studioId],
  )).rows as Array<{ id: string }>;
  if (!template) {
    await adminQuery(
      `insert into public.consent_form_templates (studio_id, title, description, body, form_type, version, status, is_live)
       values ($1, 'Card authorization', 'E2E card authorization', 'E2E card authorization body', 'card_authorization', 1, 'active', true)`,
      [seed.studioId],
    );
  }
  await adminQuery(
    `insert into public.client_consent_signatures
       (id, studio_id, client_id, template_id, template_title_snapshot, template_body_snapshot,
        template_version, template_hash, signature_name, response)
     select gen_random_uuid(), $1, $2, t.id, t.title, t.body, t.version,
            encode(digest(t.title || E'\\n---\\n' || t.body || E'\\n---\\n' || t.version::text, 'sha256'), 'hex'),
            'E2E Client', 'accepted'
       from public.consent_form_templates t
      where t.studio_id = $1 and t.form_type = 'card_authorization' and t.is_live
        and not exists (
          select 1 from public.client_consent_signatures s
           where s.client_id = $2 and s.template_id = t.id and s.template_version = t.version)`,
    [seed.studioId, seed.clientId],
  );
});

test.afterAll(async () => {
  try {
    await cleanupPaymentScenario(seed.studioId);
  } finally {
    cleanupFakeStripeLedger();
    await closePool();
  }
});

async function signInToPortal(page: Page) {
  const raw = randomBytes(32).toString("base64url");
  await adminQuery(
    `insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at)
     values ($1, $2, $3, now() + interval '1 hour')`,
    [seed.studioId, seed.clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  await page.context().addCookies([{
    name: PORTAL_COOKIE, value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax",
  }]);
}

async function openPayments(page: Page) {
  await page.goto("/portal?view=payments");
  const methods = page.getByTestId("portal-payment-methods");
  await expect(methods.getByTestId("portal-saved-card")).toBeVisible();
  return methods;
}

async function savedCard() {
  const rows = (await adminQuery(
    `select id, stripe_payment_method_id from public.client_payment_methods
      where studio_id = $1 and client_id = $2 and status = 'active' and removed_at is null`,
    [seed.studioId, seed.clientId],
  )).rows as Array<{ id: string; stripe_payment_method_id: string }>;
  expect(rows).toHaveLength(1);
  return rows[0];
}

test("the client cannot replace a card while a charge on it is prepared or processing, and can once it settles", async ({ browser }) => {
  test.setTimeout(240_000);
  const ownerContext = await browser.newContext();
  const clientContext = await browser.newContext();
  try {
    const owner = await ownerContext.newPage();
    const client = await clientContext.newPage();
    const cardBefore = await savedCard();
    await signInToPortal(client);

    // No charge yet: the client may replace the card.
    let methods = await openPayments(client);
    await expect(methods.getByTestId("portal-card-unavailable")).toHaveCount(0);
    await expect(methods.getByRole("button", { name: "Replace card" })).toBeVisible();

    // The owner prepares a charge on the saved card: the client's replace is withheld.
    await loginAsOwner(owner, seed);
    await owner.goto("/dashboard");
    await prepareInModal(await openCheckout(owner));
    const [prepared] = await getSessionPaymentAttemptRows(seed.sessionId);
    expect(prepared.status).toBe("ready");
    methods = await openPayments(client);
    await expect(methods.getByTestId("portal-card-unavailable")).toHaveText(IN_FLIGHT_COPY);
    await expect(methods.getByRole("button", { name: "Replace card" })).toHaveCount(0);

    // Stripe answers "processing": still withheld while the payment is on its way.
    configureFakeStripeOutcome(idempotencySelectorForAttempt(prepared.id), "processing");
    await closeModal(owner);
    const { confirm } = await armReady(owner);
    await confirm.click();
    await expect.poll(async () => (await getSessionPaymentAttemptRows(seed.sessionId))[0].status).toBe("pending_stripe");
    methods = await openPayments(client);
    await expect(methods.getByTestId("portal-card-unavailable")).toHaveText(IN_FLIGHT_COPY);
    await expect(methods.getByRole("button", { name: "Replace card" })).toHaveCount(0);
    expect(countEffectsForAccount(seed.connectedAccountId)).toBe(1);

    // The payment settles: the same card is still the saved one, and the client may now replace it.
    await adminQuery(`update public.payment_charge_attempts set status = 'succeeded' where id = $1 and status = 'pending_stripe'`, [prepared.id]);
    expect(await savedCard()).toEqual(cardBefore);
    methods = await openPayments(client);
    await expect(methods.getByTestId("portal-card-unavailable")).toHaveCount(0);
    await expect(methods.getByRole("button", { name: "Replace card" })).toBeVisible();
  } finally {
    await ownerContext.close();
    await clientContext.close();
  }
});

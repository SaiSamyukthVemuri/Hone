import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { Client } from "pg";
import { loginAsOwner } from "../e2e/helpers/flows";
import { E2E_APP_ORIGIN, E2E_DB_URL } from "../e2e/helpers/local-env";
import { seedE2eStudio, seedNoStudioAuthUser, type E2eSeed } from "../e2e/helpers/seed";
import { attachSavedCard } from "../tests/db/helpers/payment-seed";
import { adminQuery, closePool } from "./helpers/payment-fixture";
import { modalOf } from "./helpers/checkout-flow";
import { cleanupFakeStripeLedger, clearFakeStripeOutcome, effectsForAccount, resetFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";

// On a $200 visit with a $30 copay nobody charges the client the insurer's part by accident, and insurance that can't be read is not "no insurance".
// The practice is the made-up Canadian one of scripts/ops/insurance-test-studios.sql; the card processor is the fake one.
let seed: E2eSeed, account: string, ana: string, visit: string, chart: string;
test.use({ actionTimeout: 20_000 });
test.beforeEach(async () => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedE2eStudio(undefined, { chartingView: "current" });
  const db = new Client({ connectionString: E2E_DB_URL });
  await db.connect();
  try {
    await db.query("set hone.throwaway_database = 'yes'");
    await db.query(readFileSync("scripts/ops/insurance-test-studios.sql", "utf8"));
    await db.query("select pg_temp.insurance_test_studio('CA', $1, $2, $3)", [seed.ownerEmail, (await seedNoStudioAuthUser()).email, seed.studioId]);
  } finally {
    await db.end();
  }
  ana = await client("Ana Sample");
  const open = (await adminQuery(
    `select a.id, s.id as chart from public.appointments a join public.sessions s on s.appointment_id = a.id
      where a.client_id = $1 and a.status = 'completed' and not exists (select 1 from public.visit_bills b where b.appointment_id = a.id)`, [ana])).rows as { id: string; chart: string }[];
  expect(open, "one finished insured visit of Ana's has no payment yet").toHaveLength(1);
  visit = open[0].id; chart = open[0].chart;
  account = await attachSavedCard({ studioId: seed.studioId, clientId: ana });
});
test.afterEach(() => cleanupFakeStripeLedger());
test.afterAll(() => closePool());

const client = async (name: string) => ((await adminQuery(`select id from public.clients where studio_id = $1 and name = $2`, [seed.studioId, name])).rows[0] as { id: string }).id;
const cardAmounts = async () => (await adminQuery(`select amount_cents from public.payment_charge_attempts where appointment_id = $1`, [visit])).rows.map((r) => (r as { amount_cents: number }).amount_cents);

/** Insurance can't be read for this one studio; every other studio keeps the real answer. */
async function whileUnreadable(run: () => Promise<void>) {
  await adminQuery(`alter function public.insurance_covers(uuid, uuid) rename to insurance_covers_kept`);
  try {
    await adminQuery(`create function public.insurance_covers(p_studio_id uuid, p_appointment_id uuid) returns boolean language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $f$
      begin if p_studio_id = '${seed.studioId}' then raise exception 'synthetic read failure' using errcode = '57014'; end if; return public.insurance_covers_kept(p_studio_id, p_appointment_id); end $f$`);
    await run();
  } finally {
    await adminQuery(`drop function if exists public.insurance_covers(uuid, uuid)`);
    await adminQuery(`alter function public.insurance_covers_kept(uuid, uuid) rename to insurance_covers`);
  }
}

/** Presses the way to a card charge as it stands, changing nothing, and expects no $200 anywhere on that way and no charge at the end of it. */
async function pressAsItStands(page: Page, box: Locator) {
  const fullPrice = async (where: string) => {
    expect.soft(await box.getByRole("button", { name: /\$200\.00/ }).count(), `${where}: a button offers the full price`).toBe(0);
    expect.soft(await box.locator("input:visible").evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value).filter((v) => /^200(\.00)?$/.test(v))), `${where}: the full price is filled in`).toEqual([]);
  };
  await fullPrice("form");
  const review = box.getByRole("button", { name: /review card charge/i });
  if ((await review.count()) > 0 && (await review.isEnabled())) {
    const answered = page.waitForResponse((r) => r.request().method() === "POST" && !!r.request().headers()["next-action"], { timeout: 10_000 }).catch(() => null);
    await review.click();
    await answered;
    await fullPrice("after review");
  }
  expect(await cardAmounts(), "no charge of the full price is prepared").not.toContain(20000);
  expect(effectsForAccount(account), "nothing reached the card processor").toHaveLength(0);
}
async function checkout(page: Page): Promise<Locator> {
  await page.goto(`/calendar/${visit}`);
  await page.getByTestId("checkout-button").first().click();
  const modal = modalOf(page), dialog = page.getByTestId("confirm-dialog");
  await expect(modal.or(dialog).first()).toBeVisible();
  await expect(modal.or(dialog).first()).not.toContainText("Loading");
  const card = dialog.getByRole("button", { name: "Card", exact: true });
  if ((await card.count()) > 0 && (await card.isEnabled())) {
    await card.click();
    expect.soft(await dialog.getByRole("button", { name: /\$200\.00/ }).count(), "the first dialog offers the full price").toBe(0);
    await dialog.getByRole("button", { name: /^Continue to card/ }).click();
    await expect(modal).toBeVisible();
    await expect(modal).not.toContainText("Loading");
  }
  return modal.or(dialog).first();
}
async function chartPayment(page: Page): Promise<Locator> {
  await page.goto(`/clients/${ana}/sessions/${chart}`);
  const payment = page.locator("#session-payment");
  await expect(payment).toBeAttached();
  await payment.evaluate((el) => { for (const d of el.querySelectorAll("details")) d.open = true; });
  return payment;
}
async function portal(browser: Browser, who: string): Promise<Page> {
  const raw = randomBytes(32).toString("base64url");
  await adminQuery(`insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1, $2, $3, now() + interval '1 hour')`, [seed.studioId, who, createHash("sha256").update(raw, "utf8").digest("hex")]);
  const context = await browser.newContext({ baseURL: E2E_APP_ORIGIN });
  await context.addCookies([{ name: "hone_portal_session", value: raw, url: E2E_APP_ORIGIN, httpOnly: true, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/portal?view=payments");
  await expect(page.getByRole("heading", { name: "Receipts" })).toBeVisible();
  return page;
}

test("checkout: the card form as it stands does not charge the full price of an insured visit", async ({ page }) => {
  await loginAsOwner(page, seed);
  const box = await checkout(page);
  await expect(box.getByTestId("insurance-offer")).toContainText("$30.00");
  await pressAsItStands(page, box);
});

test("chart page: the payment as it stands does not charge the full price of an insured visit", async ({ page }) => {
  await loginAsOwner(page, seed);
  await pressAsItStands(page, await chartPayment(page));
});

test("the client's part fills in the copay, and the saved card is charged $30 once", async ({ page }) => {
  await loginAsOwner(page, seed);
  const box = await checkout(page);
  await box.getByRole("button", { name: "Take the client's part" }).click();
  const pay = page.getByTestId("split-visit-payments");
  await pay.getByRole("radiogroup").getByText("Card", { exact: true }).click();
  await expect(pay.getByLabel(/^Amount/)).toHaveValue("30.00");
  await pay.getByRole("button", { name: /^Charge card \$30\.00/ }).click();
  await expect(pay.getByTestId("split-note")).toHaveText("Card payment received.");
  expect(await cardAmounts()).toEqual([3000]);
  expect(effectsForAccount(account).map((c) => c.amountCents)).toEqual([3000]);
  await page.reload();
  await expect(page.getByRole("main")).not.toContainText("Remaining balance $170.00");
});

test("insurance that can't be read is not treated as no insurance, at checkout and on the chart page", async ({ page }) => {
  await loginAsOwner(page, seed);
  await whileUnreadable(async () => {
    await pressAsItStands(page, await checkout(page));
    await pressAsItStands(page, await chartPayment(page));
  });
});

test("portal: a waiting, part-paid or refused claim, and one that can't be read, asks the client for nothing", async ({ browser }) => {
  const names = ["Bea Sample", "Cal Sample", "Dee Sample"];
  for (const name of names) {
    const page = await portal(browser, await client(name));
    await expect(page.getByTestId("portal-part-paid"), name).toHaveCount(0);
    await page.context().close();
  }
  await whileUnreadable(async () => {
    for (const name of names) {
      const page = await portal(browser, await client(name));
      await expect(page.getByRole("main"), `${name}, unreadable`).not.toContainText("Remaining balance");
      await page.context().close();
    }
  });
});

test("the outstanding list never puts a waiting visit to the client, also when insurance can't be read", async ({ page }) => {
  await loginAsOwner(page, seed);
  const absent = async () => {
    await page.goto("/financials/outstanding");
    await expect(page.getByRole("heading", { level: 1, name: "Outstanding balances" })).toBeVisible();
    for (const name of ["Bea Sample", "Cal Sample", "Dee Sample"]) await expect(page.getByTestId("app-main")).not.toContainText(name);
  };
  await absent();
  await whileUnreadable(absent);
});

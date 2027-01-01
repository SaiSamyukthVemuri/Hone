import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { getOwnerPractitionerId, seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
test("owner configures 48-hour and same-day fees, enables separately, and cannot use stale policy rules", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const jurisdiction = await sql<{ out_result: string }>(
    `select * from public.set_studio_payment_jurisdiction($1,'CA','cad',$2,$3,false,$4)`,
    [
      seed.studioId,
      "fixture:cancellation-tiers",
      "Synthetic verified payment currency",
      `fixture:${seed.runId}`,
    ],
  );
  expect(jurisdiction[0]?.out_result).toBe("initialized");
  await sql(
    `update public.studios set cancellation_policy_text=$2, no_show_policy_text='' where id=$1`,
    [seed.studioId, "Less than 48 hours: 50%. Same-day cancellations: 100%."],
  );
  await loginAsOwner(page, seed);
  await page.goto("/settings/payments/fees");
  const card = page.getByRole("region", {
    name: "Late cancellation fee",
    exact: true,
  });
  const toggle = card.getByRole("switch", {
    name: "Allow late cancellation fees",
  });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(toggle).toBeDisabled();
  await card.getByRole("spinbutton", { name: "Notice window" }).fill("48");
  await card.locator("#notice-rate-value").fill("50");
  await card.locator("#same-rate-value").fill("100");
  await card
    .getByText("Review your cancellation policy", { exact: true })
    .click();
  await expect(
    card.getByText("Less than 48 hours: 50%. Same-day cancellations: 100%.", {
      exact: true,
    }),
  ).toBeVisible();
  await card.getByRole("checkbox").check();
  await card.getByRole("button", { name: "Save rules", exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          await sql(
            `select enabled from public.studio_cancellation_fee_rules where studio_id=$1`,
            [seed.studioId],
          )
        )[0]?.enabled,
    )
    .toBe(false);
  await page.reload();
  await expect(card.locator("#notice-rate-value")).toHaveValue("50");
  await expect(card.locator("#same-rate-value")).toHaveValue("100");
  await toggle.click();
  await expect(page.getByRole("alertdialog")).toContainText(
    "50% with less than 48 hours",
  );
  await expect(page.getByRole("alertdialog")).toContainText(
    "100% on the same day",
  );
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(
      async () =>
        (
          await sql(
            `select enabled from public.studio_cancellation_fee_rules where studio_id=$1`,
            [seed.studioId],
          )
        )[0]?.enabled,
    )
    .toBe(true);
  expect(
    (
      await sql(`select no_show_fee_enabled from public.studios where id=$1`, [
        seed.studioId,
      ])
    )[0].no_show_fee_enabled,
  ).toBe(false);
  expect(
    (
      await sql(
        `select count(*)::int n from public.payment_charge_attempts where studio_id=$1`,
        [seed.studioId],
      )
    )[0].n,
  ).toBe(0);
  await sql(
    `update public.studios set cancellation_policy_text='Changed policy' where id=$1`,
    [seed.studioId],
  );
  await page.reload();
  await expect(card.getByText(/The cancellation policy changed/)).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(toggle).toBeDisabled();
});

// The owner sets the studio's country and client currency in Settings, Payments, Country & currency.
const VIEWPORTS = [
  { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  { name: "phone-390", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  { name: "tablet-810", use: { viewport: { width: 810, height: 1080 }, hasTouch: true } },
] as const;

const COUNTRY_PAGE = "/settings/payments/country";

async function settlement(seed: E2eSeed, currency: "cad" | "usd"): Promise<void> {
  const practitionerId = await getOwnerPractitionerId(seed.studioId);
  await sql(
    `begin;
     set local session_replication_role = replica;
     insert into public.appointment_settlements
       (studio_id, appointment_id, method, amount_cents, recorded_by_practitioner_id, currency)
     values ('${seed.studioId}', '${randomUUID()}', 'paid_cash', 4500, '${practitionerId}', '${currency}');
     commit;`,
  );
}

async function setCanadaAsOwner(seed: E2eSeed): Promise<void> {
  const [row] = await sql<{ out_result: string }>(
    `select * from public.set_studio_payment_jurisdiction($1,'CA','cad',$2,$3,false,$4)`,
    [seed.studioId, "fixture:country-currency", "Synthetic country for the e2e run", `fixture:${seed.runId}`],
  );
  expect(row?.out_result).toBe("initialized");
}

async function stored(seed: E2eSeed) {
  return sql<{ payment_country: string; payment_currency: string }>(
    `select payment_country, payment_currency from public.studio_payment_jurisdictions where studio_id = $1`,
    [seed.studioId],
  );
}

// Next's route announcer is also role=alert, so the refusal is found by its text.
function refusal(page: Page, start: string) {
  return page.getByRole("alert").filter({ hasText: start });
}

function countrySelect(page: Page) {
  return page.getByRole("combobox", { name: /^Country/ });
}

for (const vp of VIEWPORTS) {
  test.describe(`country and currency (${vp.name})`, () => {
    test.use(vp.use);

    test("an owner with no country picks Canada and sees CAD", async ({ page }) => {
      const seed = await seedE2eStudio();
      await loginAsOwner(page, seed);
      await page.goto(COUNTRY_PAGE);
      await expect(page.getByRole("heading", { name: "Country & currency" })).toBeVisible();
      const select = countrySelect(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await expect(select).toHaveValue("");
      await expect(page.getByRole("button", { name: "Save country" })).toBeDisabled();

      await select.selectOption("CA");
      await expect(page.getByText("Clients pay in Canadian dollars (CAD).")).toBeVisible();
      await page.getByRole("button", { name: "Save country" }).click();

      await expect(page.getByTestId("country-currency-saved")).toContainText("Canada · Canadian dollars (CAD)");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await expect.poll(() => stored(seed)).toEqual([{ payment_country: "CA", payment_currency: "cad" }]);
      await page.reload();
      await expect(page.getByTestId("country-currency-saved")).toContainText("Canada · Canadian dollars (CAD)");
      await expect(page.getByRole("button", { name: "Change country" })).toBeDisabled();
    });
  });
}

test.describe("country and currency refusals and access", () => {
  test("a studio whose payments conflict with the choice is refused and flagged for support", async ({ page }) => {
    const seed = await seedE2eStudio();
    await settlement(seed, "usd");
    await loginAsOwner(page, seed);
    await page.goto(COUNTRY_PAGE);
    await countrySelect(page).selectOption("CA");
    await page.getByRole("button", { name: "Save country" }).click();

    await expect(refusal(page, "Some of your recorded payments")).toContainText(
      "Some of your recorded payments or bills are not in Canadian dollars, so your studio can't be set to Canada. Choose the country they belong to, or email hello@hone.care.",
    );
    expect(await stored(seed)).toEqual([]);
    const alerts = await sql<{ n: number }>(
      `select count(*)::int as n from public.ops_alerts where event = 'studio_country_needs_support' and studio_id = $1`,
      [seed.studioId],
    );
    expect(alerts[0]?.n).toBe(1);
  });

  test("a change is refused once a payment exists", async ({ page }) => {
    const seed = await seedE2eStudio();
    await setCanadaAsOwner(seed);
    await loginAsOwner(page, seed);
    await page.goto(COUNTRY_PAGE);
    await expect(page.getByTestId("country-currency-saved")).toContainText("Canada");

    // A payment recorded after the page loaded: the save itself is refused.
    await settlement(seed, "cad");
    await countrySelect(page).selectOption("US");
    await page.getByRole("button", { name: "Change country" }).click();
    await expect(refusal(page, "Your studio already has payments")).toContainText(
      "Your studio already has payments or bills, so its country can't be changed here.",
    );
    expect(await stored(seed)).toEqual([{ payment_country: "CA", payment_currency: "cad" }]);

    // On the next visit the section is locked and offers no choice.
    await page.reload();
    await expect(page.getByTestId("country-currency-locked")).toContainText(
      "Your studio already has payments or bills, so its country can't be changed here.",
    );
    await expect(countrySelect(page)).toHaveCount(0);
  });

  test("a non-owner can neither see nor edit the section", async ({ page }) => {
    const seed = await seedE2eStudio();
    const member = await seedE2eMember(seed);
    await loginByMagicLink(page, member.email);
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Country & currency" })).toHaveCount(0);

    await page.goto(COUNTRY_PAGE);
    await expect(page.getByText("Only the studio owner can set the country and currency.")).toBeVisible();
    await expect(countrySelect(page)).toHaveCount(0);
    expect(await stored(seed)).toEqual([]);
  });

  test("the Taxes prompt links to the section", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/settings");
    await expect(page.getByRole("link", { name: "Country & currency" }).first()).toBeAttached();

    await page.goto("/settings/payments/taxes");
    const prompt = page.getByTestId("country-currency-prompt");
    await expect(prompt).toContainText("Set your studio's country and currency before you turn on tax collection.");
    await prompt.getByRole("link", { name: "Set country & currency" }).click();
    await expect(page).toHaveURL(new RegExp(`${COUNTRY_PAGE}$`));
    await expect(countrySelect(page)).toBeVisible();
  });
});

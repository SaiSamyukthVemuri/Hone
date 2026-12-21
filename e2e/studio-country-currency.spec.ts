import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { getOwnerPractitionerId, seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

// HON-90: the owner sets the studio's country and client currency in Settings, Payments, Country & currency.
// Each test seeds its own studio with no country, at desktop, phone (390) and tablet (810) widths.

const VIEWPORTS = [
  { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  { name: "phone-390", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  { name: "tablet-810", use: { viewport: { width: 810, height: 1080 }, hasTouch: true } },
] as const;

const PAGE = "/settings/payments/country";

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
      await page.goto(PAGE);
      await expect(page.getByRole("heading", { name: "Country & currency" })).toBeVisible();
      const select = countrySelect(page);
      await expect(select).toHaveValue("");
      await expect(page.getByRole("button", { name: "Save country" })).toBeDisabled();

      await select.selectOption("CA");
      await expect(page.getByText("Clients pay in Canadian dollars (CAD).")).toBeVisible();
      await page.getByRole("button", { name: "Save country" }).click();

      await expect(page.getByTestId("country-currency-saved")).toContainText("Country: Canada · Currency: CAD");
      await expect.poll(() => stored(seed)).toEqual([{ payment_country: "CA", payment_currency: "cad" }]);
      await page.reload();
      await expect(page.getByTestId("country-currency-saved")).toContainText("Country: Canada · Currency: CAD");
      await expect(countrySelect(page)).toHaveCount(0);
      await page.getByRole("button", { name: "Change", exact: true }).click();
      await expect(countrySelect(page)).toHaveValue("CA");
      await expect(page.getByRole("button", { name: "Change country" })).toBeDisabled();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(countrySelect(page)).toHaveCount(0);
    });

    test("a studio whose payments conflict with the choice is refused and flagged for support", async ({ page }) => {
      const seed = await seedE2eStudio();
      await settlement(seed, "usd");
      await loginAsOwner(page, seed);
      await page.goto(PAGE);
      await countrySelect(page).selectOption("CA");
      await page.getByRole("button", { name: "Save country" }).click();

      await expect(refusal(page, "Your recorded payments")).toContainText(
        "Your recorded payments are in another currency, so the studio can't be set to Canada here. Hone support has been told and will contact you.",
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
      await page.goto(PAGE);
      await expect(page.getByTestId("country-currency-saved")).toContainText("Canada");

      // A payment recorded after the page loaded: the save itself is refused.
      await settlement(seed, "cad");
      await page.getByRole("button", { name: "Change", exact: true }).click();
      await countrySelect(page).selectOption("US");
      await page.getByRole("button", { name: "Change country" }).click();
      await expect(refusal(page, "Your studio already has payments")).toContainText(
        "Your studio already has payments recorded, so its country can't be changed here.",
      );
      expect(await stored(seed)).toEqual([{ payment_country: "CA", payment_currency: "cad" }]);

      // On the next visit the section is locked and offers no choice.
      await page.reload();
      await expect(page.getByTestId("country-currency-locked")).toContainText(
        "Your studio already has payments recorded in this currency, so its country can't be changed here.",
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

      await page.goto(PAGE);
      await expect(page.getByText("Only the studio owner can set the country and currency.")).toBeVisible();
      await expect(countrySelect(page)).toHaveCount(0);
      expect(await stored(seed)).toEqual([]);
    });

    test("Taxes asks for the country inline when setup starts", async ({ page }) => {
      const seed = await seedE2eStudio();
      await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'studio_taxes' and mode = 'off'`);
      await sql(
        `insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`,
        [seed.studioId],
      );
      const [taxes] = await sql<{ on: boolean }>(`select public.platform_rollout_enabled_for('studio_taxes', $1) as on`, [seed.studioId]);
      expect(taxes.on).toBe(true);
      await loginAsOwner(page, seed);
      await page.goto("/settings/payments/taxes");
      await page.getByRole("button", { name: "Enable tax collection" }).click();
      await expect(page.getByText("First, choose your studio's country")).toBeVisible();
      await expect(countrySelect(page)).toBeVisible();
    });
  });
}

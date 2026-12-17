import { expect, test, type Page } from "@playwright/test";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

// HON-90: the owner turns on tax collection through the three-step setup, manages it, and turns it off.
// Each test seeds its own studio, at desktop, tablet (810) and phone (390) widths.

const VIEWPORTS = [
  { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  { name: "tablet-810", use: { viewport: { width: 810, height: 1080 }, hasTouch: true } },
  { name: "phone-390", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
] as const;

const PAGE = "/settings/payments/taxes";
const SHOTS = process.env.TAX_SETUP_SHOTS;

async function shot(page: Page, width: string, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${width}-${name}.png`, fullPage: true });
}

async function taxStudio(withCountry: boolean): Promise<E2eSeed> {
  const seed = await seedE2eStudio();
  // Pilot mode reaches only enrolled studios, so other workers' studios are unaffected.
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'studio_taxes' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [seed.studioId]);
  if (withCountry) {
    const [row] = await sql<{ out_result: string }>(`select * from public.set_studio_payment_jurisdiction($1,'CA','cad',$2,$3,false,$4)`, [
      seed.studioId, "fixture:tax-setup", "Synthetic country for the e2e run", `fixture:${seed.runId}`,
    ]);
    expect(row?.out_result).toBe("initialized");
  }
  await sql(
    `insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active, sort_order)
     values ($1, 'Facial', 'consultation', 30, 8000, true, 1), ($1, 'Peel', 'consultation', 30, 12000, true, 2)`,
    [seed.studioId],
  );
  return seed;
}

async function written(seed: E2eSeed) {
  const [row] = await sql<{ taxes: number; choices: number; collection: string | null }>(
    `select (select count(*)::int from public.studio_taxes where studio_id = $1) as taxes,
            (select count(*)::int from public.studio_tax_services where studio_id = $1) as choices,
            (select collection from public.studio_tax_settings where studio_id = $1 order by version desc limit 1) as collection`,
    [seed.studioId],
  );
  return row;
}

function step(page: Page) {
  return page.locator("[aria-current='step']");
}

function service(page: Page, name: string) {
  return page.locator("[data-service]").filter({ hasText: name });
}

async function enableThroughSetup(page: Page, seed: E2eSeed, width = "", shots = false): Promise<void> {
  await page.goto(PAGE);
  await expect(page.getByText("Tax collection is off")).toBeVisible();
  await expect(step(page)).toContainText("Turn on");
  if (shots) await shot(page, width, "1-turn-on");
  await page.getByRole("button", { name: "Enable tax collection" }).click();

  if (!shots) {
    await expect(step(page)).toContainText("Tax rates");
  } else {
    await expect(page.getByText("First, choose your studio's country")).toBeVisible();
    await shot(page, width, "1b-country-inline");
    await page.getByRole("combobox", { name: /^Country/ }).selectOption("CA");
    await page.getByLabel(/My existing prices and fees are in Canadian dollars/).check();
    await page.getByRole("button", { name: "Save country" }).click();
    await expect(step(page)).toContainText("Tax rates");
  }

  await page.locator("input[name='rate-label']").fill("hst");
  await page.locator("input[name='rate-percent']").click();
  await expect(page.locator("input[name='rate-label']")).toHaveValue("HST");
  await page.locator("input[name='rate-percent']").fill("13");
  await page.locator("input[name='rate-starts']").fill("2026-01-01");
  await page.getByLabel(/^Registration number/).fill("123456789RT0001");
  await page.getByLabel("I've checked that these rates are correct").check();
  if (shots) await shot(page, width, "2-tax-rates");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(step(page)).toContainText("Services");
  await expect(service(page, "Facial")).toContainText("$80.00 CAD");
  await expect(service(page, "Facial")).toContainText("$90.40 CAD");
  await expect(service(page, "Peel")).toContainText("$135.60 CAD");
  await service(page, "E2E Consultation").getByRole("checkbox").uncheck();
  await expect(service(page, "E2E Consultation")).toContainText("Not taxed");
  if (shots) await shot(page, width, "3-services");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(step(page)).toContainText("Review");
  await expect(page.getByTestId("tax-review")).toContainText("HST 13%");
  await expect(page.getByTestId("tax-review")).toContainText("123456789RT0001");
  await expect(page.locator("[data-review-service]").filter({ hasText: "Facial" })).toContainText("$90.40 CAD");
  await page.getByLabel(/I accept responsibility for tax registration/).check();
  if (shots) await shot(page, width, "4-review");

  expect(await written(seed)).toEqual({ taxes: 0, choices: 0, collection: null });
  await page.getByRole("button", { name: "Confirm and enable taxes" }).click();
  await expect(page.getByTestId("tax-collection-status")).toContainText("Tax collection is on");
  if (shots) await shot(page, width, "5-managing");
}

for (const vp of VIEWPORTS) {
  test.describe(`guided tax setup (${vp.name})`, () => {
    test.use(vp.use);

    test("a new studio sets its country and enables tax end to end, with nothing written before the confirmation", async ({ page }) => {
      const seed = await taxStudio(false);
      await loginAsOwner(page, seed);
      await enableThroughSetup(page, seed, vp.name, true);
      expect(await written(seed)).toEqual({ taxes: 1, choices: 3, collection: "on" });
      const [hst] = await sql<{ label: string; rate_milli_pct: number }>(`select label, rate_milli_pct from public.studio_taxes where studio_id = $1`, [seed.studioId]);
      expect(hst).toEqual({ label: "HST", rate_milli_pct: 13000 });
    });

    test("an interrupted setup keeps what was entered", async ({ page }) => {
      const seed = await taxStudio(true);
      await loginAsOwner(page, seed);
      await page.goto(PAGE);
      await page.getByRole("button", { name: "Enable tax collection" }).click();
      await page.locator("input[name='rate-label']").fill("GST");
      await page.locator("input[name='rate-percent']").fill("5");
      await page.reload();
      await expect(step(page)).toContainText("Tax rates");
      await expect(page.locator("input[name='rate-label']")).toHaveValue("GST");
      await expect(page.locator("input[name='rate-percent']")).toHaveValue("5");
      expect(await written(seed)).toEqual({ taxes: 0, choices: 0, collection: null });
    });

    test("after activation the owner adds a rate and moves a service onto it", async ({ page }) => {
      const seed = await taxStudio(true);
      await loginAsOwner(page, seed);
      await enableThroughSetup(page, seed);
      await page.getByText("Add a rate", { exact: true }).click();
      const form = page.getByTestId("new-tax-form");
      await form.locator("input[name='label']").fill("gst");
      await form.locator("input[name='rate']").click();
      await expect(form.locator("input[name='label']")).toHaveValue("GST");
      await form.locator("input[name='rate']").fill("5");
      await form.locator("input[name='effective_from']").fill("2026-01-01");
      await form.locator("input[name='rate_confirmed']").check();
      await form.getByRole("button", { name: "Add tax" }).click();
      await expect(page.locator("li").filter({ hasText: "GST" }).first()).toBeVisible();

      await page.getByRole("combobox", { name: "Tax for Facial" }).selectOption({ label: "GST (5%)" });
      await expect(service(page, "Facial")).toContainText("$84.00 CAD");
      await expect.poll(async () => (await sql<{ label: string }>(
        `select t.label from public.studio_tax_services c join public.studio_taxes t on t.id = c.studio_tax_id
          join public.services s on s.id = c.service_id where c.studio_id = $1 and s.name = 'Facial'`,
        [seed.studioId],
      ))[0]?.label).toBe("GST");
    });

    test("the owner turns tax collection off through a confirmation, and past rates stay", async ({ page }) => {
      const seed = await taxStudio(true);
      await loginAsOwner(page, seed);
      await enableThroughSetup(page, seed);
      await page.getByRole("button", { name: "Turn off tax collection" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Past bills, receipts and refunds keep their tax details.");
      if (vp.name !== "tablet-810") await shot(page, vp.name, "6-turn-off-dialog");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      expect((await written(seed)).collection).toBe("on");

      await page.getByRole("button", { name: "Turn off tax collection" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Turn off", exact: true }).click();
      await expect(page.getByText("Tax collection is off")).toBeVisible();
      await expect(page.getByRole("button", { name: "Enable tax collection" })).toBeVisible();
      expect(await written(seed)).toEqual({ taxes: 1, choices: 3, collection: "off" });
    });
  });
}

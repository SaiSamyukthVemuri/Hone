import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const review = "/financials/analytics/review";
const timeout = 30_000;

async function history(seed: E2eSeed) {
  await sql(
    `insert into public.studio_payment_jurisdictions
        (studio_id, payment_country, payment_currency, source, verification_reference)
      values ($1, 'CA', 'cad', 'operator', 'synthetic review')`,
    [seed.studioId],
  );
  const rows = await sql<{ id: string }>(
    `with person as (
       insert into public.clients (id, studio_id, name, email)
       values (gen_random_uuid(), $1, 'Review Fixture Client', $2)
       returning id
     ), service as (
       insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active)
       values ($1, 'Review Forecast', 'consultation', 30, 5001, true)
       returning id
     ), starts as (
       select (((now() at time zone s.timezone)::date - n) + time '12:00') at time zone s.timezone as t
       from public.studios s cross join generate_series(1,84) n
       where s.id = $1
     )
     insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     select gen_random_uuid(), $1, p.id, person.id, service.id, t, t + interval '30 minutes',
            30, 0, t + interval '30 minutes', 'completed'
     from public.practitioners p cross join person cross join service cross join starts
     where p.studio_id = $1 and p.role = 'owner' returning id`,
    [seed.studioId, "review-" + seed.runId + "@harness.local"],
  );
  expect(rows).toHaveLength(84);
}

test("owner downloads an aggregate forecast, checks it and rejects a different studio", async ({ page }) => {
  const seed = await seedE2eStudio();
  await history(seed);
  await loginAsOwner(page, seed);
  await page.goto("/financials/analytics/sources");
  await page.getByRole("link", { name: "Monthly review", exact: true }).click({ timeout });
  await expect(page.getByRole("heading", { name: "Monthly review", exact: true })).toBeVisible({ timeout });
  await expect(page.getByText(/^84 appointments checked/)).toBeVisible();
  const picker = page.locator('input[name="month"]');
  const previous = await picker.inputValue();
  const earlier = new Date(previous + "-01T00:00:00Z");
  earlier.setUTCMonth(earlier.getUTCMonth() - 1);
  const selected = earlier.toISOString().slice(0, 7);
  await picker.fill(selected);
  await page.getByRole("button", { name: "Review month", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What changed in " + selected })).toBeVisible({ timeout });
  await page.getByRole("link", { name: "Forecast upcoming service value" }).click();
  const save = page.getByRole("button", { name: "Save forecast", exact: true });
  await expect(save).toBeVisible({ timeout });
  await expect(picker).toHaveValue(selected);
  const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
  const raw = await readFile(await download.path(), "utf8");
  expect(raw).not.toContain("Review Fixture Client");
  expect(raw).not.toContain("@harness.local");
  const snapshot = JSON.parse(raw);
  expect(snapshot).toMatchObject({
    studioId: seed.studioId, currency: "cad",
    scenarios: [
      { days: 30, minutes: { typical: 900 }, value: { typical: 150030 } },
      { days: 90, minutes: { typical: 2700 }, value: { typical: 450090 } },
    ],
  });
  const choose = page.locator('input[name="forecasts"]');
  const check = page.getByRole("button", { name: "Compare forecasts" });
  await choose.setInputFiles(await download.path());
  await check.click();
  const pending = page.getByText("Waiting for the period to close.", { exact: true });
  await expect(pending).toHaveCount(2, { timeout });
  const other = await seedE2eStudio();
  await choose.setInputFiles({
    name: "different-studio.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...snapshot, studioId: other.studioId })),
  });
  await check.click();
  await expect(page.getByText(/^Could not compare/)).toBeVisible({ timeout });
  await expect(pending).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(save).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("practitioners cannot view, save or compare a forecast even with the forecast query", async ({ page }) => {
  const seed = await seedE2eStudio();
  const member = await seedE2eMember(seed);
  await loginByMagicLink(page, member.email);
  await page.goto(review + "?forecast=1");
  await expect(page.getByText("Only the studio owner can see the monthly review.")).toBeVisible({ timeout });
  await expect(page.getByRole("heading", { name: "Data quality" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save forecast" })).toHaveCount(0);
  await expect(page.locator('input[name="forecasts"]')).toHaveCount(0);
});

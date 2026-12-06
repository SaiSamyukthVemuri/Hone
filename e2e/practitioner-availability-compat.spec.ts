import { test, expect } from "@playwright/test";
import { seedE2eStudio, getStudioWeeklyDefaults, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

test.describe.configure({ mode: "serial" });

let seed: E2eSeed;

function weekdayHours(
  rows: Awaited<ReturnType<typeof getStudioWeeklyDefaults>>,
) {
  return rows
    .filter((r) => r.practitioner_id === null && r.day_of_week >= 1 && r.day_of_week <= 5 && r.is_open)
    .map((r) => `${String(r.open_time).slice(0, 5)}-${String(r.close_time).slice(0, 5)}`);
}

test("flag-OFF owner can save AND update weekly studio hours (0135 upsert compatibility)", async ({
  page,
}) => {
  expect(E2E_APP_ORIGIN).toMatch(/^https?:\/\/(localhost|127\.0\.0\.1)/);
  seed = await seedE2eStudio();

  await loginAsOwner(page, seed);
  await page.goto("/settings/availability");
  await expect(page.getByRole("heading", { name: /availability/i })).toBeVisible();

  await page.getByRole("button", { name: /Weekdays 9/ }).click();
  await page.getByRole("button", { name: /^Replace$/ }).click();
  await expect
    .poll(async () => weekdayHours(await getStudioWeeklyDefaults(seed.studioId)).sort())
    .toEqual(["09:00-17:00", "09:00-17:00", "09:00-17:00", "09:00-17:00", "09:00-17:00"]);
  await expect(page.getByText(/Replace current hours with/)).toHaveCount(0);

  const afterFirst = await getStudioWeeklyDefaults(seed.studioId);
  expect(afterFirst.every((r) => r.practitioner_id === null)).toBe(true);

  await page.getByRole("button", { name: /Weekdays 10/ }).click();
  await page.getByRole("button", { name: /^Replace$/ }).click();
  await expect
    .poll(async () => weekdayHours(await getStudioWeeklyDefaults(seed.studioId)).sort())
    .toEqual(["10:00-18:00", "10:00-18:00", "10:00-18:00", "10:00-18:00", "10:00-18:00"]);

  const afterSecond = await getStudioWeeklyDefaults(seed.studioId);
  expect(afterSecond.filter((r) => r.practitioner_id === null).length).toBe(
    afterSecond.length,
  );
});

test("a preset chosen while the previous save is finishing survives that save", async ({
  page,
}) => {
  expect(E2E_APP_ORIGIN).toMatch(/^https?:\/\/(localhost|127\.0\.0\.1)/);
  seed = await seedE2eStudio();
  await loginAsOwner(page, seed);
  await page.goto("/settings/availability");
  await expect(page.getByRole("heading", { name: /availability/i })).toBeVisible();

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let heldOne = false;
  await page.route("**/settings/availability", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.headers()["next-action"] && !heldOne) {
      heldOne = true;
      await held;
    }
    await route.continue();
  });

  await page.getByRole("button", { name: /Weekdays 9/ }).click();
  await page.getByRole("button", { name: /^Replace$/ }).click();
  await expect(page.getByRole("button", { name: "Applying…" })).toBeVisible();

  await page.getByRole("button", { name: /Weekdays 10/ }).click();
  await expect(page.getByText(/Replace current hours with/)).toContainText("Weekdays 10");
  await expect(page.getByRole("button", { name: /^Replace$/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Applying…" })).toHaveCount(0);

  release();
  await expect(page.getByRole("button", { name: /^Replace$/ })).toBeEnabled();
  await expect(page.getByText(/Replace current hours with/)).toContainText("Weekdays 10");
  await page.getByRole("button", { name: /^Replace$/ }).click();
  await expect
    .poll(async () => weekdayHours(await getStudioWeeklyDefaults(seed.studioId)).sort())
    .toEqual(["10:00-18:00", "10:00-18:00", "10:00-18:00", "10:00-18:00", "10:00-18:00"]);
});

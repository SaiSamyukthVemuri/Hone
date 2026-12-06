import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  setStudioGoogleCalendarConnectionEnabled,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

test("owner Integrations page: sync-off banner + connect fails closed when unconfigured", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  await setStudioGoogleCalendarConnectionEnabled(seed.studioId, true);
  await loginAsOwner(page, seed);

  await page.goto("/settings/integrations/google-calendar");
  await expect(page.getByRole("heading", { name: /^Google Calendar$/ }).first()).toBeVisible();

  await expect(page.getByTestId("integrations-sync-off")).toBeVisible();
  await expect(page.getByText(/synchronization is currently off/i)).toBeVisible();

  await expect(page.getByRole("heading", { name: /^Google Calendar$/ }).first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: /connect google calendar/i }),
  ).toBeVisible();

  await page.getByRole("button", { name: /connect google calendar/i }).click();
  await expect(page.getByText(/not configured yet/i)).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/settings\/integrations/);
});

test("non-owner practitioner cannot access the Integrations page", async ({ page }) => {
  const seed = await seedE2eStudio();
  await setStudioGoogleCalendarConnectionEnabled(seed.studioId, true);
  const member = await seedE2eMember(seed);
  await loginByMagicLink(page, member.email);

  await page.goto("/settings/integrations/google-calendar");
  await expect(page).toHaveURL(/\/settings\/integrations\/google-calendar/);
  await expect(page.getByTestId("owner-only-denied")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Integrations$/ })).toHaveCount(0);
});

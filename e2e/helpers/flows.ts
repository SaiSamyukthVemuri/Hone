import { expect, type Page } from "@playwright/test";
import type { E2eSeed } from "./seed";
import { listMessageIds, waitForMagicLink } from "./mail";
import { E2E_APP_ORIGIN } from "./local-env";
import { followMagicLinkWebkit, installWebkitLocalhostFix, isWebKit } from "./webkit-localhost";

export async function bookAppointment(page: Page, s: E2eSeed, date?: string): Promise<void> {
  await page.goto(`/book/${s.slug}`);
  await expect(page.getByText(s.studioName).first()).toBeVisible();
  await page.getByRole("button", { name: /new client/i }).click();
  if (date) await page.getByLabel(/^date/i).fill(date);
  const slotButton = page.getByRole("button", {
    name: /^\d{1,2}:\d{2} (AM|PM)$/,
  });
  const nextDay = page.getByRole("button", {
    name: /^next available( day)?$/i,
  });
  await expect(async () => {
    const slots = await slotButton.count();
    const next = await nextDay.count();
    expect(slots + next).toBeGreaterThan(0);
  }).toPass({ timeout: 20_000 });
  if ((await slotButton.count()) === 0) {
    await nextDay.click();
    await expect(slotButton.first()).toBeVisible({ timeout: 20_000 });
  }
  await slotButton.first().click();
  await page.getByLabel(/your name/i).fill(s.clientName);
  await page.getByLabel(/^email/i).fill(s.clientEmail);
  await page.getByLabel(/phone/i).fill("+1 555 555 0123");
  await page.getByRole("button", { name: /book appointment/i }).click();
  await expect(
    page.getByRole("heading", { name: /your appointment is booked/i }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(s.clientEmail).first()).toBeVisible();
}

export async function loginByMagicLink(page: Page, email: string): Promise<void> {
  const webkit = isWebKit(page);
  if (webkit) await installWebkitLocalhostFix(page.context());
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen });
  if (webkit) await followMagicLinkWebkit(page, link);
  else await page.goto(link);
  await page.waitForURL(/dashboard/, { timeout: 30_000 });
}

export async function loginAsOwner(page: Page, s: E2eSeed): Promise<void> {
  await loginByMagicLink(page, s.ownerEmail);
}

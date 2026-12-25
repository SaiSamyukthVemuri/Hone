import { expect, type Page } from "@playwright/test";
import { sql } from "./seed";

export type NewStudio = {
  name: string;
  slug: string;
  ownerEmail: string;
  country?: "CA" | "US";
  region?: string;
  timezone?: string;
  plan?: "solo" | "studio";
  arrangement?: "complimentary" | "free_until";
  freeThrough?: string;
};

export async function fillStudioInformation(page: Page, studio: NewStudio): Promise<void> {
  await page.locator("#ownerFirstName").fill("Example");
  await page.locator("#ownerLastName").fill("Owner");
  await page.locator("#ownerEmail").fill(studio.ownerEmail);
  await page.locator("#name").fill(studio.name);
  await page.locator("#slug").fill(studio.slug);
  await page.locator("#country").selectOption(studio.country ?? "CA");
  await page.locator("#region").selectOption(studio.region ?? "ON");
  await page.locator("#timezone").selectOption(studio.timezone ?? "America/Toronto");
}

export async function fillOfferUpToReview(page: Page, studio: NewStudio): Promise<void> {
  const step = (name: string) => expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  const next = (to: string) => page.getByRole("button", { name: "Continue to " + to }).click();
  await step("Studio information");
  await fillStudioInformation(page, studio);
  await next("plan");
  await step("Subscription plan");
  await page.locator('input[name="plan"][value="' + (studio.plan ?? "studio") + '"]').check();
  await next("arrangement");
  await step("What will this studio pay?");
  await page.locator('input[name="pays"][value="free"]').check();
  await page.locator('input[name="arrangement"][value="' + (studio.arrangement ?? "complimentary") + '"]').check();
  if (studio.freeThrough) await page.locator("#freeThrough").fill(studio.freeThrough);
  await next("payment");
  await step("Payment and activation");
  await next("review");
  await step("Review and send");
}

export async function studioBySlug(slug: string): Promise<{ id: string; country: string; currency: string; timezone: string } | null> {
  const rows = await sql<{ id: string; country: string; currency: string; timezone: string }>(
    "select s.id, s.timezone, j.payment_country as country, j.payment_currency as currency from public.studios s join public.studio_payment_jurisdictions j on j.studio_id = s.id where s.slug = $1",
    [slug],
  );
  return rows[0] ?? null;
}

export async function invitationEmails(studioId: string): Promise<{ state: string; attempts: number; subject: string; html: string }[]> {
  return sql(
    "select state, attempts, payload->>'subject' as subject, payload->>'html' as html from public.hone_studio_messages where studio_id = $1 order by created_at",
    [studioId],
  );
}

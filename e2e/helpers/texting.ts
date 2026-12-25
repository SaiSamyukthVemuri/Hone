import { expect, type Locator, type Page } from "@playwright/test";
import { sql } from "./seed";

export const TEXTING_SETUP = "/settings/integrations/text-messaging";

type Sender = { id: string; phone_number: string; status: string };

export async function setStudioCountry(studioId: string, country: "US" | "CA"): Promise<void> {
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1, $2, $3, 'operator', 'synthetic texting browser fixture') on conflict do nothing`,
    [studioId, country, country === "US" ? "usd" : "cad"],
  );
  expect(
    await sql(`select payment_country from public.studio_payment_jurisdictions where studio_id = $1`, [studioId]),
    "no other spec may seed this studio in another country",
  ).toEqual([{ payment_country: country }]);
}

export async function liveSenders(studioId: string): Promise<Sender[]> {
  return sql<Sender>(
    `select id::text, phone_number, status from public.studio_sms_senders where studio_id = $1 and status <> 'released'`,
    [studioId],
  );
}

type Kinds = Record<"Booking confirmations" | "24-hour reminders" | "2-hour reminders", boolean>;

/** The ticks the owner sees, before the approval. */
export async function expectTextKinds(within: Locator, kinds: Kinds): Promise<void> {
  for (const [label, on] of Object.entries(kinds)) await expect(within.getByLabel(label), label).toBeChecked({ checked: on });
}

export async function getOwnNumber(page: Page, studioId: string): Promise<string> {
  await page.goto(TEXTING_SETUP);
  const setup = page.getByTestId("sender-picker");
  await expect(setup.getByRole("heading", { name: "Your studio's texting number" })).toBeVisible();
  await expect(setup.getByText("Hone picks a toll-free number for your studio.", { exact: false })).toBeVisible();
  await expect(setup.getByLabel("Area code")).toHaveCount(0);
  await expect(setup.getByRole("radio"), "no list and no other way is offered").toHaveCount(0);
  await expect(page.getByText(/shared number/i)).toHaveCount(0);
  await setup.getByRole("button", { name: "Continue" }).click();
  await expect(setup.locator("input[name=testDestination]"), "no test text for a toll-free number").toHaveCount(0);
  await setup.getByLabel(/Studio name/).fill("E2E Studio");
  await setup.getByLabel(/Support email or phone/).fill("help@harness.local");
  await expectTextKinds(setup, { "Booking confirmations": true, "24-hour reminders": true, "2-hour reminders": false });
  await setup.locator("input[name=consentTestText]").check();
  await setup.locator("input[name=consentClientsOptIn]").check();
  await setup.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => liveSenders(studioId), { timeout: 30_000 }).toEqual([expect.objectContaining({ status: "awaiting_verification" })]);
  return (await liveSenders(studioId))[0]!.phone_number;
}

export async function carrierAnswers(studioId: string, status: "pending" | "requires_information" | "approved", missing: string | null): Promise<void> {
  const [sender] = await liveSenders(studioId);
  const [existing] = await sql<{ updated_at: string | null }>(
    `select updated_at::text as updated_at from public.studio_sms_sender_registrations
      where studio_id = $1 and sender_id = $2 and kind = 'toll_free_verification'`,
    [studioId, sender!.id],
  );
  const [row] = await sql<{ result: string }>(
    `select result from public.record_studio_sms_sender_registration($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
    [studioId, sender!.id, sender!.phone_number, status, missing, "HHfakeverification", existing?.updated_at ?? null],
  );
  expect(row!.result).toBe("recorded");
}

/** The owner's own steps for Hone's shared number, up to the request that waits for Hone. */
export async function askForSharedNumber(page: Page): Promise<void> {
  await page.goto(TEXTING_SETUP);
  const setup = page.getByTestId("shared-number-setup");
  await expect(setup.getByText("Hone shared number")).toBeVisible();
  await expect(setup.getByRole("radio"), "no other way is offered").toHaveCount(0);
  await expect(page.getByLabel("Area code")).toHaveCount(0);
  await setup.getByRole("button", { name: "Continue" }).click();
  await setup.getByLabel(/Studio name/).fill("E2E Studio");
  await setup.getByLabel(/Support email or phone/).fill("help@harness.local");
  await expectTextKinds(setup, { "Booking confirmations": true, "24-hour reminders": true, "2-hour reminders": false });
  await setup.locator("input[name=consentClientsOptIn]").check();
  await setup.locator("input[name=consentSharedNumber]").check();
  await setup.getByRole("button", { name: "Continue" }).click();
  await setup.getByRole("button", { name: "Request approval" }).click();
  await expect(page.getByTestId("request-submitted")).toBeVisible();
}

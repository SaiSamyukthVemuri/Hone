import { expect, type Page } from "@playwright/test";
import { ACCEPTED_PLAN_SQL, OPEN_CANADA_SQL, TURN_ON_SQL } from "@/tests/fixtures/shared-texting-sql";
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

export async function getOwnNumber(page: Page, studioId: string): Promise<string> {
  // Every walk on one local stack buys its numbers within the same 24 hours; the real limits are in the 0723 database test.
  await sql("update public.texting_limit_settings set numbers_per_day = 1000, numbers_held = 1000", []);
  await page.goto(TEXTING_SETUP);
  const setup = page.getByTestId("sender-picker");
  await expect(setup.getByRole("heading", { name: "Choose your number" })).toBeVisible();
  await expect(setup.getByText("Choose a toll-free number.", { exact: false })).toBeVisible();
  await expect(setup.getByLabel("Area code")).toHaveCount(0);
  await expect(page.getByText(/shared number/i)).toHaveCount(0);
  await setup.getByRole("button", { name: "Find numbers" }).click();
  await expect(setup.getByRole("radio")).toHaveCount(5);
  const wanted = setup.getByRole("radio").nth(2);
  await wanted.check();
  const chosen = await wanted.inputValue();
  await setup.getByRole("button", { name: "Continue" }).click();
  await expect(setup.locator("input[name=testDestination]"), "no test text for a toll-free number").toHaveCount(0);
  await setup.getByLabel(/Studio name/).fill("E2E Studio");
  await setup.getByLabel(/Support email or phone/).fill("help@harness.local");
  await setup.locator("input[name=consentTestText]").check();
  await setup.locator("input[name=consentClientsOptIn]").check();
  await setup.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => liveSenders(studioId), { timeout: 30_000 }).toEqual([expect.objectContaining({ status: "awaiting_verification" })]);
  const got = (await liveSenders(studioId))[0]!.phone_number;
  expect(got, "the number the owner chose, never another one").toBe(chosen);
  return got;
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

/** Hone's shared number is open for Canada, and this studio texts from it: a plan, and the owner's press when it was here before the opening. */
export async function letStudioText(s: { studioId: string }): Promise<void> {
  await sql(OPEN_CANADA_SQL);
  await setStudioCountry(s.studioId, "CA");
  await sql(ACCEPTED_PLAN_SQL, [s.studioId]);
  const [row] = await sql<{ result: string }>(TURN_ON_SQL, [s.studioId]);
  expect(["turned_on", "on"]).toContain(row!.result);
}

export const OLDER_WORDS = /^text me appointment confirmations/i;
export const NEW_WORDS = /^i agree to receive appointment confirmations/i;

/** A new client books on the studio's page and, with `words`, ticks the box for texts. */
export async function bookWithTexts(page: Page, s: { slug: string; studioName: string }, client: { name: string; email: string; phone: string }, words: RegExp | null = OLDER_WORDS): Promise<void> {
  await page.goto(`/book/${s.slug}`);
  await expect(page.getByText(s.studioName).first()).toBeVisible();
  await page.getByRole("button", { name: /new client/i }).click();
  const slotButton = page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });
  const nextDay = page.getByRole("button", { name: /^next available( day)?$/i });
  await expect(async () => {
    expect((await slotButton.count()) + (await nextDay.count())).toBeGreaterThan(0);
  }).toPass({ timeout: 20_000 });
  if ((await slotButton.count()) === 0) {
    await nextDay.click();
    await expect(slotButton.first()).toBeVisible({ timeout: 20_000 });
  }
  await slotButton.first().click();
  await page.getByLabel(/your name/i).fill(client.name);
  await page.getByLabel(/^email/i).fill(client.email);
  await page.getByLabel(/phone/i).fill(client.phone);
  if (words) await page.getByRole("checkbox", { name: words }).check();
  else await expect(page.getByRole("checkbox", { name: /^(text me|i agree to receive) appointment/i }), "no box for a studio that can't text").toHaveCount(0);
  await page.getByRole("button", { name: /book appointment/i }).click();
  await expect(page.getByRole("heading", { name: /your appointment is booked/i })).toBeVisible({ timeout: 20_000 });
}

/** Read from the database: no person at Hone did anything to this studio, and no request waits for one. */
export async function expectNoAdministratorActed(studioId: string): Promise<void> {
  expect(await sql("select action, actor_role from public.admin_action_events where studio_id = $1 and actor_user_id is not null", [studioId]), "no administrator action").toEqual([]);
  expect(await sql("select status from public.studio_sms_shared_number_requests where studio_id = $1", [studioId]), "no request a person had to answer").toEqual([]);
}

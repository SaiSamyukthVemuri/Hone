import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { markTwilioEgress, readTwilioEgress, type TwilioEgressRecord } from "./helpers/twilio-egress";
import { E2E_US_TOLL_FREE_STUDIO_ID } from "./helpers/local-env";
import { displayTextNumber } from "@/lib/sms/texting-overview";

const SETUP = "/settings/integrations/text-messaging";
const TOLL_FREE = /^\+1(800|833|844|855|866|877|888)\d{7}$/;

type Sender = { id: string; phone_number: string; status: string };

async function liveSenders(studioId: string): Promise<Sender[]> {
  return sql<Sender>(
    `select id::text, phone_number, status from public.studio_sms_senders where studio_id = $1 and status <> 'released'`,
    [studioId],
  );
}

async function carrierAnswers(studioId: string, status: "pending" | "requires_information" | "approved", missing: string | null): Promise<void> {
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

async function watchVerificationForm(page: Page): Promise<string[]> {
  const inquiries: string[] = [];
  await page.route(
    (url) => url.hostname === "withpersona.com" || url.hostname.endsWith(".withpersona.com"),
    async (route) => {
      const found = route.request().url().match(/inq_fake[0-9a-f]+/);
      if (found) inquiries.push(found[0]);
      await route.abort();
    },
  );
  return inquiries;
}

test.describe("US studio owner sets up texting with Hone's toll-free number (fake provider)", () => {
  let s: E2eSeed;

  test.beforeEach(async () => {
    const existing = await sql<{ slug: string; name: string; owner_email: string }>(
      `select slug, name, owner_email from public.studios where id = $1`,
      [E2E_US_TOLL_FREE_STUDIO_ID],
    );
    s = existing.length === 1
      ? ({ studioId: E2E_US_TOLL_FREE_STUDIO_ID, slug: existing[0]!.slug, studioName: existing[0]!.name, ownerEmail: existing[0]!.owner_email, runId: "rerun", serviceName: "", clientName: "", clientEmail: "" } as E2eSeed)
      : await seedE2eStudio(E2E_US_TOLL_FREE_STUDIO_ID);
    for (const step of [
      `update public.studio_sms_senders set status = 'releasing' where studio_id = $1 and status not in ('released', 'releasing')`,
      `update public.studio_sms_senders set status = 'released', released_at = now() where studio_id = $1 and status = 'releasing'`,
    ]) await sql(step, [s.studioId]);
    await sql(
      `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
       values ($1,'US','usd','operator','synthetic US texting browser fixture') on conflict do nothing`,
      [s.studioId],
    );
    expect(
      await sql(`select payment_country from public.studio_payment_jurisdictions where studio_id = $1`, [s.studioId]),
      "no other spec may seed this studio in another country",
    ).toEqual([{ payment_country: "US" }]);
  });

  test("details, pick a number, verify, refused, sent again on the same number, and approved", async ({ page }) => {
    test.setTimeout(120_000);
    const egress = markTwilioEgress();
    const inquiries = await watchVerificationForm(page);
    await loginAsOwner(page, s);
    await page.goto(SETUP);

    const picker = page.getByTestId("sender-picker");
    await expect(picker.getByRole("heading", { name: "Choose your toll-free number" })).toBeVisible();
    await expect(page.getByText(/shared number/i), "the shared number is for Canadian studios").toHaveCount(0);
    await expect(picker.getByLabel("Area code")).toHaveCount(0);
    await picker.getByRole("button", { name: "Find numbers" }).click();
    const candidates = picker.locator("[data-picker-candidate] input[type=radio]");
    await expect(candidates.first()).toBeVisible();
    const used = new Set(
      (await sql<{ n: string }>(`select claimed_phone_number as n from public.studio_sms_senders where claimed_phone_number is not null`)).map((r) => r.n),
    );
    const pages = new Set<string>();
    const numbers = () => candidates.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    let chosen: string | undefined;
    while (!chosen) {
      const values = await numbers();
      expect(values.length).toBeGreaterThan(0);
      for (const value of values) expect(value, "US inventory must be toll-free").toMatch(TOLL_FREE);
      const key = values.join(",");
      expect(pages.has(key), "inventory pagination must advance").toBe(false);
      pages.add(key);
      chosen = values.find((value) => !used.has(value));
      if (chosen) break;
      const more = picker.getByRole("button", { name: "Show more numbers" });
      await expect(more, "all available test numbers have been claimed").toBeVisible();
      await more.click();
      await expect.poll(async () => (await numbers()).join(",")).not.toBe(key);
      await expect(candidates.first()).toBeVisible();
    }
    expect(chosen, "a rerun on the same stack picks a number no earlier run held").toBeTruthy();
    await picker.locator(`[data-picker-candidate] input[value="${chosen}"]`).check();
    await picker.getByRole("button", { name: "Continue" }).click();

    const confirm = picker.locator("[data-picker-step='confirm']");
    await expect(confirm).toBeVisible();
    await expect(confirm.locator("input[name=testDestination]"), "no test text for a toll-free number").toHaveCount(0);
    await confirm.getByLabel(/Studio name/).fill("E2E Studio");
    await confirm.getByLabel(/Support email or phone/).fill("help@harness.local");
    await confirm.locator("input[name=consentTestText]").check();
    await confirm.locator("input[name=consentClientsOptIn]").check();
    await confirm.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => liveSenders(s.studioId), { timeout: 30_000 }).toEqual([expect.objectContaining({ phone_number: chosen, status: "awaiting_verification" })]);

    await page.goto(SETUP);
    await expect(page.getByRole("heading", { name: "Request approval" })).toBeVisible();
    const verification = page.getByTestId("toll-free-verification");
    await verification.getByLabel("I work for myself").check();
    await verification.getByRole("button", { name: "Open the approval form" }).click();
    await expect.poll(() => inquiries.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

    await carrierAnswers(s.studioId, "pending", null);
    await page.goto(SETUP);
    await expect(page.getByRole("heading", { name: "Your request is being reviewed" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open the approval form" })).toHaveCount(0);

    const lastDay = new Date(Date.now() + 6 * 86_400_000).toISOString();
    await carrierAnswers(s.studioId, "requires_information", `Carrier codes: 30498, 30499. Correct by ${lastDay}.`);
    await page.goto(SETUP);
    await expect(verification.getByText("Changes needed")).toBeVisible();
    await expect(verification.getByText("The way you described collecting client consent doesn't match the example you provided.", { exact: false })).toBeVisible();
    await expect(verification.getByText(/^Send your changes by /)).toBeVisible();
    await expect(verification.getByText("Codes 30498, 30499")).toBeVisible();
    await expect(verification.getByRole("link", { name: /^30498/ })).toHaveAttribute("href", "https://www.twilio.com/docs/api/errors/30498");
    await expect(verification.getByRole("radio"), "a correction does not ask about the business again").toHaveCount(0);

    const before = inquiries.length;
    await verification.getByRole("button", { name: "Review and resubmit" }).click();
    await expect.poll(() => inquiries.length, { timeout: 20_000 }).toBeGreaterThan(before);

    expect(await liveSenders(s.studioId), "the resubmission keeps the same number and buys nothing new").toEqual([
      expect.objectContaining({ phone_number: chosen }),
    ]);

    await carrierAnswers(s.studioId, "pending", null);
    await page.goto(SETUP);
    await expect(page.getByRole("heading", { name: "Your request is being reviewed" })).toBeVisible();
    await expect(page.getByTestId("texting-settings"), "no texting before the approval").toHaveCount(0);

    await carrierAnswers(s.studioId, "approved", null);
    const [approved] = await liveSenders(s.studioId);
    const [live] = await sql<{ result: string }>(`select public.activate_verified_studio_sms_sender($1, $2, $3) as result`, [s.studioId, approved!.id, approved!.phone_number]);
    expect(live!.result).toBe("activated");
    await page.goto(SETUP);
    await expect(page.getByTestId("texting-settings").getByText(displayTextNumber(chosen!)).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Open the approval form" })).toHaveCount(0);

    // Opening the page asks Twilio for its latest answer, starting with one read of the number; the fake network refuses it.
    const answerRead = (r: TwilioEgressRecord) => r.kind === "refused" && r.bodyBytes === 0 && /^\/2010-04-01\/Accounts\/[^/]+\/IncomingPhoneNumbers\.json$/.test(r.path ?? "");
    const provisioning = readTwilioEgress(egress).filter((r) => !/\/Messages\.json$/.test(r.path ?? "") && !answerRead(r));
    expect(provisioning, "no number search, purchase or verification reached Twilio").toEqual([]);
  });
});

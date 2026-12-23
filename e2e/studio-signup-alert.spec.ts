import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedOperatorAuthUser, sql } from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN, E2E_WEB_SERVER_ENV } from "./helpers/local-env";
import { markResendLedger, readResendLedger, type ResendLedgerMark } from "./helpers/resend-ledger";

// HON-84 (5 Dec): ONE internal signup email when a new studio owner's account becomes active, proven in a real browser with a
// SYNTHETIC invited owner and the lane's fake email transport (nothing leaves the machine). The operator creates the studio and
// the owner invitation through Admin -> New studio; the owner signs in and accepts. Exactly one email reaches the signup list.
// Signing in again, replaying the used sign-in link and reopening the acceptance page add none. The paid path and concurrent
// claims are proved against the database with the same sender (tests/db/signup-alert-delivery.db.test.ts).

const SIGNUP_LIST = E2E_WEB_SERVER_ENV.SIGNUP_ALERT_RECIPIENTS;

async function magicLink(page: Page, email: string): Promise<string> {
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  return waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen });
}

function signupMails(mark: ResendLedgerMark) {
  return readResendLedger(mark, { to: SIGNUP_LIST });
}

async function alertRow(slug: string) {
  const rows = await sql<{ status: string; attempts: number }>(
    `select a.status, a.attempts from public.studio_signup_alerts a join public.studios s on s.id = a.studio_id where s.slug = $1`,
    [slug],
  );
  return rows[0] ?? null;
}

test("an invited owner's first sign-in sends ONE signup email; a second sign-in and retried requests send none", async ({ browser }) => {
  test.skip(process.env.HONE_E2E_FAKE_RESEND === "0", "requires the lane's fake Resend transport");
  expect(SIGNUP_LIST, "the lane arms SIGNUP_ALERT_RECIPIENTS with a harness success+ address").toMatch(/^success\+[^@]+@harness\.local$/);

  const runId = randomUUID().slice(0, 8);
  const slug = `e2e-signup-alert-${runId}`;
  const ownerEmail = `signup-owner-${runId}@harness.local`;
  const mark = markResendLedger();

  // 1. Admin -> New studio: the studio and its owner invitation. An invitation alone sends no signup email.
  const operatorContext = await browser.newContext();
  const operator = await operatorContext.newPage();
  const { email: operatorEmail } = await seedOperatorAuthUser();
  await operator.goto(await magicLink(operator, operatorEmail));
  await operator.goto("/admin/studios/new");
  await operator.locator("#name").fill(`E2E Signup Alert ${runId}`);
  await operator.locator("#slug").fill(slug);
  await operator.locator("#owner_display_name").fill(`E2E Signup Owner ${runId}`);
  await operator.locator("#owner_email").fill(ownerEmail);
  await operator.locator("#timezone").selectOption("America/Toronto");
  await operator.getByLabel("Payment country and currency").selectOption("US");
  await operator.getByLabel("Billing arrangement").selectOption("pilot_agreement");
  await operator.getByLabel("Plan", { exact: true }).selectOption("solo");
  await operator.getByRole("button", { name: /create studio & owner invitation/i }).click();
  await expect(operator.getByRole("heading", { name: "Studio created", level: 1 })).toBeVisible({ timeout: 20_000 });
  await operatorContext.close();
  expect(await alertRow(slug)).toBeNull();
  expect(signupMails(mark)).toEqual([]);

  // 2. The owner's first sign-in and acceptance: the owner account becomes active, and ONE email goes to the signup list.
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  const firstLink = await magicLink(owner, ownerEmail);
  await owner.goto(firstLink);
  await owner.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
  await owner.getByLabel(/I agree to the current/).check();
  await owner.getByRole("button", { name: /Join .* as/ }).click();
  await owner.waitForURL(/\/dashboard/, { timeout: 30_000 });

  await expect.poll(() => signupMails(mark).length, { timeout: 20_000 }).toBe(1);
  const [mail] = signupMails(mark);
  expect(mail.mode).toBe("success");
  // The lane's origin is localhost, so the email is labelled as a non-production alert.
  expect(mail.subject).toBe("[Hone STAGING TEST] New studio owner activated");
  await expect.poll(() => alertRow(slug), { timeout: 10_000 }).toEqual({ status: "sent", attempts: 1 });

  // 3. Retried requests: the used sign-in link again, and the acceptance page again. Nothing new is claimed or sent.
  await owner.goto(firstLink);
  await owner.goto("/accept-invitation");
  // 4. A second, ordinary sign-in.
  await ownerContext.clearCookies();
  await owner.goto(await magicLink(owner, ownerEmail));
  await owner.waitForURL(/\/dashboard/, { timeout: 30_000 });

  // Post-response sends are awaited by the record, not by a sleep: the row is final ('sent') and its attempt count unchanged,
  // so no later claim can exist; the ledger agrees.
  expect(await alertRow(slug)).toEqual({ status: "sent", attempts: 1 });
  expect(signupMails(mark)).toHaveLength(1);
  await ownerContext.close();
});

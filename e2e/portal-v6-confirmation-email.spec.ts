import { test, expect, type Browser, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { markResendLedger, readResendLedger, type ResendLedgerMark, type ResendLedgerRecord } from "./helpers/resend-ledger";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

// HON-142 items 7 and 8. Every eligible confirmed Portal V6 booking sends a confirmation that carries the visit, a
// prominent portal button and how to sign in. Mail goes only to the lane's fake Resend transport (HONE_E2E_FAKE_RESEND=1,
// lib/email/e2e-fake-resend.ts); a `success+` @harness.local recipient is accepted and its body is kept in the ledger,
// so each test follows the link it was actually mailed.

const T = 30_000;
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-390", width: 390, height: 844 },
] as const;
type Viewport = (typeof VIEWPORTS)[number];
const ACCESS = /To sign in, enter the email address this message was sent to\. We will send you a secure one-time link that expires in 1 hour\./;

const mailbox = (tag: string, seed: E2eSeed) => `success+${tag}-${seed.runId}@harness.local`;

async function waitForMail(
  mark: ResendLedgerMark,
  to: string,
  matches: (mail: ResendLedgerRecord) => boolean,
): Promise<ResendLedgerRecord[]> {
  let found: ResendLedgerRecord[] = [];
  await expect.poll(() => (found = readResendLedger(mark, { to }).filter(matches)).length, { timeout: T }).toBeGreaterThan(0);
  return found;
}

const isConfirmation = (mail: ResendLedgerRecord) => /is confirmed/.test(mail.subject);

/** The one confirmation this booking sent, checked for the visit, the portal button and the access line. */
async function readConfirmation(mark: ResendLedgerMark, to: string, seed: E2eSeed, button: string): Promise<string> {
  await waitForMail(mark, to, isConfirmation);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const mails = readResendLedger(mark, { to }).filter(isConfirmation);
  expect(mails, "exactly one confirmation for one booking").toHaveLength(1);
  const [mail] = mails;
  expect(mail.mode).toBe("success");
  expect(mail.subject).toContain(seed.studioName);
  for (const body of [mail.text ?? "", mail.html ?? ""]) {
    expect(body).toContain(seed.serviceName);
    expect(body).toContain(seed.studioName);
    expect(body).toMatch(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \d{1,2}, \d{4}\b/);
    expect(body).toMatch(/\d{1,2}:\d{2} [AP]M to \d{1,2}:\d{2} [AP]M/);
    expect(body).toMatch(ACCESS);
  }
  expect(mail.html).toMatch(new RegExp(`background:#0A0A0A;[^"]*">\\s*${button}\\s*</a>`));
  const portal = (mail.hrefs ?? []).find((href) => /\/portal\/login\?studio=/.test(href));
  expect(portal, "the confirmation links the studio's portal sign-in").toBeTruthy();
  expect(new URL(portal!).pathname + new URL(portal!).search).toBe(`/portal/login?studio=${encodeURIComponent(seed.slug)}`);
  return portal!;
}

/** Opens the mailed portal link in a fresh browser, asks for a sign-in link, follows it, and lands in the portal. */
async function followPortalLink(browser: Browser, vp: Viewport, portalUrl: string, email: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await context.newPage();
  await page.goto(portalUrl);
  const mark = markResendLedger();
  await page.getByRole("textbox", { name: /email/i }).fill(email);
  await page.getByRole("button", { name: "Send secure link" }).click();
  await expect(page.getByText(/If that email is on file, we sent a secure link/)).toBeVisible({ timeout: T });
  const [signIn] = await waitForMail(mark, email, (mail) => (mail.hrefs ?? []).some((href) => href.includes("/portal/verify/")));
  await page.goto(signIn.hrefs!.find((href) => href.includes("/portal/verify/"))!);
  const proceed = page.getByRole("button", { name: "Continue to portal" });
  if (await proceed.isVisible().catch(() => false)) await proceed.click();
  await expect(page.getByTestId("studio-portal")).toBeVisible({ timeout: T });
  return page;
}

async function noSideways(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scrolling").toBeLessThanOrEqual(0);
}

/** The approved inline first visit: time, details, intake, sign, confirm. */
async function bookFirstVisit(page: Page, seed: E2eSeed, name: string, email: string) {
  await page.goto(`/book/${seed.slug}`);
  await page.getByRole("button", { name: /new client/i }).click();
  const firstTime = page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*[AP]M$/i }).first();
  await expect(firstTime).toBeVisible({ timeout: 20_000 });
  await firstTime.click();
  await page.getByLabel(/name/i).first().fill(name);
  await page.getByLabel(/email/i).first().fill(email);
  await page.getByLabel(/phone/i).first().fill("4165550142");
  await page.getByRole("button", { name: "Continue to intake" }).click();
  await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
  const [client] = await sql<{ id: string }>(
    `select id from public.clients where studio_id = $1 and lower(coalesce(email, pending_email)) = $2 and first_visit_isolated_at is not null`,
    [seed.studioId, email.toLowerCase()],
  );
  await sql(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1,$2,'submitted', now())`, [seed.studioId, client.id]);
  await page.reload();
  await page.getByLabel(/My health information is accurate/).check();
  const policy = page.getByLabel(/booking policy/);
  if (await policy.count()) await policy.check();
  await page.getByLabel("Type your name to sign").fill(name);
  await page.getByRole("button", { name: "Confirm appointment" }).click();
  await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: 20_000 });
  return client.id;
}

async function v6Studio() {
  const seed = await seedE2eStudio();
  await sql(`update public.studios set booking_steps_v6_enabled = true, send_confirmation_sms = false where id = $1`, [seed.studioId]);
  return seed;
}

test.describe("HON-142: Portal V6 confirmation email", () => {
  for (const vp of VIEWPORTS) {
    test(`a first visit is emailed its visit and a portal button that signs in (${vp.name})`, async ({ page, browser }, testInfo) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await v6Studio();
      const email = mailbox("first", seed);
      const mark = markResendLedger();
      await bookFirstVisit(page, seed, "V6 First Visit", email);

      const portalUrl = await readConfirmation(mark, email, seed, "Open your client portal");
      const portal = await followPortalLink(browser, vp, portalUrl, email);
      await expect(portal.getByText(seed.serviceName).first()).toBeVisible({ timeout: T });
      await noSideways(portal);
      await portal.screenshot({ path: testInfo.outputPath(`first-visit-portal-${vp.name}.png`), fullPage: true });
      await portal.context().close();
    });

    test(`a returning client signs in with a secure link, books, and the confirmation leads back to the portal (${vp.name})`, async ({ page, browser }, testInfo) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await v6Studio();
      const email = mailbox("returning", seed);
      const [client] = await sql<{ id: string }>(
        `insert into public.clients (studio_id, name, email) values ($1, 'V6 Returning Client', $2) returning id`,
        [seed.studioId, email],
      );
      await sql(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1,$2,'submitted', now())`, [seed.studioId, client.id]);

      const signedIn = await followPortalLink(browser, vp, `/portal/login?studio=${seed.slug}`, email);
      const mark = markResendLedger();
      await signedIn.goto(`/book/${seed.slug}/visit`);
      const firstTime = signedIn.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
      await expect(firstTime).toBeVisible({ timeout: 20_000 });
      await firstTime.click();
      await signedIn.getByRole("button", { name: "Reserve this time" }).click();
      await expect(signedIn).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
      await signedIn.getByLabel(/My health information is accurate/).check();
      const policy = signedIn.getByLabel(/booking policy/);
      if (await policy.count()) await policy.check();
      await signedIn.getByLabel("Type your name to sign").fill("V6 Returning Client");
      await signedIn.getByRole("button", { name: "Sign & confirm booking" }).click();
      await expect(signedIn.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: 20_000 });
      expect(await sql(`select status from public.appointments where studio_id = $1 and client_id = $2`, [seed.studioId, client.id]))
        .toEqual([{ status: "confirmed" }]);
      await signedIn.context().close();

      const portalUrl = await readConfirmation(mark, email, seed, "Open your client portal");
      const portal = await followPortalLink(browser, vp, portalUrl, email);
      await expect(portal.getByText(seed.serviceName).first()).toBeVisible({ timeout: T });
      await noSideways(portal);
      await portal.screenshot({ path: testInfo.outputPath(`returning-portal-${vp.name}.png`), fullPage: true });
      await portal.context().close();
    });
  }

  test("a first visit typed with an existing client's email tells them to sign in, and signing in moves the visit to them", async ({ page, browser }) => {
    const seed = await v6Studio();
    const email = mailbox("existing", seed);
    const [existing] = await sql<{ id: string }>(
      `insert into public.clients (studio_id, name, email) values ($1, 'V6 Existing Client', $2) returning id`,
      [seed.studioId, email],
    );
    const mark = markResendLedger();
    const isolatedId = await bookFirstVisit(page, seed, "V6 Existing Client", email);
    expect(isolatedId).not.toBe(existing.id);

    const portalUrl = await readConfirmation(mark, email, seed, "Sign in to your client portal");
    const [mail] = readResendLedger(mark, { to: email }).filter(isConfirmation);
    expect(mail.text).toContain(`Already a client of ${seed.studioName}? Sign in to your client portal with this email and this visit moves to your account`);

    const portal = await followPortalLink(browser, VIEWPORTS[0], portalUrl, email);
    await expect(portal.getByText(seed.serviceName).first()).toBeVisible({ timeout: T });
    expect(await sql(`select client_id from public.appointments where studio_id = $1`, [seed.studioId]))
      .toEqual([{ client_id: existing.id }]);
    await portal.context().close();
  });

  test("a V6 waitlist invitation books its offered time once and is emailed its confirmation", async ({ page, browser }) => {
    const seed = await v6Studio();
    const owner = await sql<{ user_id: string }>(
      `select user_id from public.practitioners where studio_id = $1 and role = 'owner' and user_id is not null limit 1`,
      [seed.studioId],
    );
    await sql(`select * from public.open_new_client_waitlist_admission_round($1,$2,20)`, [seed.studioId, owner[0]!.user_id]);
    const email = mailbox("waitlist", seed);
    const name = `V6 Waitlist ${seed.runId.slice(0, 6)}`;
    await sql(
      `insert into public.new_client_waitlist_entries (id, studio_id, name, email, status, source)
       values (gen_random_uuid(), $1, $2, $3, 'waiting', 'public_booking')`,
      [seed.studioId, name, email],
    );

    const inviteMark = markResendLedger();
    await loginAsOwner(page, seed);
    await page.goto("/settings/waitlist");
    const entry = page.locator("li[data-entry-id]").filter({ has: page.getByText(name, { exact: true }) });
    await expect(entry).toBeVisible({ timeout: T });
    const invite = entry.getByTestId("row-invite").locator("> summary");
    if (!await invite.isVisible()) await entry.getByTestId("waitlist-entry-details").locator("> summary").click();
    await invite.click();
    const composer = entry.getByTestId("invite-composer");
    await expect(composer).toBeVisible({ timeout: T });
    await composer.locator('[data-testid="composer-service"]').selectOption({ index: 1 });
    await composer.locator('[data-testid="composer-send"]').click();
    await expect(page.locator('[data-testid="invite-outcome"]')).toBeVisible({ timeout: T });

    const [invitation] = await waitForMail(inviteMark, email, (mail) => (mail.hrefs ?? []).some((href) => href.includes("/invitation/")));
    const inviteUrl = invitation.hrefs!.find((href) => href.includes("/invitation/"))!;

    const client = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const visitor = await client.newPage();
    await visitor.goto(inviteUrl);
    const codeMark = markResendLedger();
    await visitor.getByRole("button", { name: "Email me a code" }).click();
    const [proof] = await waitForMail(codeMark, email, (mail) => /confirmation code/.test(mail.subject));
    const code = /Your confirmation code is (\S+)/.exec(proof.text ?? "")?.[1];
    expect(code, "the proof email carries its code").toBeTruthy();
    await visitor.getByLabel(/Enter the code we sent/).fill(code!);
    await visitor.getByRole("button", { name: "Confirm it’s you" }).click();

    const mark = markResendLedger();
    const offered = visitor.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
    await expect(offered).toBeVisible({ timeout: 20_000 });
    await offered.click();
    const phone = visitor.getByLabel("Your phone number");
    if (await phone.count()) await phone.fill("4165550143");
    await visitor.getByRole("button", { name: "Book this time" }).click();
    await expect(visitor.getByRole("heading", { name: "You’re booked" })).toBeVisible({ timeout: T });
    expect(await sql(`select count(*)::int n from public.appointments where studio_id = $1 and status = 'confirmed'`, [seed.studioId])).toEqual([{ n: 1 }]);

    const portalUrl = await readConfirmation(mark, email, seed, "Open your client portal");

    await visitor.goto(inviteUrl);
    await expect(visitor.getByRole("heading", { name: "This invitation has already been used" })).toBeVisible({ timeout: T });
    await expect(visitor.getByRole("button", { name: "Book this time" })).toHaveCount(0);
    expect(readResendLedger(mark, { to: email }).filter(isConfirmation)).toHaveLength(1);
    expect(await sql(`select count(*)::int n from public.appointments where studio_id = $1`, [seed.studioId])).toEqual([{ n: 1 }]);
    await client.close();

    const portal = await followPortalLink(browser, VIEWPORTS[1], portalUrl, email);
    await expect(portal.getByText(seed.serviceName).first()).toBeVisible({ timeout: T });
    await portal.context().close();
  });
});

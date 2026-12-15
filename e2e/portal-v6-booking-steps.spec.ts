import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eStudio, sql } from "./helpers/seed";

const COOKIE_NAME = "hone_portal_session";
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "ipad-810", width: 810, height: 1080 },
  { name: "mobile-390", width: 390, height: 844 },
] as const;

async function seedReturningClient(studioId: string): Promise<string> {
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E Steps Client',$3)`, [
    clientId,
    studioId,
    `steps-${clientId.slice(0, 8)}@harness.local`,
  ]);
  await sql(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1,$2,'submitted', now())`, [studioId, clientId]);
  return clientId;
}

async function signIn(page: Page, studioId: string, clientId: string) {
  const raw = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '7 days')`,
    [studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  await page.context().addCookies([{ name: COOKIE_NAME, value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
}

async function noSideways(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scrolling").toBeLessThanOrEqual(0);
}

test.describe("Portal V6 booking steps", () => {
  for (const vp of VIEWPORTS) {
    test(`a returning client holds a time, confirms, and is booked (${vp.name})`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio();
      await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
      await sql(`update public.services set price_cents = 12500, sort_order = 10 where studio_id = $1`, [seed.studioId]);
      await sql(`insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active, sort_order)
                 values ($1, 'Second service', 'electrolysis', 30, 1234567, true, 20)`, [seed.studioId]);
      const clientId = await seedReturningClient(seed.studioId);
      await signIn(page, seed.studioId, clientId);

      if (vp.name === "desktop") {
        await page.goto("/portal?view=booking");
        const findTime = page.getByRole("link", { name: "Find a time", exact: true });
        await expect(findTime).toHaveAttribute("href", `/book/${seed.slug}/visit`);
        await expect(page.getByTestId("portal-rebook")).toHaveCount(0);
        await findTime.click();
      } else {
        await page.goto(`/book/${seed.slug}/visit`);
      }
      await expect(page.getByRole("heading", { name: "Book a visit" })).toBeVisible();
      await expect(page.getByText("Choose a time", { exact: true })).toBeVisible();
      const servicePrice = page.getByText("$125 before tax · $0 due today", { exact: true });
      await expect(servicePrice).toBeVisible();
      expect(await page.content()).not.toMatch(/1234567|\$12345\.67/);
      if (vp.name === "desktop") {
        const treatment = page.getByRole("combobox", { name: /^Treatment\b/ });
        await treatment.selectOption({ label: "Second service · 30 min" });
        await expect(page.getByText("$12345.67 before tax · $0 due today", { exact: true })).toBeVisible();
        await treatment.selectOption({ label: `${seed.serviceName} · 30 min` });
        await expect(servicePrice).toBeVisible();
      }
      const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
      await expect(firstTime).toBeVisible({ timeout: 20_000 });
      await noSideways(page);
      await page.screenshot({ path: testInfo.outputPath(`visit-${vp.name}.png`), fullPage: true });

      await firstTime.click();
      await page.getByRole("button", { name: "Reserve this time" }).click();
      await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
      await expect(page.getByText("Time reserved · Forms pending")).toBeVisible();
      const held = await sql<{ n: number }>(
        `select count(*)::int n from public.public_booking_holds where client_id = $1 and released_at is null and consumed_at is null`,
        [clientId],
      );
      expect(held[0].n).toBe(1);
      await noSideways(page);
      await page.screenshot({ path: testInfo.outputPath(`finish-${vp.name}.png`), fullPage: true });

      await expect(servicePrice).toBeVisible();
      expect(await page.content()).not.toMatch(/1234567|\$12345\.67/);
      await expect(page.getByText("America/")).toHaveCount(0);
      await page.goto("/portal");
      await expect(page.getByTestId("portal-open-hold")).toBeVisible();
      await page.getByRole("link", { name: "Finish booking" }).click();
      await expect(page.getByText("Time reserved · Forms pending")).toBeVisible();

      await page.getByLabel(/My health information is accurate/).check();
      const policy = page.getByLabel(/booking policy/);
      if (await policy.count()) await policy.check();
      await page.getByLabel("Type your name to sign").fill("E2E Steps Client");
      const note = "Please treat my chin and upper lip.";
      await page.getByRole("textbox", { name: "Note for your practitioner (optional)" }).fill(note);
      let confirmationRequests = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === `/book/${seed.slug}/visit/finish`
          && request.headers()["next-action"]) confirmationRequests++;
      });
      await page.getByRole("button", { name: "Sign & confirm booking" }).click();
      try {
        await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: 20_000 });
      } catch (error) {
        const [facts] = await sql<{ booked: boolean; consumed: boolean; expired: boolean }>(
          `select exists(select 1 from public.appointments where studio_id=$1 and client_id=$2) as booked,
            exists(select 1 from public.public_booking_holds where studio_id=$1 and client_id=$2 and consumed_at is not null) as consumed,
            exists(select 1 from public.public_booking_holds where studio_id=$1 and client_id=$2 and expires_at <= now()) as expired`,
          [seed.studioId, clientId],
        );
        const hasAlert = (await page.getByRole("alert").allTextContents()).some((text) => text.trim() !== "");
        const ended = await page.getByRole("heading", { name: "Your reserved time has ended" }).isVisible();
        console.info("Portal booking confirmation diagnostic", { viewport: vp.name, confirmationRequests, hasAlert, ended, ...facts });
        throw error;
      }
      await page.screenshot({ path: testInfo.outputPath(`booked-${vp.name}.png`), fullPage: true });

      const rows = await sql<{ status: string; notes: string }>(`select status, notes from public.appointments where studio_id = $1 and client_id = $2`, [seed.studioId, clientId]);
      expect(rows).toEqual([{ status: "confirmed", notes: note }]);
      const consumed = await sql<{ n: number }>(`select count(*)::int n from public.public_booking_holds where client_id = $1 and consumed_at is not null`, [clientId]);
      expect(consumed[0].n).toBe(1);
      await expect(page.getByRole("link", { name: "Manage this visit" })).toHaveAttribute("href", /\/manage\//);
      if (vp.name === "desktop") {
        await page.getByRole("link", { name: "Go to my portal" }).click();
        await expect(page.getByTestId("studio-portal")).toBeVisible();
        await expect(page.getByTestId("portal-open-hold")).toHaveCount(0);
      }
    });
  }

  test("a client who still owes the intake sees it on the same page, and cannot confirm before finishing it", async ({ page }) => {
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
    const clientId = randomUUID();
    await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E New Steps',$3)`, [clientId, seed.studioId, `steps-new-${clientId.slice(0, 8)}@harness.local`]);
    await signIn(page, seed.studioId, clientId);
    await page.goto(`/book/${seed.slug}/visit`);
    const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.getByRole("button", { name: "Reserve this time" }).click();
    await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Your intake" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Review & sign" })).toBeVisible();
    await expect(page.getByText("Step 1 of 2")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign & confirm booking" })).toBeDisabled();
    expect(await sql(`select 1 from public.appointments where client_id = $1`, [clientId])).toEqual([]);
  });

  test("with the flag off, the visit page sends the client back to the booking page", async ({ page }) => {
    const seed = await seedE2eStudio();
    const clientId = await seedReturningClient(seed.studioId);
    await signIn(page, seed.studioId, clientId);
    await page.goto(`/book/${seed.slug}/visit`);
    await expect(page).not.toHaveURL(/\/visit/);
    await page.goto("/portal?view=booking");
    await expect(page.getByTestId("portal-rebook")).toBeVisible();
    await expect(page.getByRole("link", { name: "Find a time", exact: true })).toHaveCount(0);
    expect(await sql(`select 1 from public.public_booking_holds where client_id = $1`, [clientId])).toEqual([]);
  });
});

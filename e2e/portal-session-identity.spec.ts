import { expect, test, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { bookAppointment } from "./helpers/flows";
import {
  getAppointmentsForClient, getCancellationToken, getClientIdByEmail,
  seedE2eDashboardClient, seedE2eStudio, sql, type E2eSeed,
} from "./helpers/seed";

// Sessions and appointment links must stay out of downloadable browser artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

const WIDTHS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "iPad", width: 810, height: 1080 },
  { name: "phone", width: 390, height: 844 },
];

async function portalLink(seed: E2eSeed, clientId: string) {
  const raw = randomBytes(32).toString("base64url");
  const stored = await sql(
    `insert into public.client_portal_magic_links
       (studio_id, client_id, email_normalized, token_hash, expires_at)
     select studio_id, id, normalized_email, $3, now() + interval '1 hour'
       from public.clients where studio_id = $1 and id = $2 returning id`,
    [seed.studioId, clientId, createHash("sha256").update(raw).digest("hex")],
  );
  expect(stored).toHaveLength(1);
  return `/portal/verify/${raw}`;
}

// Model clicking an email without handing its bearer URL to Playwright's reporter.
async function signInFromEmail(page: Page, link: string) {
  const inbox = "/__e2e/open-client-email";
  await page.route(inbox, (route) => route.fulfill({
    contentType: "text/html",
    body: `<a href="${link}">Open email link</a>`,
  }), { times: 1 });
  await page.goto(inbox, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Open email link" }).click();
  await page.getByRole("button", { name: /continue to portal/i }).click();
  await expect.poll(() => new URL(page.url()).pathname, { message: "Client reached the portal" }).toBe("/portal");
}

async function bookedClient(page: Page, seed: E2eSeed) {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + 7);
  await bookAppointment(page, seed, day.toISOString().slice(0, 10));
  const clientId = await getClientIdByEmail(seed.studioId, seed.clientEmail);
  if (!clientId) throw new Error("The booking did not create its client.");
  const [appointment] = await getAppointmentsForClient(seed.studioId, clientId);
  return { clientId, appointmentId: appointment.id };
}

function appointmentRow(page: Page, appointmentId: string) {
  return page.locator(`[data-portal-appointment-id="${appointmentId}"]`);
}

async function expectSwitchScreen(page: Page, hidden: string) {
  await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();
  await expect(appointmentRow(page, hidden)).toHaveCount(0);
  await expect(page.getByTestId("studio-portal")).toHaveCount(0);
}

for (const size of WIDTHS) {
  test(`a portal session never opens from another client's appointment link (${size.name})`, async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ baseURL, viewport: { width: size.width, height: size.height } });
    try {
      const page = await context.newPage();
      const studioX = await seedE2eStudio();
      const studioY = await seedE2eStudio();
      const a = await bookedClient(page, studioX);
      const b = await bookedClient(page, studioY);

      // Client A in studio X signs in on this browser and sees their own visit.
      await signInFromEmail(page, await portalLink(studioX, a.clientId));
      await expect(appointmentRow(page, a.appointmentId)).toHaveCount(1);

      // Client B's manage link in studio Y must not lead back into A's portal.
      const tokenB = await getCancellationToken(studioY.studioId, b.appointmentId);
      await page.goto(`/manage/${tokenB}`);
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expectSwitchScreen(page, a.appointmentId);

      // Nor after B reschedules.
      await page.goto(`/manage/${tokenB}`);
      await page.getByRole("link", { name: "Reschedule appointment", exact: true }).click();
      const input = page.getByLabel("Pick a new date");
      const day = new Date(`${await input.inputValue()}T12:00:00Z`);
      day.setUTCDate(day.getUTCDate() + 9);
      await input.fill(day.toISOString().slice(0, 10));
      await page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ }).first().click();
      const acknowledge = page.getByRole("checkbox");
      if (await acknowledge.isVisible()) await acknowledge.check();
      await page.getByRole("button", { name: /confirm new time/i }).click();
      await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible();
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expectSwitchScreen(page, a.appointmentId);

      // A crafted studio-scoped portal URL refuses the other studio's session too.
      await page.goto(`/portal?studio=${encodeURIComponent(studioY.slug)}`);
      await expectSwitchScreen(page, a.appointmentId);

      // Switching is explicit: it signs A out and starts studio Y's sign-in.
      await page.getByRole("button", { name: `Sign out and sign in to ${studioY.studioName}` }).click();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/portal/login");
      expect((await context.cookies()).some((c) => c.name === "hone_portal_session" && c.value !== "")).toBe(false);

      // B's own session opens B's portal from B's link, with the rescheduled visit.
      const confirmed = (await getAppointmentsForClient(studioY.studioId, b.clientId)).filter((x) => x.status === "confirmed");
      expect(confirmed).toHaveLength(1);
      await signInFromEmail(page, await portalLink(studioY, b.clientId));
      const tokenNew = await getCancellationToken(studioY.studioId, confirmed[0].id);
      await page.goto(`/manage/${tokenNew}`);
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(appointmentRow(page, confirmed[0].id)).toHaveCount(1);
      await expect(appointmentRow(page, a.appointmentId)).toHaveCount(0);

      // Another client of the SAME studio signed in on this browser is refused as well.
      const twin = await seedE2eDashboardClient(studioY, { label: "Same studio" });
      await signInFromEmail(page, await portalLink(studioY, twin.clientId));
      await page.goto(`/manage/${tokenNew}`);
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();
      await expect(page.getByTestId("studio-portal")).toHaveCount(0);
      await expect(page.getByText(twin.name)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

for (const size of WIDTHS) {
  test(`the portal checks the client again when the link is opened, not only when the page rendered (${size.name})`, async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ baseURL, viewport: { width: size.width, height: size.height } });
    try {
      const page = await context.newPage();
      const studio = await seedE2eStudio();
      const b = await bookedClient(page, studio);
      const a = await seedE2eDashboardClient(studio, { label: "Other tab" });
      const tokenB = await getCancellationToken(studio.studioId, b.appointmentId);

      // Signed out when B's page rendered; A signs in at the same studio in another tab before B clicks.
      await page.goto(`/manage/${tokenB}`);
      const other = await context.newPage();
      await signInFromEmail(other, await portalLink(studio, a.clientId));
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();
      await expect(page.getByTestId("studio-portal")).toHaveCount(0);
      await expect(page.getByText(a.name)).toHaveCount(0);

      // Signed in as B when the page rendered; A signs in at the same studio in another tab before B clicks.
      await signInFromEmail(page, await portalLink(studio, b.clientId));
      await page.goto(`/manage/${tokenB}`);
      await signInFromEmail(other, await portalLink(studio, a.clientId));
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();
      await expect(page.getByTestId("studio-portal")).toHaveCount(0);
      await expect(page.getByText(a.name)).toHaveCount(0);

      // B signs back in: the same link now opens B's own portal and visit.
      await signInFromEmail(page, await portalLink(studio, b.clientId));
      await page.goto(`/manage/${tokenB}`);
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(appointmentRow(page, b.appointmentId)).toHaveCount(1);
    } finally {
      await context.close();
    }
  });

  test(`the sign-in page a portal link led to checks the client again once someone signs in (${size.name})`, async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ baseURL, viewport: { width: size.width, height: size.height } });
    try {
      const page = await context.newPage();
      const studio = await seedE2eStudio();
      const b = await bookedClient(page, studio);
      const a = await seedE2eDashboardClient(studio, { label: "Login tab" });
      const tokenB = await getCancellationToken(studio.studioId, b.appointmentId);
      await context.clearCookies();

      // Signed out, B follows the portal link to the sign-in page; A signs in at the same studio in another tab.
      await page.goto(`/manage/${tokenB}`);
      const portalHref = await page.getByRole("link", { name: /back to client portal/i }).getAttribute("href");
      const opened = await page.request.get(portalHref ?? "", { maxRedirects: 0 });
      expect(opened.headers()["referrer-policy"], "the token-bearing portal link never sends its URL as a Referer").toBe("no-referrer");
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: /^Sign in to your .* portal$/ })).toBeVisible();
      const other = await context.newPage();
      await signInFromEmail(other, await portalLink(studio, a.clientId));
      await page.reload();
      await expectSwitchScreen(page, b.appointmentId);
      await expect(page.getByText(a.name)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

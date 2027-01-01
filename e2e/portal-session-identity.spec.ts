import { expect, test, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { bookAppointment } from "./helpers/flows";
import {
  getAppointmentsForClient, getCancellationToken, getClientIdByEmail,
  seedE2eActiveCardOnFile, seedE2eDashboardClient, seedE2eIntake, seedE2eStudio, sql, type E2eSeed,
} from "./helpers/seed";

// Sessions and appointment links must stay out of downloadable browser artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

const SHOTS = process.env.HONE_E2E_SCREENSHOT_DIR;
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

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
      const studioX = await seedE2eStudio(undefined, { booking: "legacy" });
      const studioY = await seedE2eStudio(undefined, { booking: "legacy" });
      const a = await bookedClient(page, studioX);
      const b = await bookedClient(page, studioY);
      // Different clients sharing one phone number, as in the case that found this.
      const phone = "+15555550123";
      await sql(`update public.clients set phone = $1 where id = any($2::uuid[])`, [phone, [a.clientId, b.clientId]]);
      await seedE2eActiveCardOnFile(studioX, a.clientId);
      const intakeA = await seedE2eIntake(studioX.studioId, a.clientId, "submitted");

      // Client A in studio X signs in on this browser and sees their own visit and card.
      await signInFromEmail(page, await portalLink(studioX, a.clientId));
      await expect(appointmentRow(page, a.appointmentId)).toHaveCount(1);
      await page.goto("/portal?view=payments");
      await expect(page.getByText(/visa ending in 4242/i)).toBeVisible();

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
      await page.getByRole("link", { name: "View my appointments" }).click();
      await expectSwitchScreen(page, a.appointmentId);
      await shot(page, `identity-reschedule-success-switch-${size.width}`);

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
      if (!tokenNew) throw new Error("Missing rescheduled appointment link");
      await page.goto(`/manage/${tokenNew}`);
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(appointmentRow(page, confirmed[0].id)).toHaveCount(1);
      await expect(appointmentRow(page, a.appointmentId)).toHaveCount(0);
      // Capture the real redirect. Replay only its second request below,
      // with the same studio but a different client's cookie from another tab.
      const destination = new URL(page.url());
      expect(destination.pathname).toBe("/portal");
      expect(destination.searchParams.has("arrival")).toBe(true);
      expect([tokenNew, b.clientId, studioY.studioId].some(value => destination.href.includes(value))).toBe(false);
      await shot(page, `identity-own-successor-${size.width}`);

      // The rescheduled visit's old link can no longer act on it or on its successor.
      await page.goto(`/reschedule/${tokenB}`);
      await expect(page.getByLabel("Pick a new date")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /confirm new time/i })).toHaveCount(0);
      await page.goto(`/cancel/${tokenB}`);
      await expect(page.getByRole("button", { name: /cancel appointment/i })).toHaveCount(0);
      expect(await sql(`select status from public.appointments where id = $1`, [confirmed[0].id])).toEqual([{ status: "confirmed" }]);
      await page.goto(`/portal?studio=${encodeURIComponent(studioY.slug)}&view=payments`);
      await expect(page.getByText(/visa ending in 4242/i)).toHaveCount(0);

      // Another client of the SAME studio signed in on this browser is refused as well.
      const twin = await seedE2eDashboardClient(studioY, { label: "Tamsin" });
      await sql(`update public.clients set phone = $1 where id = $2`, [phone, twin.clientId]);
      const secondTab = await context.newPage();
      await signInFromEmail(secondTab, await portalLink(studioY, twin.clientId));
      await secondTab.close();
      await page.goto(destination.href);
      await expectSwitchScreen(page, confirmed[0].id);
      await expect(page.getByText(twin.name.split(" ")[0])).toHaveCount(0);
      await page.goto(`/manage/${tokenNew}`);
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();
      await expect(page.getByTestId("studio-portal")).toHaveCount(0);
      await expect(page.getByText(twin.name.split(" ")[0])).toHaveCount(0);
      await shot(page, `identity-same-studio-switch-${size.width}`);

      // The twin's own session shows none of B's visits, forms, payments or profile in any view.
      for (const view of ["appointments", "records", "payments", "profile"]) {
        await page.goto(`/portal?studio=${encodeURIComponent(studioY.slug)}&view=${view}`);
        await expect(page.getByTestId("studio-portal")).toBeVisible();
        await expect(appointmentRow(page, confirmed[0].id)).toHaveCount(0);
        await expect(page.getByText(studioY.clientEmail)).toHaveCount(0);
      }

      // B cancels from B's link while the twin is signed in: still no way into the twin's portal.
      await page.goto(`/cancel/${tokenNew}`);
      const ack = page.getByRole("checkbox", { name: /policy|policies|acknowledge/i });
      if (await ack.isVisible()) await ack.check();
      await page.getByRole("button", { name: /cancel appointment/i }).click();
      await expect(page.getByText(/Your appointment is cancelled\./i)).toBeVisible();
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();

      // Nothing was linked or moved on the shared phone: every record kept its own owner.
      const owners = await sql<{ id: string; archived: boolean; linked: boolean }>(
        `select id, archived_at is not null archived, first_visit_linked_client_id is not null linked
           from public.clients where id = any($1::uuid[]) order by id`,
        [[a.clientId, b.clientId, twin.clientId]],
      );
      expect(owners.every((o) => !o.archived && !o.linked)).toBe(true);
      expect(owners).toHaveLength(3);
      expect(await sql(`select client_id from public.appointments where id = $1`, [a.appointmentId])).toEqual([{ client_id: a.clientId }]);
      expect((await getAppointmentsForClient(studioY.studioId, b.clientId)).map((x) => x.status).sort()).toEqual(["cancelled", "cancelled"]);
      expect(await sql(`select client_id from public.client_intake_forms where id = $1`, [intakeA])).toEqual([{ client_id: a.clientId }]);
      const cards = await sql<{ client_id: string }>(
        `select client_id from public.client_payment_methods where client_id = any($1::uuid[])`,
        [[a.clientId, b.clientId, twin.clientId]],
      );
      expect(cards.map((c) => c.client_id)).toEqual([a.clientId]);
    } finally {
      await context.close();
    }
  });
}

for (const size of WIDTHS) {
  test(`booking on a device signed in as another client of the same studio asks first (${size.name})`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ baseURL, viewport: { width: size.width, height: size.height } });
    try {
      const page = await context.newPage();
      const studio = await seedE2eStudio();
      await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [studio.studioId]);
      const a = await seedE2eDashboardClient(studio, { label: "Jovita" });
      await signInFromEmail(page, await portalLink(studio, a.clientId));

      // Someone else opens the studio's booking page on this browser: no silent continue as A.
      await page.goto(`/book/${studio.slug}`);
      await expect(page.getByRole("heading", { name: "Someone is signed in on this device" })).toBeVisible();
      await expect(page.getByText(a.name.split(" ")[0])).toHaveCount(0);
      expect(new URL(page.url()).pathname).toBe(`/book/${studio.slug}`);

      // Signing out is explicit and lands on the new-client booking form.
      await page.getByRole("button", { name: "Sign out and book as someone else" }).click();
      await expect(page.getByRole("button", { name: /new client/i })).toBeVisible();
      expect((await context.cookies()).some((c) => c.name === "hone_portal_session" && c.value !== "")).toBe(false);

      // The signed-in client can still choose to continue as themselves.
      await signInFromEmail(page, await portalLink(studio, a.clientId));
      await page.goto(`/book/${studio.slug}`);
      await page.getByRole("link", { name: "Continue as the signed-in client" }).click();
      await expect.poll(() => new URL(page.url()).pathname).toBe(`/book/${studio.slug}/visit`);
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
      const studio = await seedE2eStudio(undefined, { booking: "legacy" });
      const b = await bookedClient(page, studio);
      const a = await seedE2eDashboardClient(studio, { label: "Maribel" });
      const tokenB = await getCancellationToken(studio.studioId, b.appointmentId);

      // Signed out when B's page rendered; A signs in at the same studio in another tab before B clicks.
      await page.goto(`/manage/${tokenB}`);
      const other = await context.newPage();
      await signInFromEmail(other, await portalLink(studio, a.clientId));
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();
      await expect(page.getByTestId("studio-portal")).toHaveCount(0);
      await expect(page.getByText(a.name.split(" ")[0])).toHaveCount(0);

      // Signed in as B when the page rendered; A signs in at the same studio in another tab before B clicks.
      await signInFromEmail(page, await portalLink(studio, b.clientId));
      await page.goto(`/manage/${tokenB}`);
      await signInFromEmail(other, await portalLink(studio, a.clientId));
      await page.getByRole("link", { name: /back to client portal/i }).click();
      await expect(page.getByRole("heading", { name: "You’re signed in as someone else" })).toBeVisible();
      await expect(page.getByTestId("studio-portal")).toHaveCount(0);
      await expect(page.getByText(a.name.split(" ")[0])).toHaveCount(0);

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
      const studio = await seedE2eStudio(undefined, { booking: "legacy" });
      const b = await bookedClient(page, studio);
      const a = await seedE2eDashboardClient(studio, { label: "Coralie" });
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
      await expect(page.getByText(a.name.split(" ")[0])).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

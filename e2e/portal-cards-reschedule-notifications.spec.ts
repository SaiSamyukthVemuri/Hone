import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import {
  getAppointmentsForClient,
  getClientIdByEmail,
  seedE2eActiveCardOnFile,
  seedE2eCardOnFileCapability,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { bookAppointment } from "./helpers/flows";

// HON-142 round two, P5 saved cards, P6 rescheduling and P7 notification
// preferences, at desktop, iPad and phone widths. Synthetic data only.

const COOKIE_NAME = "hone_portal_session";
const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "ipad-810", width: 810, height: 1080 },
  { name: "mobile-390", width: 390, height: 844 },
] as const;
const SHOTS = process.env.HONE_E2E_SCREENSHOT_DIR;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function signIn(page: Page, studioId: string, clientId: string) {
  const raw = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '7 days')`,
    [studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  await page.context().addCookies([{ name: COOKIE_NAME, value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
}

async function openView(page: Page, label: string) {
  const nav = page.getByRole("navigation", { name: "Client portal" });
  await nav.getByRole("link", { name: label }).click();
}

async function noSideways(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal scrolling").toBeLessThanOrEqual(0);
}

async function bookedClient(page: Page, seed: E2eSeed) {
  await bookAppointment(page, seed);
  const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
  const [appointment] = (await getAppointmentsForClient(seed.studioId, clientId)).filter(a => a.status === "confirmed");
  return { clientId, appointmentId: appointment.id };
}

async function signCardAuthorization(studioId: string, clientId: string) {
  await sql(
    `insert into public.client_consent_signatures
       (id, studio_id, client_id, template_id, template_title_snapshot, template_body_snapshot,
        template_version, template_hash, signature_name, response)
     select gen_random_uuid(), $1, $2, t.id, t.title, t.body, t.version,
            encode(digest(t.title || E'\\n---\\n' || t.body || E'\\n---\\n' || t.version::text, 'sha256'), 'hex'),
            'E2E Client', 'accepted'
       from public.consent_form_templates t
      where t.studio_id = $1 and t.form_type = 'card_authorization'`,
    [studioId, clientId],
  );
}

async function appointment(id: string) {
  const [row] = await sql<{ status: string; starts_at: string; rescheduled_to_appointment_id: string | null }>(
    `select status, starts_at::text, rescheduled_to_appointment_id from public.appointments where id = $1`, [id]);
  return row;
}

function slotButtons(page: Page) {
  return page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });
}

async function pickSlotAfterOriginal(page: Page): Promise<string> {
  const input = page.locator('input[type="date"]');
  for (let day = 2; day < 12; day += 1) {
    const next = new Date(`${await input.inputValue()}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + (day === 2 ? 2 : 1));
    await input.fill(next.toISOString().slice(0, 10));
    await expect(page.getByText(/Loading slots…/)).toHaveCount(0, { timeout: 15_000 });
    if (await slotButtons(page).count()) {
      const slot = slotButtons(page).first();
      const label = (await slot.innerText()).trim();
      await slot.click();
      return label;
    }
  }
  throw new Error("no offered slot found");
}

test.describe("HON-142 P5 Payment methods", () => {
  for (const vp of VIEWPORTS) {
    test(`the card saved at booking shows brand, last four and expiry with Replace card (${vp.name})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio(undefined, { booking: "legacy" });
      await seedE2eCardOnFileCapability(seed);
      const { clientId } = await bookedClient(page, seed);
      await signCardAuthorization(seed.studioId, clientId);
      // The rows the Stripe webhook writes when the booking's SetupIntent succeeds.
      await seedE2eActiveCardOnFile(seed, clientId);
      await signIn(page, seed.studioId, clientId);
      await page.goto("/portal");
      await openView(page, "Payments");
      const methods = page.getByTestId("portal-payment-methods");
      await expect(methods.getByRole("heading", { name: "Payment methods" })).toBeVisible();
      await expect(methods.getByTestId("portal-saved-card")).toContainText("Visa ending in 4242");
      await expect(methods.getByTestId("portal-saved-card")).toContainText("Expires 12/2030");
      await expect(methods.getByRole("button", { name: "Replace card" })).toBeVisible();
      await expect(methods.getByRole("button", { name: "Add card on file" })).toHaveCount(0);
      await noSideways(page);
      await shot(page, `p5-saved-card-${vp.name}`);
    });

    test(`explains why cards can't be added at a studio that takes none online (${vp.name})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio(undefined, { booking: "legacy" });
      const { clientId } = await bookedClient(page, seed);
      await signIn(page, seed.studioId, clientId);
      await page.goto("/portal?view=payments");
      const methods = page.getByTestId("portal-payment-methods");
      await expect(methods).toContainText("No card on file.");
      await expect(methods.getByTestId("portal-card-unavailable")).toContainText("doesn’t take cards online yet");
      await expect(methods.getByRole("button", { name: /Add card|Replace card/ })).toHaveCount(0);
      await noSideways(page);
      await shot(page, `p5-unavailable-${vp.name}`);
    });
  }
});

test.describe("HON-142 P6 rescheduling", () => {
  for (const vp of VIEWPORTS) {
    test(`Back and Cancel keep the original; a failed move keeps it; success refreshes the list (${vp.name})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio(undefined, { booking: "legacy" });
      const { clientId, appointmentId } = await bookedClient(page, seed);
      const original = await appointment(appointmentId);
      await signIn(page, seed.studioId, clientId);

      await page.goto("/portal?view=appointments");
      await page.locator("#view-appointments").getByRole("link", { name: /Manage/ }).first().click();
      await expect(page).toHaveURL(/\/manage\//);
      const detailsUrl = page.url();
      await page.getByRole("link", { name: "Reschedule appointment" }).click();
      await expect(page.getByRole("heading", { name: "Reschedule appointment" })).toBeVisible();
      await pickSlotAfterOriginal(page);
      await noSideways(page);
      await shot(page, `p6-picked-${vp.name}`);
      await page.getByRole("link", { name: "Cancel", exact: true }).click();
      await expect(page).toHaveURL(detailsUrl);
      expect(await appointment(appointmentId)).toEqual(original);

      await page.getByRole("link", { name: "Reschedule appointment" }).click();
      await expect(page.getByRole("heading", { name: "Reschedule appointment" })).toBeVisible();
      await page.getByRole("link", { name: "Back", exact: true }).click();
      await expect(page).toHaveURL(detailsUrl);
      expect(await appointment(appointmentId)).toEqual(original);

      await page.getByRole("link", { name: "Reschedule appointment" }).click();
      await expect(page.getByRole("heading", { name: "Reschedule appointment" })).toBeVisible();
      const picked = await pickSlotAfterOriginal(page);
      const day = await page.locator('input[type="date"]').inputValue();
      // Another client's booking takes the picked time while this client is deciding.
      const [{ id: otherClient }] = await sql<{ id: string }>(
        `insert into public.clients (studio_id, name, email) values ($1, 'E2E Other Client', $2) returning id`,
        [seed.studioId, `other-${appointmentId.slice(0, 8)}@harness.local`]);
      await sql(
        `insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, status)
         select a.studio_id, $4::uuid, a.practitioner_id, a.service_id, t.at, t.at + make_interval(mins => a.duration_minutes), a.duration_minutes, 'confirmed'
           from public.appointments a join public.studios s on s.id = a.studio_id
           cross join lateral (select (($2 || ' ' || $3)::timestamp at time zone s.timezone) as at) t
          where a.id = $1`,
        [appointmentId, day, picked, otherClient],
      );
      await page.getByRole("button", { name: "Confirm new time" }).click();
      await expect(page.getByText("That time is no longer available. Please choose another time.")).toBeVisible({ timeout: 20_000 });
      await shot(page, `p6-failed-${vp.name}`);
      expect(await appointment(appointmentId)).toEqual(original);

      await pickSlotAfterOriginal(page);
      await page.getByRole("button", { name: "Confirm new time" }).click();
      await expect(page.getByRole("heading", { name: "You’re rescheduled." })).toBeVisible({ timeout: 20_000 });
      const moved = await appointment(appointmentId);
      expect(moved.status).toBe("cancelled");
      const [successor] = await sql<{ id: string; starts_at: string }>(
        `select id, starts_at::text from public.appointments where id = $1`, [moved.rescheduled_to_appointment_id]);
      await shot(page, `p6-success-${vp.name}`);
      await page.getByRole("link", { name: "View my appointments" }).click();
      const list = page.locator("#view-appointments");
      await expect(list.locator(`[data-portal-appointment-id="${successor.id}"]`)).toHaveCount(1);
      await expect(list.locator("[data-portal-appointment-id]")).toHaveCount(1);
      await expect(list.locator(`[data-portal-appointment-id="${appointmentId}"]`)).toHaveCount(0);
      await noSideways(page);
      await shot(page, `p6-refreshed-${vp.name}`);
    });
  }
});

test.describe("HON-142 P7 notification preferences", () => {
  for (const vp of VIEWPORTS) {
    test(`shows Saving and Saved, keeps the choice across refresh and sign-in, and explains a failed save (${vp.name})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio(undefined, { booking: "legacy" });
      await sql(`update public.studios set send_24h_reminders = true, send_2h_reminders = true where id = $1`, [seed.studioId]);
      const { clientId } = await bookedClient(page, seed);
      const consents = () => sql<{ sms: string | null; optedOut: string | null; marketing: number }>(
        `select c.sms_consent_at::text sms, c.sms_opted_out_at::text "optedOut",
                (select count(*)::int from public.booking_tracking_consents m where m.studio_id = c.studio_id) marketing
           from public.clients c where c.id = $1`, [clientId]);
      const consentsBefore = await consents();
      await signIn(page, seed.studioId, clientId);
      await page.goto("/portal");
      await openView(page, "Notifications");

      const row = page.locator('[data-reminder="email_2h"]');
      const box = row.getByRole("checkbox");
      const initial = await box.isChecked();
      await box.click();
      await expect(row.getByRole("status")).toHaveText(/Saving…|✓ Saved/);
      await expect(row.getByRole("status")).toHaveText("✓ Saved");
      await shot(page, `p7-saved-${vp.name}`);

      await page.reload();
      await expect(page.locator('[data-reminder="email_2h"]').getByRole("checkbox")).toBeChecked({ checked: !initial });

      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page).toHaveURL(/\/portal\/login/);
      await signIn(page, seed.studioId, clientId);
      await page.goto("/portal?view=notifications");
      await expect(page.locator('[data-reminder="email_2h"]').getByRole("checkbox")).toBeChecked({ checked: !initial });

      const failing = page.locator('[data-reminder="email_24h"]');
      const before = await failing.getByRole("checkbox").isChecked();
      await page.route("**/portal**", route => route.request().method() === "POST" && route.request().headers()["next-action"]
        ? route.abort("internetdisconnected") : route.continue());
      await failing.getByRole("checkbox").click();
      const alert = failing.getByRole("alert");
      await expect(alert).toContainText("Check your connection");
      await expect(failing.getByRole("checkbox")).toBeChecked({ checked: before });
      await noSideways(page);
      await shot(page, `p7-failed-${vp.name}`);
      await page.unroute("**/portal**");
      await alert.getByRole("button", { name: "Try again" }).click();
      await expect(failing.getByRole("status")).toHaveText("✓ Saved");
      await expect(failing.getByRole("checkbox")).toBeChecked({ checked: !before });

      expect(await consents()).toEqual(consentsBefore);
    });
  }
});

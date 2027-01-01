import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import {
  getOwnerPractitionerId,
  seedConfirmedAppointment,
  seedE2eClient,
  seedE2eClientWithPreviousAreas,
  seedE2eIntake,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";

// HON-69 lane B: every action on the Sessions, Health & Forms, Messages and Billing tabs.
// Synthetic studio and client only.
const T = 20_000;
const DAY = 24 * 60 * 60 * 1000;

async function profile(seed: E2eSeed) {
  const { clientId } = await seedE2eClientWithPreviousAreas(seed);
  await sql(`update public.clients set allergies = $2 where id = $1`, [clientId, `Synthetic caution ${seed.runId}`]);
  const prac = await getOwnerPractitionerId(seed.studioId);
  const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  await seedConfirmedAppointment(seed.studioId, prac, clientId, at(5), new Date(Date.now() + 5 * DAY + 3600_000).toISOString());
  const past = await seedConfirmedAppointment(seed.studioId, prac, clientId, at(-4), new Date(Date.now() - 4 * DAY + 3600_000).toISOString());
  await seedE2eIntake(seed.studioId, clientId, "in_progress");
  return { clientId, pastAppointmentId: past };
}

async function openTab(page: Page, clientId: string, tab: string) {
  await page.goto(`/clients/${clientId}?tab=${tab}`);
}

test.describe("client profile tabs (lane B)", () => {
  test("Sessions: charted visits, walk-ins and uncharted appointments share the timeline", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId, pastAppointmentId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "sessions");

    const tab = page.getByTestId("profile-sessions-tab");
    await expect(tab).toBeVisible({ timeout: T });
    await expect(tab.getByRole("complementary")).toHaveCount(0);
    await expect(page.getByTestId("treatment-time-card")).toContainText("Total electrolysis treatment time");

    const timeline = page.getByTestId("sessions-treatment-timeline");
    await expect(timeline).toContainText("Treatment timeline");
    await expect(timeline.getByTestId("session-timeline-row")).toHaveCount(3);

    const needs = timeline.getByTestId("session-timeline-row").filter({ hasText: "Needs charting" });
    await expect(needs).toBeVisible();
    await expect(needs.getByRole("link", { name: "Chart session" })).toHaveAttribute(
      "href",
      `/clients/${clientId}/sessions/new?appointment_id=${encodeURIComponent(pastAppointmentId)}`,
    );
    await expect(page.getByTestId("appointment-group-upcoming").getByRole("link", { name: "Open appointment" })).toBeVisible();

    const charts = timeline.getByRole("link", { name: /Open chart|Resume chart/ });
    await expect(charts).toHaveCount(2);
    await charts.first().click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/sessions/[0-9a-f-]+$`), { timeout: T });
  });

  test("Sessions: an older session opens only its treatment photos", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId, previousSessionId } = await seedE2eClientWithPreviousAreas(seed);
    const practitionerId = await getOwnerPractitionerId(seed.studioId);
    await sql(
      `insert into public.treatment_images
        (id, studio_id, client_id, session_id, storage_bucket, storage_path, original_filename,
         content_type, size_bytes, uploaded_by, created_at)
       select photo.id, $1, $2, photo.session_id, 'treatment-images',
              concat($1::uuid, '/', $2::uuid, '/', photo.id, '.png'),
              'synthetic.png', 'image/png', 1024, $3, photo.created_at
       from (
         select gen_random_uuid() as id, $4::uuid as session_id, now() - interval '2 days' as created_at
         union all
         select gen_random_uuid(), null::uuid, now() from generate_series(1, 25)
       ) photo`,
      [seed.studioId, clientId, practitionerId, previousSessionId],
    );
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "sessions");

    await page.getByTestId("sessions-treatment-timeline").getByRole("link", { name: "1 photo", exact: true }).click();
    await expect(page).toHaveURL((url) => url.searchParams.get("photo_session") === previousSessionId);
    const gallery = page.getByTestId("profile-photos-tab");
    await expect(gallery.getByTestId("photo-card")).toHaveCount(1, { timeout: T });
    await gallery.getByRole("link", { name: "Show all sessions" }).click();
    await expect(gallery.getByRole("link", { name: "Browse older photos" })).toBeVisible({ timeout: T });
  });

  test("Health & Forms: intake, resend, cautions, skin and consultation links act", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "health");

    const intake = page.getByTestId("health-intake-panel");
    await expect(intake).toContainText("Intake in progress", { timeout: T });
    await expect(intake.getByRole("heading", { name: "Resend intake link" })).toBeVisible();
    await intake.getByRole("button", { name: "Copy link" }).click();
    await expect(intake.getByRole("button", { name: "Regenerate link" })).toBeVisible({ timeout: T });
    await expect(page.getByTestId("consent-forms-panel")).toBeVisible();
    await expect(page.getByTestId("health-clinical-cautions")).toContainText(`Synthetic caution ${seed.runId}`);

    await page.getByTestId("health-skin-hair").getByRole("link", { name: "Edit analysis" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}\\?tab=notes`), { timeout: T });

    await openTab(page, clientId, "health");
    await page.getByTestId("health-clinical-cautions").getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/edit$`), { timeout: T });

    await openTab(page, clientId, "health");
    await page.getByTestId("profile-tab-top").getByRole("link", { name: "View intake" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/intake`), { timeout: T });
  });

  test("Messages: compose, send, copy the portal address, and the contact and intake links act", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const seed = await seedE2eStudio();
    const { clientId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "messages");

    const card = page.getByTestId("portal-messages-card");
    await expect(card).toContainText("No messages yet", { timeout: T });
    await card.getByRole("button", { name: "+ New message" }).click();
    await card.getByRole("textbox").first().fill(`Synthetic subject ${seed.runId}`);
    await card.getByRole("textbox").nth(1).fill("Synthetic message body.");
    await card.getByRole("button", { name: "Send secure portal message" }).click();
    await expect(card).toContainText(`Synthetic subject ${seed.runId}`, { timeout: T });

    const access = page.getByTestId("portal-access-card");
    await access.getByRole("button", { name: "Copy login URL" }).click();
    await expect(access).toContainText(/Portal address copied|Copy this manually/);

    await page.getByTestId("messages-intake-communication").getByRole("link", { name: "Intake options" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}\\?tab=health`), { timeout: T });

    await openTab(page, clientId, "messages");
    await page.getByTestId("messages-contact-details").getByRole("link", { name: "Edit contact" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/edit$`), { timeout: T });
  });

  test("Billing (owner): metrics, statement link, pricing add and delete act", async ({ page }) => {
    const seed = await seedE2eStudio();
    const [j] = await sql<{ out_result: string }>(
      `select * from public.set_studio_payment_jurisdiction($1,'CA','cad',$2,$3,false,$4)`,
      [seed.studioId, "fixture:profile-tabs-b", "Synthetic verified payment currency", `fixture:${seed.runId}`],
    );
    expect(j?.out_result).toBe("initialized");
    const { clientId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "billing");

    await expect(page.getByTestId("billing-net-collected")).toContainText("Net collected", { timeout: T });
    await expect(page.getByTestId("billing-collected-breakdown")).toContainText("Gross collected");
    await expect(page.getByTestId("payment-method-card")).toBeVisible();

    const pricing = page.getByTestId("billing-pricing");
    await pricing.getByText("Add pricing").click();
    await pricing.getByLabel("Service").fill(`Synthetic service ${seed.runId}`);
    await pricing.getByLabel("Price in dollars").fill("85");
    await pricing.getByRole("button", { name: "+ Add" }).click();
    await expect(pricing).toContainText(`Synthetic service ${seed.runId}`, { timeout: T });
    await pricing.getByRole("button", { name: `Delete Synthetic service ${seed.runId} pricing` }).click();
    await expect(pricing).not.toContainText(`Synthetic service ${seed.runId}`, { timeout: T });

    await page.getByTestId("profile-tab-top").getByRole("link", { name: "View statement" }).click();
    await expect(page).toHaveURL(new RegExp(`/financials/statements/${clientId}\\?view=history`), { timeout: T });
  });
});

const PT = 30_000;

async function magicLinks(studioId: string, clientId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from public.client_portal_magic_links where studio_id = $1 and client_id = $2`,
    [studioId, clientId],
  );
  return Number(rows[0]!.n);
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("HON-303: Send portal link from the profile header, on any tab, at desktop, tablet and mobile", async ({ page }, testInfo) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await sql(`update public.clients set email = $2 where id = $1`, [clientId, `success+hon303-${seed.runId}@harness.local`]);
  await loginAsOwner(page, seed);

  for (const [w, h, tab] of [[1440, 900, "sessions"], [810, 1080, "notes"], [390, 844, "overview"]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/clients/${clientId}?tab=${tab}`);
    const header = page.getByTestId("client-profile-header");
    const send = header.getByTestId("profile-send-portal-link");
    await expect(send).toBeVisible({ timeout: PT });
    await expect(send).toHaveText("Send portal link");
    const idleHeight = await header.getByTestId("profile-portal-link").evaluate((group) => {
      const button = group.querySelector("button")!;
      return group.getBoundingClientRect().height - button.getBoundingClientRect().height;
    });
    expect(Math.abs(idleHeight), "an empty live region must not move the idle button off the action row").toBeLessThan(1);
    await noSideScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`hon303-header-${w}.png`), fullPage: false });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/clients/${clientId}?tab=sessions`);
  const header = page.getByTestId("client-profile-header");
  const send = header.getByTestId("profile-send-portal-link");
  const before = await magicLinks(seed.studioId, clientId);
  await send.dblclick();
  await expect(header.getByTestId("profile-portal-link-sent")).toHaveText("Portal link sent.", { timeout: PT });
  await expect.poll(() => magicLinks(seed.studioId, clientId), { timeout: PT }).toBe(before + 1);
  await expect(send).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("hon303-header-sent-1440.png"), fullPage: false });
  await page.waitForLoadState("networkidle");
  expect(await magicLinks(seed.studioId, clientId)).toBe(before + 1);
  await expect(header).not.toContainText("/portal/verify/");

  await page.goto(`/clients/${clientId}?tab=messages`);
  await expect(page.getByTestId("portal-access-card").getByRole("button", { name: "Send portal link" })).toBeVisible({ timeout: PT });
  await expect(page.getByTestId("client-profile-header").getByTestId("profile-send-portal-link")).toBeVisible();
});

test("HON-303: a refused send is explained in place without resizing the header controls", async ({ page }, testInfo) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await sql(`update public.clients set email = $2 where id = $1`, [clientId, `reject+hon303-${seed.runId}@harness.local`]);
  await loginAsOwner(page, seed);

  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/clients/${clientId}?tab=sessions`);
    const header = page.getByTestId("client-profile-header");
    const send = header.getByTestId("profile-send-portal-link");
    const statement = header.getByRole("link", { name: "View statement" });
    await expect(send).toBeVisible({ timeout: PT });
    const sendBefore = (await send.boundingBox())!;
    const statementBefore = (await statement.boundingBox())!;
    expect(sendBefore.height).toBeGreaterThanOrEqual(44);
    await send.click();
    await expect(header.getByTestId("profile-portal-link-error")).toHaveText("The portal link email could not be sent. Please try again.", { timeout: PT });
    await expect(header.getByTestId("profile-portal-link-sent")).toHaveCount(0);
    await expect(send).toBeEnabled();
    expect(Math.abs((await send.boundingBox())!.width - sendBefore.width)).toBeLessThanOrEqual(1);
    expect(Math.abs((await statement.boundingBox())!.height - statementBefore.height)).toBeLessThanOrEqual(1);
    await noSideScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`hon303-refused-${w}.png`), fullPage: false });
  }
});

test("HON-303: a client with no email is offered Add email instead of a send", async ({ page }, testInfo) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await sql(`update public.clients set email = null where id = $1`, [clientId]);
  await loginAsOwner(page, seed);
  for (const [w, h] of [[1440, 900], [810, 1080], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/clients/${clientId}?tab=photos`);
    await expect(page.getByTestId("client-profile-header").getByTestId("profile-portal-link-add-email")).toBeVisible({ timeout: PT });
    await noSideScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`hon303-no-email-${w}.png`), fullPage: false });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const header = page.getByTestId("client-profile-header");
  await expect(header.getByTestId("profile-send-portal-link")).toHaveCount(0);
  await header.getByTestId("profile-portal-link-add-email").click();
  await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/edit`), { timeout: PT });
  expect(await magicLinks(seed.studioId, clientId)).toBe(0);
});

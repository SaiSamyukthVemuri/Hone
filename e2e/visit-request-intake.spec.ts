import { expect, test } from "@playwright/test";
import {
  seedConfirmedAppointment,
  seedE2eClient,
  seedE2eIntake,
  seedE2eMember,
  seedE2eStudio,
  sql,
} from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";

// HON-44 follow-up: a practitioner requests a missing intake from a visit they
// can open, on desktop and iPad portrait, through the existing "Send a new
// intake form" card. The database row is the proof: one new in-progress intake
// for that client, requested by that practitioner. A visit whose client already
// has an intake on file does not offer it.

const SHOTS = process.env.HON44_SCREENSHOT_DIR;

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "ipad-portrait", viewport: { width: 820, height: 1180 }, touch: true },
] as const;

async function intakes(clientId: string) {
  return sql<{ status: string; requested_by: string | null }>(
    "select status, requested_by from public.client_intake_forms where client_id = $1 order by created_at",
    [clientId],
  );
}

function tomorrowAt(hourUtc: number): [string, string] {
  const start = new Date(Date.now() + 24 * 3600_000);
  start.setUTCHours(hourUtc, 0, 0, 0);
  return [start.toISOString(), new Date(start.getTime() + 3600_000).toISOString()];
}

for (const { name, viewport, touch } of VIEWPORTS) {
  test.describe(`visit-level Request intake (${name})`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    test("a practitioner requests a missing intake from an assigned visit", async ({ page }) => {
      const seed = await seedE2eStudio();
      const member = await seedE2eMember(seed);
      const { clientId } = await seedE2eClient(seed);
      const apptId = await seedConfirmedAppointment(seed.studioId, member.practitionerId, clientId, ...tomorrowAt(15));
      expect(await intakes(clientId)).toEqual([]);

      await loginByMagicLink(page, member.email);
      await page.goto(`/calendar/${apptId}`);
      await expect(page.getByText("Intake: no form on file.")).toBeVisible();
      await page.getByRole("button", { name: "Send a new intake form" }).click();
      // Do not email the synthetic client: the created request is the proof.
      const email = page.getByRole("checkbox", { name: /Email the client the new intake link/ });
      if (await email.isChecked()) await email.uncheck();
      await page.getByRole("button", { name: "Create new intake request" }).click();
      await expect(page.getByRole("button", { name: /Copy link|Copied/ })).toBeVisible();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-visit-intake-requested.png`, fullPage: true });

      await expect.poll(() => intakes(clientId)).toEqual([
        { status: "in_progress", requested_by: member.practitionerId },
      ]);
      // We stay on the visit, and the revalidated visit (which now has an intake
      // on file) still shows the new link: the refresh must not unmount the card.
      await expect(page).toHaveURL(new RegExp(`/calendar/${apptId}`));
      await expect(page.getByText("Intake: started, not yet submitted.")).toBeVisible();
      await expect(page.getByRole("button", { name: /Copy link|Copied/ })).toBeVisible();
    });

    test("a visit whose client already has an intake does not offer it", async ({ page }) => {
      const seed = await seedE2eStudio();
      const member = await seedE2eMember(seed);
      const { clientId } = await seedE2eClient(seed);
      await seedE2eIntake(seed.studioId, clientId, "submitted");
      const apptId = await seedConfirmedAppointment(seed.studioId, member.practitionerId, clientId, ...tomorrowAt(16));

      await loginByMagicLink(page, member.email);
      await page.goto(`/calendar/${apptId}`);
      await expect(page.getByRole("link", { name: "Review intake" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Send a new intake form" })).toHaveCount(0);
    });
  });
}

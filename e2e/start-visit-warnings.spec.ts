import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { getOwnerPractitionerId, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const T = 20_000;
const ALLERGIES = "Latex gloves cause hives within minutes.\nNickel in some probes.";
const NECK = "Skin was red for two days. Start one level lower.";
const SIZES = [{ name: "desktop", width: 1280, height: 800 }, { name: "ipad", width: 820, height: 1180 }] as const;

async function clientWith(seed: E2eSeed, options: { allergies: string | null; cautioned: boolean; areas?: number }) {
  const practitionerId = await getOwnerPractitionerId(seed.studioId);
  const clientId = randomUUID();
  const last = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email, allergies) values ($1,$2,'Synthetic Start Visit',$3,$4)`,
    [clientId, seed.studioId, `e2e-start-${clientId.slice(0, 8)}@harness.local`, options.allergies]);
  await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at) values ($1,$2,$3,$4,'electrolysis', now() - interval '20 days')`,
    [last, seed.studioId, clientId, practitionerId]);
  await sql(`insert into public.session_blocks (studio_id, session_id, sort_order, primary_area, side, mode, caution_note)
    select $1, $2, n, 'Neck', 'left', 'thermo', case when n = 1 then $3::text end from generate_series(1, $4::int) n`,
    [seed.studioId, last, options.cautioned ? NECK : null, options.areas ?? 1]);
  return clientId;
}

async function openStart(page: Page, clientId: string) {
  await page.goto(`/clients/${clientId}/sessions/new`);
  await expect(page.getByRole("heading", { name: "Choose a treatment modality" })).toBeVisible({ timeout: T });
}

for (const size of SIZES) {
  test(`the page where a visit starts shows allergies and last-visit cautions first (${size.name})`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}-${size.name}.png`), fullPage: true });
    const allergies = page.getByTestId("chart-allergies");
    const cautions = page.getByTestId("previous-treatment-cautions");
    const choose = page.getByRole("heading", { name: "Choose a treatment modality" });

    await openStart(page, await clientWith(seed, { allergies: ALLERGIES, cautioned: true }));
    await expect(allergies).toContainText("Latex gloves cause hives within minutes.");
    await expect(allergies).toContainText("Nickel in some probes.");
    await expect(cautions).toContainText(NECK);
    const [a, c, m] = await Promise.all([allergies, cautions, choose].map(async (l) => (await l.boundingBox())!));
    expect(a!.y + a!.height, "allergies stand above the cautions").toBeLessThanOrEqual(c!.y);
    expect(c!.y + c!.height, "both stand above the choice that starts the visit").toBeLessThanOrEqual(m!.y);
    expect(m!.y, "all of it is on the first screen").toBeLessThan(size.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "nothing runs off the side").toBe(true);
    await shot("1-allergies-and-cautions");

    await openStart(page, await clientWith(seed, { allergies: null, cautioned: false }));
    await expect(page.getByRole("main")).not.toContainText("Clinical caution");
    await shot("2-none-recorded");

    // The page does not trust a list of areas that reaches the row limit, and treats the last visit as not read.
    await openStart(page, await clientWith(seed, { allergies: ALLERGIES, cautioned: true, areas: 1000 }));
    await expect(cautions).toContainText("Could not load cautions from the last visit. Reload to try again.");
    await expect(allergies).toContainText("Latex gloves cause hives within minutes.");
    await shot("3-last-visit-not-read");
  });
}

import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, seedE2eDraftElectrolysisSession, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { MACHINE_CATALOGUE } from "../lib/machines/catalogue";
import { publishMachineContractFixture } from "./helpers/machine-contracts";
import { planContractPublication } from "../lib/machines/contract-publication";

const T = 30_000;
const SEN = "dectro-apilus:senior-3g";
const SENIOR = MACHINE_CATALOGUE.find((p) => p.profileId === SEN && p.availability === "active")!;
const WIDTHS = [1440, 810, 390] as const;

async function openMachine(page: Page) {
  await expect(page.getByTestId("machine-first-panel"), "with the switches on a new area opens its machine by itself").toBeVisible({ timeout: T });
}

async function shots(page: Page, name: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("Settings has one default machine; with two Seniors the practitioner chooses unless a unit is already stored, and a pick does not follow to the next visit (HON-129)", async ({ page }) => {
  test.setTimeout(300_000);
  const seed = await seedE2eStudio();
  const first = await seedE2eDraftElectrolysisSession(seed);
  for (const c of planContractPublication().publish.filter((c) => c.p_machine_profile_id === SEN)) await publishMachineContractFixture(c);
  const units = await sql<{ id: string; display_name: string }>(
    `insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name)
     values ($1, $2, $3, 'Room 1 Senior'), ($1, $2, $3, 'Room 2 Senior')
     returning id, display_name`,
    [seed.studioId, SEN, SENIOR.version],
  );
  const unit = (name: string) => units.find((u) => u.display_name === name)!.id;
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [seed.studioId]);

  await loginAsOwner(page, seed);
  await page.goto("/settings/machines");
  await expect(page.getByTestId("studio-machines")).toBeVisible({ timeout: T });
  await expect(page.getByRole("main").getByRole("combobox"), "one default machine control").toHaveCount(1);
  await expect(page.getByRole("main")).not.toContainText(/regist|Room 1 Senior/i);
  await page.locator("label").filter({ has: page.getByTestId(`studio-machine-switch-${SEN}`) }).click();
  await page.getByTestId("studio-machine-default").selectOption(SEN);
  await page.getByTestId("studio-machines-save").click();
  await expect(page.getByTestId("studio-machines-status")).toHaveText("Settings saved", { timeout: T });
  await shots(page, "1-settings-one-default");

  await page.goto(`/clients/${first.clientId}/sessions/${first.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-select"), "two of the default model: the practitioner chooses").toHaveValue("", { timeout: T });

  await sql(`insert into public.studio_default_machine (studio_id, studio_machine_id) values ($1, $2)`, [seed.studioId, unit("Room 2 Senior")]);
  await page.reload();
  await openMachine(page);
  await expect(page.getByTestId("machine-chosen")).toContainText("Room 2 Senior", { timeout: T });
  await shots(page, "2-new-area-opens-on-stored-unit");

  await page.getByTestId("machine-select").selectOption(unit("Room 1 Senior"));
  await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 Senior", { timeout: T });
  expect(await sql(`select default_machine_id from public.practitioners where studio_id = $1 and role = 'owner'`, [seed.studioId])).toEqual([{ default_machine_id: null }]);

  const next = await seedE2eDraftElectrolysisSession(seed);
  await page.goto(`/clients/${next.clientId}/sessions/${next.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-chosen"), "a pick in one visit does not follow to the next").toContainText("Room 2 Senior", { timeout: T });
});

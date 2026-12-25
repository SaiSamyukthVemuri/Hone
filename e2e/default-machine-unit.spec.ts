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

test("Settings has one default machine: one Senior opens for a new area, a pick does not follow to the next visit, and with two Seniors the practitioner chooses (HON-129)", async ({ page }) => {
  test.setTimeout(300_000);
  const seed = await seedE2eStudio();
  const first = await seedE2eDraftElectrolysisSession(seed);
  for (const c of planContractPublication().publish.filter((c) => c.p_machine_profile_id === SEN)) await publishMachineContractFixture(c);
  const addUnit = async (name: string) => (await sql<{ id: string }>(
    `insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name) values ($1, $2, $3, $4) returning id`,
    [seed.studioId, SEN, SENIOR.version, name],
  ))[0]!.id;
  const room1 = await addUnit("Room 1 Senior");
  await sql(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'machine_switches' and mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('machine_switches', $1) on conflict do nothing`, [seed.studioId]);

  await loginAsOwner(page, seed);
  await page.goto("/settings/machines");
  await expect(page.getByTestId("studio-machines")).toBeVisible({ timeout: T });
  await expect(page.getByRole("main").getByRole("combobox"), "one default machine control").toHaveCount(1);
  await expect(page.getByRole("main")).not.toContainText(/regist|Room 1 Senior/i);
  await expect(page.getByTestId(`studio-machine-switch-${SEN}`), "the studio already has one, so it is on").toBeChecked();
  await page.getByTestId("studio-machine-default").selectOption(SEN);
  await page.getByTestId("studio-machines-save").click();
  await expect(page.getByTestId("studio-machines-status")).toHaveText("Settings saved", { timeout: T });
  await shots(page, "1-settings-one-default");

  await page.goto(`/clients/${first.clientId}/sessions/${first.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-select"), "the only Senior, the default model").toHaveValue(room1, { timeout: T });
  await shots(page, "2-new-area-opens-on-default");
  await page.getByTestId("machine-select").selectOption("legacy:xcell");
  await expect(page.getByTestId("machine-select")).toHaveValue("legacy:xcell", { timeout: T });

  const next = await seedE2eDraftElectrolysisSession(seed);
  await page.goto(`/clients/${next.clientId}/sessions/${next.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-select"), "a pick in one visit does not follow to the next").toHaveValue(room1, { timeout: T });

  await addUnit("Room 2 Senior");
  const third = await seedE2eDraftElectrolysisSession(seed);
  await page.goto(`/clients/${third.clientId}/sessions/${third.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-select"), "two of the default model: the practitioner chooses").toHaveValue("", { timeout: T });
});

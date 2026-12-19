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

// Without the machine_switches rollout the panel waits for "Choose machine"; the default is what that opens on.
async function openMachine(page: Page) {
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await page.getByTestId("machine-first-open").click({ timeout: T });
}

async function shots(page: Page, name: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("the owner's default Senior unit, not the lower id, opens for a new area; a pick in one visit does not follow to the next (HON-129)", async ({ page }) => {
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
  const room2 = units.find((u) => u.display_name === "Room 2 Senior")!.id;

  await loginAsOwner(page, seed);
  await page.goto("/settings/machines");
  const section = page.getByTestId("studio-default-machine");
  await expect(section).toBeVisible({ timeout: T });
  await expect(page.getByTestId("studio-default-machine-current")).toHaveText("No default machine chosen.");
  await page.getByTestId("studio-default-machine-select").selectOption(room2);
  await section.getByRole("button", { name: "Save default" }).click();
  await expect(page.getByTestId("studio-default-machine-current")).toHaveText("Default: Room 2 Senior", { timeout: T });
  expect(await sql(`select studio_machine_id from public.studio_default_machine where studio_id = $1`, [seed.studioId])).toEqual([{ studio_machine_id: room2 }]);
  await shots(page, "1-settings-default-machine");

  await page.goto(`/clients/${first.clientId}/sessions/${first.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-chosen")).toContainText("Room 2 Senior", { timeout: T });
  await shots(page, "2-new-area-opens-on-default");

  await page.getByTestId("machine-select").selectOption(units.find((u) => u.display_name === "Room 1 Senior")!.id);
  await expect(page.getByTestId("machine-chosen")).toContainText("Room 1 Senior", { timeout: T });
  expect(await sql(`select default_machine_id from public.practitioners where studio_id = $1 and role = 'owner'`, [seed.studioId])).toEqual([{ default_machine_id: null }]);

  const next = await seedE2eDraftElectrolysisSession(seed);
  await page.goto(`/clients/${next.clientId}/sessions/${next.sessionId}`);
  await openMachine(page);
  await expect(page.getByTestId("machine-chosen"), "the next visit returns to the studio default").toContainText("Room 2 Senior", { timeout: T });
});

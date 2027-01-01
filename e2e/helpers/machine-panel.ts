import { expect, type Page } from "@playwright/test";
import { sql } from "./seed";

// Keep the unpublished-profile scenarios free of the normally available xCell.
// The default must reference an enabled model. No Senior unit is registered here.
export async function disableXcellForSyntheticProfile(studioId: string) {
  await sql("update public.studio_machine_models set enabled=true where studio_id=$1 and model_id='dectro-apilus:senior-3g'", [studioId]);
  await sql("update public.studio_machine_default set model_id='dectro-apilus:senior-3g' where studio_id=$1", [studioId]);
  const rows = await sql("update public.studio_machine_models set enabled=false where studio_id=$1 and model_id='dectro-apilus:xcell-pur' returning model_id", [studioId]);
  expect(rows).toHaveLength(1);
}

// New areas load automatically. An older area without a saved identity may
// still need a click. Never wait on a trigger that disappears while loading.
export async function showMachinePanel(page: Page, timeout: number) {
  const panel = page.getByTestId("machine-first-panel");
  const opener = page.getByTestId("machine-first-open");
  await expect(async () => {
    if (!await panel.isVisible() && await opener.isVisible() && await opener.isEnabled({ timeout: 1000 })) {
      await opener.click({ timeout: 1000 });
    }
    await expect(panel).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout });
}

// With the machine switches on, a new area names the studio's only machine as text and has no list.
// The machine is then already chosen, and it must be the one this test registered.
export async function pickMachine(page: Page, machineId: string, timeout = 20_000) {
  const [unit] = await sql<{ display_name: string }>("select display_name from public.studio_machines where id=$1", [machineId]);
  const single = page.getByTestId("machine-single");
  const select = page.getByTestId("machine-select");
  await expect(async () => {
    if (await single.isVisible()) {
      await expect(single).toContainText(unit!.display_name, { timeout: 500 });
      return;
    }
    await select.selectOption(machineId, { timeout: 2000 });
    await expect(select).toHaveValue(machineId, { timeout: 2000 });
  }).toPass({ timeout });
}
